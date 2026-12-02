import { randomBytes, timingSafeEqual } from 'node:crypto'

import {
  and,
  asc,
  desc,
  eq,
  kbArticleRedirects,
  kbArticles,
  kbArticleVersions,
  kbSections,
  ne,
  sql,
  users,
  type KbArticleRow,
  type KbSectionRow,
} from '@volley-time/db'
import {
  KB_STATUS_TRANSITIONS,
  kbReadingMinutes,
  type KbAdminArticle,
  type KbAdminArticleListItem,
  type KbAdminSection,
  type KbArticleHint,
  type KbArticleVersionView,
  type KbArticleView,
  type KbRole,
  type KbSectionView,
} from '@volley-time/shared'

import { AUDIT_ACTIONS } from '../audit/actions'
import { auditService } from '../audit/service'
import { assertRootAdmin } from '../permissions/root'
import { type ServiceContext, actorUserId, getDb, inTransaction } from '../shared/context'

import {
  kbArticleNotFound,
  kbSectionInvalid,
  kbSectionNotFound,
  kbSectionSlugTaken,
  kbSlugTaken,
  kbStale,
  kbStatusTransition,
} from './errors'
import {
  CreateKbArticleInput,
  CreateKbSectionInput,
  KbArticleListQuery,
  KbRoleQuery,
  UpdateKbArticleInput,
  UpdateKbSectionInput,
} from './schemas'

type Db = ReturnType<typeof getDb>

/** Ключ `pg_advisory_xact_lock` адресов статей: текущие и прежние адреса проверяются вместе. */
const SLUG_LOCK = sql`hashtext('kb_article_slugs')`
const SECTION_SLUG_UNIQUE = 'kb_sections_slug_unique'
const ARTICLE_SLUG_UNIQUE = 'kb_articles_slug_unique'
const HINTS_LIMIT = 3

/** Нарушение UNIQUE: drizzle оборачивает ошибку Postgres в `cause`. */
const isUniqueViolation = (e: unknown, constraint: string): boolean => {
  for (let err = e, depth = 0; err && typeof err === 'object' && depth < 3; depth++) {
    const pg = err as { code?: string; constraint_name?: string; cause?: unknown }
    if (pg.code === '23505' && pg.constraint_name === constraint) return true
    err = pg.cause
  }
  return false
}

const newPreviewToken = () => randomBytes(24).toString('base64url')

/** Сравнение токена предпросмотра за постоянное время. */
function tokenMatches(expected: string, given: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}

const roleFilter = (role: KbRole | undefined) =>
  role ? sql`${role} = ANY(${kbArticles.roles})` : sql`true`

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`)

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i])

function sectionView(row: KbSectionRow, articles: number): KbAdminSection {
  return { id: row.id, slug: row.slug, title: row.title, sortOrder: row.sortOrder, articles }
}

function toListItem(row: KbArticleRow): KbAdminArticleListItem {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    sectionId: row.sectionId,
    roles: row.roles as KbRole[],
    status: row.status,
    version: row.version,
    readingMinutes: row.readingMinutes,
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function adminView(db: Db, row: KbArticleRow): Promise<KbAdminArticle> {
  const redirects = await db
    .select({ slug: kbArticleRedirects.slug })
    .from(kbArticleRedirects)
    .where(eq(kbArticleRedirects.articleId, row.id))
    .orderBy(asc(kbArticleRedirects.createdAt), asc(kbArticleRedirects.slug))
  return {
    ...toListItem(row),
    body: row.body,
    supportTopics: row.supportTopics,
    previewToken: row.previewToken,
    oldSlugs: redirects.map((r) => r.slug),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

async function sectionExists(db: Db, id: number): Promise<boolean> {
  const [s] = await db.select({ id: kbSections.id }).from(kbSections).where(eq(kbSections.id, id))
  return Boolean(s)
}

async function articleCount(db: Db, sectionId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(kbArticles)
    .where(eq(kbArticles.sectionId, sectionId))
  return Number(row?.n ?? 0)
}

/** Адрес свободен для статьи: не текущий у другой статьи и не прежний адрес другой статьи. */
async function assertSlugFree(db: Db, slug: string, articleId: number | null): Promise<void> {
  const [current] = await db
    .select({ id: kbArticles.id })
    .from(kbArticles)
    .where(
      articleId === null
        ? eq(kbArticles.slug, slug)
        : and(eq(kbArticles.slug, slug), ne(kbArticles.id, articleId)),
    )
  if (current) throw kbSlugTaken()
  const [old] = await db
    .select({ articleId: kbArticleRedirects.articleId })
    .from(kbArticleRedirects)
    .where(eq(kbArticleRedirects.slug, slug))
  if (old && old.articleId !== articleId) throw kbSlugTaken()
}

async function saveVersion(db: Db, row: KbArticleRow, editedBy: number | null): Promise<void> {
  await db.insert(kbArticleVersions).values({
    articleId: row.id,
    version: row.version,
    slug: row.slug,
    sectionId: row.sectionId,
    title: row.title,
    body: row.body,
    roles: row.roles,
    supportTopics: row.supportTopics,
    status: row.status,
    editedBy,
  })
}

/**
 * Сайт помощи (29.4.1, H-01): только опубликованные статьи. Черновик и архив читаются лишь по
 * ссылке предпросмотра; прежний адрес опубликованной статьи ведёт на текущий (301 в API).
 */
export const kbService = {
  /** Разделы с опубликованными статьями; `role` — только статьи этой роли (иначе 422). Пустые не видны. */
  async sections(role?: unknown): Promise<KbSectionView[]> {
    const r = KbRoleQuery.parse(role)
    const rows = await getDb({ userId: 0 })
      .select({ section: kbSections, article: kbArticles })
      .from(kbArticles)
      .innerJoin(kbSections, eq(kbSections.id, kbArticles.sectionId))
      .where(and(eq(kbArticles.status, 'published'), roleFilter(r)))
      .orderBy(
        asc(kbSections.sortOrder),
        asc(kbSections.id),
        asc(kbArticles.title),
        asc(kbArticles.id),
      )
    const out: KbSectionView[] = []
    for (const { section, article } of rows) {
      let view = out.at(-1)
      if (!view || view.slug !== section.slug) {
        view = { slug: section.slug, title: section.title, articles: [] }
        out.push(view)
      }
      view.articles.push({
        slug: article.slug,
        title: article.title,
        roles: article.roles as KbRole[],
        readingMinutes: article.readingMinutes,
        updatedAt: article.updatedAt.toISOString(),
      })
    }
    return out
  },

  /**
   * Статья по адресу. Опубликованная — всем; черновик и архив — только с верным `preview`;
   * прежний адрес опубликованной статьи — `{ redirect }`. Остальное — `null` (один и тот же 404).
   */
  async article(
    slug: string,
    preview?: string,
  ): Promise<{ article: KbArticleView } | { redirect: string } | null> {
    const db = getDb({ userId: 0 })
    const [found] = await db
      .select({ article: kbArticles, section: kbSections })
      .from(kbArticles)
      .innerJoin(kbSections, eq(kbSections.id, kbArticles.sectionId))
      .where(eq(kbArticles.slug, slug))
    if (found) {
      const { article, section } = found
      const published = article.status === 'published'
      const previewOk = !published && !!preview && tokenMatches(article.previewToken, preview)
      if (!published && !previewOk) return null
      return {
        article: {
          slug: article.slug,
          title: article.title,
          section: { slug: section.slug, title: section.title },
          roles: article.roles as KbRole[],
          body: article.body,
          readingMinutes: article.readingMinutes,
          updatedAt: article.updatedAt.toISOString(),
          status: article.status,
          preview: previewOk,
        },
      }
    }
    const [moved] = await db
      .select({ slug: kbArticles.slug })
      .from(kbArticleRedirects)
      .innerJoin(kbArticles, eq(kbArticles.id, kbArticleRedirects.articleId))
      .where(and(eq(kbArticleRedirects.slug, slug), eq(kbArticles.status, 'published')))
    return moved ? { redirect: moved.slug } : null
  },

  /** Подсказки по теме обращения (для H-04): опубликованные статьи с этой темой, без регистра. */
  async hintsForTopic(topic: string, role?: KbRole): Promise<KbArticleHint[]> {
    const t = topic.trim().toLowerCase()
    if (!t) return []
    const r = KbRoleQuery.parse(role)
    return getDb({ userId: 0 })
      .select({
        slug: kbArticles.slug,
        title: kbArticles.title,
        readingMinutes: kbArticles.readingMinutes,
      })
      .from(kbArticles)
      .where(
        and(
          eq(kbArticles.status, 'published'),
          roleFilter(r),
          sql`EXISTS (SELECT 1 FROM unnest(${kbArticles.supportTopics}) AS t(v) WHERE lower(t.v) = ${t})`,
        ),
      )
      .orderBy(desc(kbArticles.updatedAt), asc(kbArticles.id))
      .limit(HINTS_LIMIT)
  },
}

/**
 * База знаний в Root Admin (29.4.1, H-01): разделы, статьи, статусы, версии. Политика `support`
 * (Owner, Admin, Support) проверяется здесь же, по базе, вторым рубежом после API. Каждое изменение
 * статьи увеличивает `version` и сохраняет снимок в `kb_article_versions`; запись журнала — в той
 * же транзакции.
 */
export const platformKbService = {
  async listSections(ctx: ServiceContext): Promise<KbAdminSection[]> {
    await assertRootAdmin(ctx, 'support')
    const rows = await getDb(ctx)
      .select({
        section: kbSections,
        articles: sql<number>`(SELECT count(*)::int FROM kb_articles a WHERE a.section_id = ${kbSections.id})`,
      })
      .from(kbSections)
      .orderBy(asc(kbSections.sortOrder), asc(kbSections.id))
    return rows.map(({ section, articles }) => sectionView(section, Number(articles)))
  },

  async createSection(ctx: ServiceContext, input: CreateKbSectionInput): Promise<KbAdminSection> {
    await assertRootAdmin(ctx, 'support')
    const data = CreateKbSectionInput.parse(input)
    try {
      return await inTransaction(ctx, async (tx) => {
        const [row] = await getDb(tx).insert(kbSections).values(data).returning()
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.KB_SECTION_CREATED,
          entityType: 'kb_section',
          entityId: row!.id,
          newValue: { slug: row!.slug, title: row!.title, sortOrder: row!.sortOrder },
        })
        return sectionView(row!, 0)
      })
    } catch (e) {
      if (isUniqueViolation(e, SECTION_SLUG_UNIQUE)) throw kbSectionSlugTaken()
      throw e
    }
  },

  /** Название и порядок раздела; адрес раздела не меняется. */
  async updateSection(
    ctx: ServiceContext,
    id: number,
    input: UpdateKbSectionInput,
  ): Promise<KbAdminSection> {
    await assertRootAdmin(ctx, 'support')
    const data = UpdateKbSectionInput.parse(input)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const [current] = await db
        .select()
        .from(kbSections)
        .where(eq(kbSections.id, id))
        .for('update')
      if (!current) throw kbSectionNotFound()
      const oldValue: Record<string, unknown> = {}
      const patch: Partial<Pick<KbSectionRow, 'title' | 'sortOrder'>> = {}
      if (data.title !== undefined && data.title !== current.title) {
        patch.title = data.title
        oldValue.title = current.title
      }
      if (data.sortOrder !== undefined && data.sortOrder !== current.sortOrder) {
        patch.sortOrder = data.sortOrder
        oldValue.sortOrder = current.sortOrder
      }
      let row = current
      if (Object.keys(patch).length > 0) {
        const [updated] = await db
          .update(kbSections)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(kbSections.id, id))
          .returning()
        row = updated!
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.KB_SECTION_UPDATED,
          entityType: 'kb_section',
          entityId: id,
          oldValue,
          newValue: patch,
        })
      }
      return sectionView(row, await articleCount(db, id))
    })
  },

  /** Статьи всех статусов (без текста), свежие первыми; фильтр по статусу, разделу, названию. */
  async listArticles(
    ctx: ServiceContext,
    query: KbArticleListQuery = {},
  ): Promise<KbAdminArticleListItem[]> {
    await assertRootAdmin(ctx, 'support')
    const q = KbArticleListQuery.parse(query)
    const conditions = [
      q.status ? eq(kbArticles.status, q.status) : undefined,
      q.sectionId ? eq(kbArticles.sectionId, q.sectionId) : undefined,
      q.q ? sql`${kbArticles.title} ILIKE ${`%${escapeLike(q.q)}%`}` : undefined,
    ].filter((c) => c !== undefined)
    const rows = await getDb(ctx)
      .select()
      .from(kbArticles)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(kbArticles.updatedAt), desc(kbArticles.id))
    return rows.map(toListItem)
  },

  async getArticle(ctx: ServiceContext, id: number): Promise<KbAdminArticle> {
    await assertRootAdmin(ctx, 'support')
    const db = getDb(ctx)
    const [row] = await db.select().from(kbArticles).where(eq(kbArticles.id, id))
    if (!row) throw kbArticleNotFound()
    return adminView(db, row)
  },

  /** Новая статья — черновик, версия 1. */
  async createArticle(ctx: ServiceContext, input: CreateKbArticleInput): Promise<KbAdminArticle> {
    await assertRootAdmin(ctx, 'support')
    const data = CreateKbArticleInput.parse(input)
    const actor = actorUserId(ctx)
    try {
      return await inTransaction(ctx, async (tx) => {
        const db = getDb(tx)
        if (!(await sectionExists(db, data.sectionId))) throw kbSectionInvalid()
        await db.execute(sql`SELECT pg_advisory_xact_lock(${SLUG_LOCK})`)
        await assertSlugFree(db, data.slug, null)
        const [row] = await db
          .insert(kbArticles)
          .values({
            ...data,
            readingMinutes: kbReadingMinutes(data.body),
            previewToken: newPreviewToken(),
            createdBy: actor,
            updatedBy: actor,
          })
          .returning()
        await saveVersion(db, row!, actor)
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.KB_ARTICLE_CREATED,
          entityType: 'kb_article',
          entityId: row!.id,
          newValue: { slug: row!.slug, title: row!.title, sectionId: row!.sectionId },
        })
        return adminView(db, row!)
      })
    } catch (e) {
      if (isUniqueViolation(e, ARTICLE_SLUG_UNIQUE)) throw kbSlugTaken()
      throw e
    }
  },

  /**
   * Правка статьи и смена статуса. Смена адреса оставляет прежний в `kb_article_redirects` (301);
   * возврат к своему прежнему адресу снимает его редирект. Без изменений — без новой версии.
   */
  async updateArticle(
    ctx: ServiceContext,
    id: number,
    input: UpdateKbArticleInput,
  ): Promise<KbAdminArticle> {
    await assertRootAdmin(ctx, 'support')
    const data = UpdateKbArticleInput.parse(input)
    const actor = actorUserId(ctx)
    try {
      return await inTransaction(ctx, async (tx) => {
        const db = getDb(tx)
        const [current] = await db
          .select()
          .from(kbArticles)
          .where(eq(kbArticles.id, id))
          .for('update')
        if (!current) throw kbArticleNotFound()
        if (current.version !== data.version) throw kbStale()

        const patch: Partial<KbArticleRow> = {}
        if (data.title !== undefined && data.title !== current.title) patch.title = data.title
        if (data.body !== undefined && data.body !== current.body) {
          patch.body = data.body
          patch.readingMinutes = kbReadingMinutes(data.body)
        }
        if (data.roles !== undefined && !sameList(data.roles, current.roles)) {
          patch.roles = data.roles
        }
        if (
          data.supportTopics !== undefined &&
          !sameList(data.supportTopics, current.supportTopics)
        ) {
          patch.supportTopics = data.supportTopics
        }
        if (data.sectionId !== undefined && data.sectionId !== current.sectionId) {
          if (!(await sectionExists(db, data.sectionId))) throw kbSectionInvalid()
          patch.sectionId = data.sectionId
        }
        const statusChanged = data.status !== undefined && data.status !== current.status
        if (statusChanged) {
          if (!KB_STATUS_TRANSITIONS[current.status].includes(data.status!)) {
            throw kbStatusTransition()
          }
          patch.status = data.status
          if (data.status === 'published') patch.publishedAt = new Date()
        }
        const slugChanged = data.slug !== undefined && data.slug !== current.slug
        if (slugChanged) {
          await db.execute(sql`SELECT pg_advisory_xact_lock(${SLUG_LOCK})`)
          await assertSlugFree(db, data.slug!, id)
          patch.slug = data.slug
        }
        if (Object.keys(patch).length === 0) return adminView(db, current)

        if (slugChanged) {
          // возврат к своему прежнему адресу: редирект с него больше не нужен
          await db
            .delete(kbArticleRedirects)
            .where(
              and(eq(kbArticleRedirects.slug, data.slug!), eq(kbArticleRedirects.articleId, id)),
            )
          await db.insert(kbArticleRedirects).values({ slug: current.slug, articleId: id })
        }
        const [row] = await db
          .update(kbArticles)
          .set({ ...patch, version: current.version + 1, updatedBy: actor, updatedAt: new Date() })
          .where(eq(kbArticles.id, id))
          .returning()
        await saveVersion(db, row!, actor)
        const fields = Object.keys(patch).filter(
          (k) => k !== 'readingMinutes' && k !== 'publishedAt',
        )
        await auditService.record(tx, {
          action: statusChanged
            ? AUDIT_ACTIONS.KB_ARTICLE_STATUS_CHANGED
            : AUDIT_ACTIONS.KB_ARTICLE_UPDATED,
          entityType: 'kb_article',
          entityId: id,
          oldValue: {
            version: current.version,
            ...(statusChanged ? { status: current.status } : {}),
            ...(slugChanged ? { slug: current.slug } : {}),
          },
          newValue: {
            version: row!.version,
            fields,
            ...(statusChanged ? { status: row!.status } : {}),
            ...(slugChanged ? { slug: row!.slug } : {}),
          },
        })
        return adminView(db, row!)
      })
    } catch (e) {
      if (isUniqueViolation(e, ARTICLE_SLUG_UNIQUE)) throw kbSlugTaken()
      throw e
    }
  },

  /** Версии статьи, новые первыми, с автором правки. */
  async listVersions(ctx: ServiceContext, id: number): Promise<KbArticleVersionView[]> {
    await assertRootAdmin(ctx, 'support')
    const db = getDb(ctx)
    const [exists] = await db
      .select({ id: kbArticles.id })
      .from(kbArticles)
      .where(eq(kbArticles.id, id))
    if (!exists) throw kbArticleNotFound()
    const rows = await db
      .select({ v: kbArticleVersions, editorName: users.name })
      .from(kbArticleVersions)
      .leftJoin(users, eq(users.id, kbArticleVersions.editedBy))
      .where(eq(kbArticleVersions.articleId, id))
      .orderBy(desc(kbArticleVersions.version))
    return rows.map(({ v, editorName }) => ({
      version: v.version,
      slug: v.slug,
      title: v.title,
      sectionId: v.sectionId,
      roles: v.roles as KbRole[],
      supportTopics: v.supportTopics,
      status: v.status,
      body: v.body,
      editedBy: v.editedBy === null ? null : { id: v.editedBy, name: editorName },
      createdAt: v.createdAt.toISOString(),
    }))
  },
}
