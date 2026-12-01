import { z } from 'zod'

export const CreateOrganizationInput = z.object({
  name: z.string().min(2).max(100),
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  description: z.string().max(500).optional(),
  city: z.string().max(100).optional(),
  defaultMemberStatus: z.enum(['active', 'pending']).optional(),
})
export type CreateOrganizationInput = z.infer<typeof CreateOrganizationInput>

export const UpdateOrganizationInput = z.object({
  name: z.string().min(2).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  defaultMemberStatus: z.enum(['active', 'pending']).optional(),
  defaultCurrency: z.string().length(3).optional(),
  defaultTimezone: z.string().max(64).optional(),
  subscriptionsEnabled: z.boolean().optional(),
})
export type UpdateOrganizationInput = z.infer<typeof UpdateOrganizationInput>

/** Последний режим Mini App в группе (30.1.3, M-25): `PATCH /me/memberships/{groupId}`. */
export const SetLastModeInput = z.object({ lastMode: z.enum(['play', 'manage', 'coach']) }).strict()
