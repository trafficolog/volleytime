import { accounts, db, eq, sessions, users, verifications } from '@volley-time/db'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import { emailOTP } from 'better-auth/plugins'

import { getEmailDriver } from './email'
import { env } from './env'
import { botTokenFromEnv, telegramPlugin } from './telegram/plugin'

/**
 * Базовая конфигурация better-auth.
 * - Drizzle adapter поверх нашей БД (Phase 3.2)
 * - email-OTP вход (код на email; драйвер console в dev — 3.3.2)
 * - Telegram Mini App: плагин telegramPlugin → POST /api/auth/sign-in/telegram (3.9.4)
 */
export const auth = betterAuth({
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  database: drizzleAdapter(db, {
    provider: 'pg',
    usePlural: true,
    schema: { users, sessions, accounts, verifications },
  }),
  // users.id / sessions.id — serial (Task 3.9.3)
  advanced: {
    database: { generateId: 'serial' },
  },
  verification: {
    storeIdentifier: 'hashed',
  },
  emailAndPassword: {
    enabled: false,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  databaseHooks: {
    session: {
      create: {
        // Платформенная блокировка (22.1.4, `users.is_active = false`): новую сессию не выдаём
        // ни email-OTP, ни Telegram. Уже выданные закрывает `platformUsersService.block`.
        // Склеенная запись (30.4.4, `merged_into_user_id`): способы входа у основной, но если
        // запись всё же найдена (ручная правка, гонка), сессию не выдаём.
        before: async (session) => {
          const [user] = await db
            .select({ isActive: users.isActive, mergedIntoUserId: users.mergedIntoUserId })
            .from(users)
            .where(eq(users.id, Number(session.userId)))
          if (user && user.mergedIntoUserId !== null) {
            throw new APIError('FORBIDDEN', {
              message: 'Учётная запись объединена с другой. Войдите снова.',
              code: 'user.merged',
            })
          }
          if (user && !user.isActive) {
            throw new APIError('FORBIDDEN', {
              message: 'Аккаунт заблокирован. Обратитесь в поддержку.',
              code: 'user.blocked',
            })
          }
        },
      },
    },
  },
  plugins: [
    // Telegram Mini App → сессия better-auth (единый источник сессий, 3.9.4)
    telegramPlugin({ getBotToken: botTokenFromEnv }),
    emailOTP({
      async sendVerificationOTP({ email, otp }) {
        const driver = getEmailDriver()
        await driver.send({
          to: email,
          subject: 'Код входа в Volley Time',
          text: `Ваш код: ${otp}\n\nКод действителен 5 минут.`,
        })
      },
      otpLength: 6,
      storeOTP: 'hashed',
      expiresIn: 5 * 60,
      // Явно: 3 попытки на код (27.2.6); с 1.7.16 соблюдается и при конкурентных запросах.
      allowedAttempts: 3,
    }),
  ],
})

export type Auth = typeof auth
