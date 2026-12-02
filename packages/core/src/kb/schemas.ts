import {
  KB_BODY_MAX,
  KB_ROLES,
  KB_SECTION_TITLE_MAX,
  KB_SLUG_MAX,
  KB_SLUG_PATTERN,
  KB_TITLE_MAX,
  KB_TOPIC_MAX,
  KB_TOPICS_MAX,
  KB_ARTICLE_STATUSES,
} from '@volley-time/shared'
import { z } from 'zod'

const Slug = z.string().trim().min(1).max(KB_SLUG_MAX).regex(KB_SLUG_PATTERN)
const Title = z.string().trim().min(1).max(KB_TITLE_MAX)
const Body = z
  .string()
  .max(KB_BODY_MAX)
  .refine((s) => s.trim().length > 0, 'Текст статьи пуст')
const Id = z.number().int().min(1).max(2_147_483_647)
/** Роли без повторов, в порядке `KB_ROLES`. */
const Roles = z
  .array(z.enum(KB_ROLES))
  .min(1)
  .max(KB_ROLES.length * 2)
  .transform((roles) => KB_ROLES.filter((r) => roles.includes(r)))
/** Темы обращений: обрезка пробелов, без повторов без учёта регистра. */
const Topics = z
  .array(z.string().trim().min(1).max(KB_TOPIC_MAX))
  .max(KB_TOPICS_MAX)
  .transform((topics) => {
    const seen = new Set<string>()
    return topics.filter((t) => {
      const key = t.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  })
const SortOrder = z.number().int().min(0).max(10_000)

export const CreateKbSectionInput = z
  .object({
    slug: Slug,
    title: z.string().trim().min(1).max(KB_SECTION_TITLE_MAX),
    sortOrder: SortOrder.default(0),
  })
  .strict()
export type CreateKbSectionInput = z.input<typeof CreateKbSectionInput>

/** Адрес раздела не меняется: правка — название и порядок. */
export const UpdateKbSectionInput = z
  .object({
    title: z.string().trim().min(1).max(KB_SECTION_TITLE_MAX).optional(),
    sortOrder: SortOrder.optional(),
  })
  .strict()
export type UpdateKbSectionInput = z.input<typeof UpdateKbSectionInput>

/** Новая статья — всегда черновик. */
export const CreateKbArticleInput = z
  .object({
    slug: Slug,
    title: Title,
    sectionId: Id,
    body: Body,
    roles: Roles,
    supportTopics: Topics.default([]),
  })
  .strict()
export type CreateKbArticleInput = z.input<typeof CreateKbArticleInput>

/** Правка статьи: `version` из редактора обязателен (409 `kb.stale` при чужой правке). */
export const UpdateKbArticleInput = z
  .object({
    version: Id,
    slug: Slug.optional(),
    title: Title.optional(),
    sectionId: Id.optional(),
    body: Body.optional(),
    roles: Roles.optional(),
    supportTopics: Topics.optional(),
    status: z.enum(KB_ARTICLE_STATUSES).optional(),
  })
  .strict()
export type UpdateKbArticleInput = z.input<typeof UpdateKbArticleInput>

export const KbArticleListQuery = z
  .object({
    status: z.enum(KB_ARTICLE_STATUSES).optional(),
    sectionId: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
    q: z.string().trim().max(KB_TITLE_MAX).optional(),
  })
  .strict()
export type KbArticleListQuery = z.input<typeof KbArticleListQuery>

export const KbRoleQuery = z.enum(KB_ROLES).optional()
