/**
 * База знаний (29.4.1, H-01): разделы и статьи help.volleytime.by. Значения enum не удаляются
 * (правило 6 ADR v3).
 */

/** Статусы статьи: черновик → опубликована → в архиве; архив можно вернуть в черновик. */
export const KB_ARTICLE_STATUSES = ['draft', 'published', 'archived'] as const
export type KbArticleStatus = (typeof KB_ARTICLE_STATUSES)[number]

/** Допустимые переходы статуса; остальные — 409 `kb.status_transition`. */
export const KB_STATUS_TRANSITIONS: Record<KbArticleStatus, readonly KbArticleStatus[]> = {
  draft: ['published', 'archived'],
  published: ['archived'],
  archived: ['draft'],
}

/** Роли читателя: статья может относиться к нескольким. */
export const KB_ROLES = ['player', 'coach', 'organizer'] as const
export type KbRole = (typeof KB_ROLES)[number]

/** Адрес статьи или раздела: строчные латинские буквы и цифры через дефис. */
export const KB_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const KB_SLUG_MAX = 120
export const KB_TITLE_MAX = 200
export const KB_SECTION_TITLE_MAX = 120
/** Текст статьи — Markdown (заголовки, списки, врезка «Важно», скриншоты по ссылке). */
export const KB_BODY_MAX = 100_000
export const KB_TOPICS_MAX = 20
/** Темы обращений — та же длина, что у темы обращения (`SUPPORT_TOPIC_MAX`). */
export const KB_TOPIC_MAX = 120
/** Скорость чтения для «N мин»: слов в минуту. */
export const KB_WORDS_PER_MINUTE = 180

/**
 * Заменяет картинки Markdown `![alt](url)` пробелом. Линейный проход через `indexOf`
 * вместо регулярного выражения (CodeQL js/polynomial-redos).
 */
export function stripMarkdownImages(body: string): string {
  let out = ''
  let pos = 0
  for (;;) {
    const start = body.indexOf('![', pos)
    if (start === -1) break
    const close = body.indexOf(']', start + 2)
    if (close === -1) break
    if (body[close + 1] !== '(') {
      out += body.slice(pos, close + 1)
      pos = close + 1
      continue
    }
    const end = body.indexOf(')', close + 2)
    if (end === -1) break
    out += body.slice(pos, start) + ' '
    pos = end + 1
  }
  return out + body.slice(pos)
}

/** Время чтения в минутах (минимум 1): слова текста без ссылок картинок Markdown. */
export function kbReadingMinutes(body: string): number {
  const text = stripMarkdownImages(body)
  const words = text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0
  return Math.max(1, Math.ceil(words / KB_WORDS_PER_MINUTE))
}

/** Статья в списке раздела на сайте помощи. */
export interface KbArticleListItem {
  slug: string
  title: string
  roles: KbRole[]
  readingMinutes: number
  updatedAt: string
}

/** Раздел сайта помощи с опубликованными статьями (`GET /api/public/kb/sections`). */
export interface KbSectionView {
  slug: string
  title: string
  articles: KbArticleListItem[]
}

/** Статья сайта помощи (`GET /api/public/kb/articles/{slug}`); `preview` — черновик по ссылке. */
export interface KbArticleView {
  slug: string
  title: string
  section: { slug: string; title: string }
  roles: KbRole[]
  body: string
  readingMinutes: number
  updatedAt: string
  status: KbArticleStatus
  preview: boolean
}

/** Раздел в Root Admin: со счётчиком статей всех статусов. */
export interface KbAdminSection {
  id: number
  slug: string
  title: string
  sortOrder: number
  articles: number
}

/** Статья в списке Root Admin (без текста). */
export interface KbAdminArticleListItem {
  id: number
  slug: string
  title: string
  sectionId: number
  roles: KbRole[]
  status: KbArticleStatus
  version: number
  readingMinutes: number
  updatedAt: string
}

/** Статья в редакторе Root Admin: текст, темы обращений, прежние адреса, ссылка предпросмотра. */
export interface KbAdminArticle extends KbAdminArticleListItem {
  body: string
  supportTopics: string[]
  previewToken: string
  oldSlugs: string[]
  publishedAt: string | null
  createdAt: string
}

/** Сохранённая версия статьи (снимок после каждого изменения). */
export interface KbArticleVersionView {
  version: number
  slug: string
  title: string
  sectionId: number
  roles: KbRole[]
  supportTopics: string[]
  status: KbArticleStatus
  body: string
  editedBy: { id: number; name: string | null } | null
  createdAt: string
}

/** Подсказка статьи по теме обращения (для H-04): только опубликованные. */
export interface KbArticleHint {
  slug: string
  title: string
  readingMinutes: number
}
