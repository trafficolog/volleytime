---
id: '29.1.4'
phase: '29'
epic: '29.1'
status: done
release: 'v0.6.0'
sync_state: synced
last_reviewed: 2026-11-30
status_note: 'Сделано в #372 (51e943c2), CI зелёный на 82849b3a (вкл. CodeQL), ревью Opus с тестами: merge после 2 раундов. Для отправки в проде задать SMTP_* в секретах деплоя и DNS (SPF, DKIM, DMARC) по runbook.'
ref_id: ''
complexity: M
impl_model: claude-sonnet-5-5
review_model: claude-opus-5-5
review_gate: opus+tests
roles: [BACK, OPS]
depends_on: []
supersedes: []
decisions: ['D-35']
estimated_hours: '4-8'
reference:
  spec: ''
  screens: []
tags: [email, ops]
---

# Task 29.1.4: Почта через SMTP своего домена

## Цель

Письма (код входа по email, затем ответы поддержки по email) уходят через SMTP-сервер собственного домена владельца, а не через сервис рассылок. Драйвер-плейсхолдер Unisender удалён.

## Контекст

- Решение владельца 2026-11-30, [D-35](../operations/decisions/2026-10-12-reference-v3-decisions.md#d-35): SMTP своего домена вместо Unisender; настройки — переменные окружения деплоя; Root Admin показывает только статус «SMTP подключён».
- **Как есть (main `7588f4a6`):** `packages/auth/src/email` — драйверы `console`, `memory` и плейсхолдер `unisender` (бросает «not implemented»); `getEmailDriver()` читает `EMAIL_DRIVER` (по умолчанию `console`). Единственный вызывающий — `sendVerificationOTP` в `packages/auth/src/config.ts` (вход по email, D-05). Флаг `integrations.smtp` настроек платформы (`packages/core/src/platform/settings.ts`) равен `EMAIL_DRIVER === 'unisender'`, то есть всегда ложен. Production-деплой (`scripts/render-production-env.mjs`) пишет `EMAIL_DRIVER=console`: код входа попадает в лог.
- **Дельта:** драйвер `smtp` на `nodemailer`, проверка конфигурации, статус `smtp` по фактической конфигурации, переменные в деплое и runbook (SPF, DKIM, DMARC, smoke).
- LEG-29 ([инвентаризация](../operations/reviews/2026-10-28-legacy-inventory.md)) и пометка «не удалять Unisender» в [21.5](../epics/21-5-legacy-cleanup.md) закрываются этим решением владельца.
- Ответы поддержки по email — [29.1.2](./29-1-2-support-delivery.md) (открытый PR): карточка использует драйвер из этой задачи и не меняется здесь.

## Что должно быть сделано

**Драйвер**

- `packages/auth/src/email/smtp-driver.ts` на `nodemailer` (SMTP transport из переменных окружения); `getEmailDriver()` выбирает его по `EMAIL_DRIVER=smtp`.
- Переменные: `SMTP_HOST`, `SMTP_PORT`, `SMTP_TLS` (`implicit` — порт 465, `starttls` — порт 587; `none` разрешён только вне production), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_ADDRESS`, `SMTP_FROM_NAME`, опционально `SMTP_REPLY_TO`. Пароль только в секретах деплоя и окружении, в БД не хранится.
- Проверка конфигурации (чистая функция + вызов при старте web): в production неполные или неверные настройки — понятная ошибка с именами переменных, без значений; незаданный `EMAIL_DRIVER` в production — ошибка конфигурации; `memory` в production запрещён. Явный `console` в production не блокирует деплой, но выдаёт предупреждение при старте; драйвер `console` в production не пишет тело, тему и коды, только маскированную строку (см. «Решения реализации»).
- Таймауты соединения, приветствия и сокета; STARTTLS обязателен (`requireTLS`) для режима `starttls`.
- Ошибки отправки — типизированные (`EmailDeliveryError` с кодом `connection`, `timeout`, `auth`, `rejected`, `unknown`), чтобы вызывающие могли пометить письмо «не доставлено». Пароль и тело письма не попадают ни в сообщения ошибок, ни в лог.

**Статус и деплой**

- `integrations.smtp` в настройках платформы — от фактической конфигурации (`EMAIL_DRIVER=smtp` и полный набор переменных), а не от имени драйвера.
- `.env.example`, `.env.prod.example`, `turbo.json`, `scripts/render-production-env.mjs` и `deploy.yml` («Prepare production env»): новые переменные, пароль — секрет репозитория.
- [Runbook деплоя](../operations/runbooks/deploy.md): переменные, DNS домена (SPF, DKIM, DMARC), проверка отправки (smoke). DKIM подписывает SMTP-сервер домена (ключ не попадает в окружение приложения); подпись `nodemailer` не используется.

**Удаление Unisender**

- Удалить `unisender-driver.ts`, ветку `unisender` в `getEmailDriver`, тест плейсхолдера; обновить [инвентаризацию](../operations/reviews/2026-10-28-legacy-inventory.md) (LEG-29) и [эпик 21.5](../epics/21-5-legacy-cleanup.md).

**Зависимости**

- `nodemailer` (и `@types/nodemailer`) в `packages/auth`; lockfile меняется только на эту зависимость.

## Решения реализации

- **Решение владельца 2026-11-30 (D-35, раунд 1 ревью):** в production драйвер `console` не пишет тело, тему и коды (OTP) письма, только маскированную строку вида `email to j***@domain (не отправлено: SMTP не настроен)`. Деплой не блокируется: явный `EMAIL_DRIVER=console` в production даёт предупреждение при старте. Вход по email без SMTP в production просто не доставляет код. Production определяется так же, как в `checkEmailConfig`/`getEmailDriver` (`NODE_ENV === 'production'`); вне production работает dev-логгер 3.3.2 как раньше.

## Критерии приёмки

- ✅ `EMAIL_DRIVER=smtp` отправляет письмо через тестовый SMTP-приёмник (без внешней сети): адресат, тема, текст, From с именем, Reply-To
- ✅ Режимы implicit TLS и STARTTLS, аутентификация; неверный пароль, недоступный хост и таймаут дают типизированную ошибку
- ✅ В production без `EMAIL_DRIVER`, с неполными настройками `smtp` или с `memory` процесс не стартует, сообщение называет переменные, но не значения
- ✅ Пароль и тело письма отсутствуют в логах и сообщениях ошибок (тест)
- ✅ `integrations.smtp` истинно только при полной конфигурации SMTP
- ✅ `unisender` удалён; `EMAIL_DRIVER=unisender` даёт «Unknown EMAIL_DRIVER»
- ✅ Runbook описывает переменные, SPF/DKIM/DMARC и smoke; образ web собирается с `nodemailer`
- ✅ `pnpm-lock.yaml` отличается только записями `nodemailer`
- ✅ Пять gates CODING_STANDARDS на tested revision; ревью `claude-opus-5-5` без Critical/Important

## Не делать

- ❌ Не хранить настройки SMTP и пароль в БД; не добавлять в Root Admin форму редактирования SMTP
- ❌ Не менять схему БД, файлы и сервисы поддержки (29.1.2) и notifier
- ❌ Не подписывать DKIM в приложении
- ❌ Не расширять scope за пределы карточки: шаблоны писем и очередь повторов принадлежат своим задачам
