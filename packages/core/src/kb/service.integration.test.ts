import { asc, auditLog, closeDb, db, eq, kbArticles, kbSections, users } from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { kbService, platformKbService } from './index'

/**
 * Task 29.4.1 (H-01): база знаний — сервис. Сайт помощи видит только опубликованное; смена адреса
 * оставляет 301; архив не попадает в разделы и подсказки; каждое изменение — новая версия.
 */
describe('knowledge base service (29.4.1)', () => {
  let support: number, moderator: number, analyst: number, outsider: number
  let sectionId: number, otherSectionId: number

  const ctx = (userId: number) => ({ userId })
  const article = (over: Record<string, unknown> = {}) =>
    platformKbService.createArticle(ctx(support), {
      slug: 'kak-zapisatsya',
      title: 'Как записаться на игру',
      sectionId,
      body: '## Запись\n\n- Откройте событие\n- Нажмите «Записаться»\n\n> **Важно:** оплата — у организатора',
      roles: ['player'],
      supportTopics: ['Запись на игру'],
      ...over,
    })

  beforeAll(async () => {
    await truncateAll()
    const rows = await db
      .insert(users)
      .values(
        ['support', 'moderator', 'analyst', 'outsider'].map((n) => ({
          name: `KB ${n}`,
          email: `${n}@kb.test`,
        })),
      )
      .returning()
    ;[support, moderator, analyst, outsider] = rows.map((r) => r.id) as [
      number,
      number,
      number,
      number,
    ]
    await grantPlatformRole(support, 'support')
    await grantPlatformRole(moderator, 'moderator')
    await grantPlatformRole(analyst, 'analyst')
  })

  beforeEach(async () => {
    await db.delete(kbArticles)
    await db.delete(kbSections)
    await db.delete(auditLog)
    sectionId = (
      await platformKbService.createSection(ctx(support), { slug: 'igrokam', title: 'Игрокам' })
    ).id
    otherSectionId = (
      await platformKbService.createSection(ctx(support), {
        slug: 'pervye-shagi-organizatora',
        title: 'Первые шаги организатора',
        sortOrder: 1,
      })
    ).id
  })

  afterAll(async () => {
    await db.delete(kbArticles)
    await db.delete(kbSections)
    await truncateAll()
    await closeDb()
  })

  it('a new article is a hidden draft with version 1, reading time and a preview token', async () => {
    const a = await article()
    expect(a).toMatchObject({ status: 'draft', version: 1, readingMinutes: 1, oldSlugs: [] })
    expect(a.previewToken).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(await kbService.sections()).toEqual([])
    expect(await kbService.article(a.slug)).toBeNull()
    expect(await kbService.article(a.slug, 'wrong-token')).toBeNull()
    const preview = await kbService.article(a.slug, a.previewToken)
    expect(preview).toMatchObject({ article: { status: 'draft', preview: true } })
    const versions = await platformKbService.listVersions(ctx(support), a.id)
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ version: 1, status: 'draft', editedBy: { id: support } })
  })

  it('publish shows the article in its section and by role; archive hides it from sections and hints', async () => {
    const a = await article({ roles: ['player', 'coach'] })
    await article({
      slug: 'zapusk-gruppy',
      title: 'Запуск группы',
      sectionId: otherSectionId,
      roles: ['organizer'],
      supportTopics: [],
    })
    const pub = await platformKbService.updateArticle(ctx(support), a.id, {
      version: 1,
      status: 'published',
    })
    expect(pub).toMatchObject({ status: 'published', version: 2 })
    expect(pub.publishedAt).not.toBeNull()

    const sections = await kbService.sections()
    expect(sections).toEqual([
      {
        slug: 'igrokam',
        title: 'Игрокам',
        articles: [expect.objectContaining({ slug: a.slug, roles: ['player', 'coach'] })],
      },
    ])
    expect(await kbService.sections('coach')).toHaveLength(1)
    expect(await kbService.sections('organizer')).toEqual([])
    expect(await kbService.hintsForTopic('  запись НА игру ')).toEqual([
      { slug: a.slug, title: a.title, readingMinutes: 1 },
    ])
    expect(await kbService.hintsForTopic('запись на игру', 'organizer')).toEqual([])

    await platformKbService.updateArticle(ctx(support), a.id, { version: 2, status: 'archived' })
    expect(await kbService.sections()).toEqual([])
    expect(await kbService.hintsForTopic('Запись на игру')).toEqual([])
    expect(await kbService.article(a.slug)).toBeNull()
    expect(await kbService.article(a.slug, pub.previewToken)).toMatchObject({
      article: { status: 'archived', preview: true },
    })
  })

  it('status transitions follow draft → published → archived → draft', async () => {
    const a = await article()
    await expect(
      platformKbService.updateArticle(ctx(support), a.id, { version: 1, status: 'archived' }),
    ).resolves.toMatchObject({ status: 'archived' })
    await expect(
      platformKbService.updateArticle(ctx(support), a.id, { version: 2, status: 'published' }),
    ).rejects.toMatchObject({ code: 'kb.status_transition' })
    await platformKbService.updateArticle(ctx(support), a.id, { version: 2, status: 'draft' })
    await platformKbService.updateArticle(ctx(support), a.id, { version: 3, status: 'published' })
    await expect(
      platformKbService.updateArticle(ctx(support), a.id, { version: 4, status: 'draft' }),
    ).rejects.toMatchObject({ code: 'kb.status_transition' })
  })

  it('a slug change leaves a redirect; the old slug cannot be taken by another article', async () => {
    const a = await article()
    await platformKbService.updateArticle(ctx(support), a.id, { version: 1, status: 'published' })
    const moved = await platformKbService.updateArticle(ctx(support), a.id, {
      version: 2,
      slug: 'zapis-na-igru',
    })
    expect(moved.oldSlugs).toEqual(['kak-zapisatsya'])
    expect(await kbService.article('kak-zapisatsya')).toEqual({ redirect: 'zapis-na-igru' })
    expect(await kbService.article('zapis-na-igru')).toMatchObject({
      article: { slug: 'zapis-na-igru' },
    })
    // ещё одна смена: оба прежних адреса ведут на текущий
    await platformKbService.updateArticle(ctx(support), a.id, { version: 3, slug: 'zapis' })
    expect(await kbService.article('kak-zapisatsya')).toEqual({ redirect: 'zapis' })
    expect(await kbService.article('zapis-na-igru')).toEqual({ redirect: 'zapis' })

    await expect(article({ slug: 'kak-zapisatsya' })).rejects.toMatchObject({
      code: 'kb.slug_taken',
    })
    await expect(article({ slug: 'zapis' })).rejects.toMatchObject({ code: 'kb.slug_taken' })
    const b = await article({ slug: 'drugaya' })
    await expect(
      platformKbService.updateArticle(ctx(support), b.id, { version: 1, slug: 'zapis-na-igru' }),
    ).rejects.toMatchObject({ code: 'kb.slug_taken' })

    // возврат к своему прежнему адресу снимает его редирект
    const back = await platformKbService.updateArticle(ctx(support), a.id, {
      version: 4,
      slug: 'kak-zapisatsya',
    })
    expect(back.oldSlugs.sort()).toEqual(['zapis', 'zapis-na-igru'])
    expect(await kbService.article('kak-zapisatsya')).toMatchObject({
      article: { slug: 'kak-zapisatsya' },
    })
    expect(await kbService.article('zapis')).toEqual({ redirect: 'kak-zapisatsya' })

    // редирект архивной статьи не ведёт никуда: тот же 404
    await platformKbService.updateArticle(ctx(support), a.id, { version: 5, status: 'archived' })
    expect(await kbService.article('zapis')).toBeNull()
  })

  it('edits bump the version and keep a snapshot; a stale version is refused', async () => {
    const a = await article()
    const long = Array.from({ length: 400 }, (_, i) => `слово${i}`).join(' ')
    const edited = await platformKbService.updateArticle(ctx(support), a.id, {
      version: 1,
      title: 'Запись на игру',
      body: `${long}\n\n![Скриншот](https://help.volleytime.by/img/1.png)`,
      roles: ['coach', 'player', 'coach'],
      supportTopics: ['Оплата', 'оплата', ' Запись '],
      sectionId: otherSectionId,
    })
    expect(edited).toMatchObject({
      version: 2,
      readingMinutes: 3,
      roles: ['player', 'coach'],
      supportTopics: ['Оплата', 'Запись'],
      sectionId: otherSectionId,
    })
    // без изменений — без новой версии
    const same = await platformKbService.updateArticle(ctx(support), a.id, {
      version: 2,
      title: 'Запись на игру',
    })
    expect(same.version).toBe(2)
    await expect(
      platformKbService.updateArticle(ctx(support), a.id, { version: 1, title: 'Чужая правка' }),
    ).rejects.toMatchObject({ code: 'kb.stale' })
    await expect(
      platformKbService.updateArticle(ctx(support), a.id, { version: 2, sectionId: 2_147_483_000 }),
    ).rejects.toMatchObject({ code: 'kb.section_invalid' })

    const versions = await platformKbService.listVersions(ctx(support), a.id)
    expect(versions.map((v) => [v.version, v.title])).toEqual([
      [2, 'Запись на игру'],
      [1, 'Как записаться на игру'],
    ])
    const audit = await db
      .select({ action: auditLog.action, entityId: auditLog.entityId })
      .from(auditLog)
      .where(eq(auditLog.entityType, 'kb_article'))
      .orderBy(asc(auditLog.id))
    expect(audit).toEqual([
      { action: 'kb_article.created', entityId: a.id },
      { action: 'kb_article.updated', entityId: a.id },
    ])
  })

  it('sections: unique slug, rename keeps the slug, counts all statuses', async () => {
    await expect(
      platformKbService.createSection(ctx(support), { slug: 'igrokam', title: 'Дубль' }),
    ).rejects.toMatchObject({ code: 'kb.section_slug_taken' })
    await article()
    const renamed = await platformKbService.updateSection(ctx(support), sectionId, {
      title: 'Для игроков',
    })
    expect(renamed).toMatchObject({ slug: 'igrokam', title: 'Для игроков', articles: 1 })
    await expect(
      platformKbService.updateSection(ctx(support), sectionId, { slug: 'novyi' } as never),
    ).rejects.toThrow()
    await expect(
      platformKbService.updateSection(ctx(support), 2_147_483_000, { title: 'X' }),
    ).rejects.toMatchObject({ code: 'kb.section_not_found' })
    expect((await platformKbService.listSections(ctx(support))).map((s) => s.slug)).toEqual([
      'igrokam',
      'pervye-shagi-organizatora',
    ])
  })

  it('the service checks the platform role itself (second line after the API)', async () => {
    const a = await article()
    for (const [user, code] of [
      [moderator, 'forbidden.platform_role'],
      [analyst, 'forbidden.platform_role'],
      [outsider, 'forbidden.root_only'],
    ] as const) {
      await expect(platformKbService.listArticles(ctx(user))).rejects.toMatchObject({ code })
      await expect(platformKbService.getArticle(ctx(user), a.id)).rejects.toMatchObject({ code })
      await expect(
        platformKbService.updateArticle(ctx(user), a.id, { version: 1, status: 'published' }),
      ).rejects.toMatchObject({ code })
      await expect(
        platformKbService.createSection(ctx(user), { slug: 'x', title: 'X' }),
      ).rejects.toMatchObject({ code })
    }
    const [row] = await db.select().from(kbArticles).where(eq(kbArticles.id, a.id))
    expect(row).toMatchObject({ status: 'draft', version: 1 })
  })
})
