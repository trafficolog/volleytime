import { asc, closeDb, db, kbArticles, kbArticleVersions, kbSections, users } from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import type { KbAdminArticle } from '@volley-time/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestApi, listApiRoutes } from './harness'

const codeOf = (body: unknown) => (body as { data?: { code?: string } }).data?.code
const MISSING = 2_147_483_000

/**
 * Task 29.4.1 (H-01): API базы знаний. Матрица ролей для `/api/platform/kb/**` — в
 * platform-roles; здесь — сайт помощи без входа (только опубликованное, 301 со старого адреса,
 * предпросмотр по токену) и IDOR/роли записи: Moderator и Analyst ничего не меняют.
 */
const PUBLIC_ROUTES = ['GET /api/public/kb/articles/:slug', 'GET /api/public/kb/sections']

describe('knowledge base API (29.4.1)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  let support: number, admin: number, moderator: number, analyst: number, player: number
  let sectionId: number
  let draft: KbAdminArticle

  const snapshot = async () =>
    JSON.stringify(
      await Promise.all([
        db.select().from(kbSections).orderBy(asc(kbSections.id)),
        db.select().from(kbArticles).orderBy(asc(kbArticles.id)),
        db.select().from(kbArticleVersions).orderBy(asc(kbArticleVersions.id)),
      ]),
    )

  beforeAll(async () => {
    request = await createTestApi()
    await truncateAll()
    await db.delete(kbArticles)
    await db.delete(kbSections)
    const rows = await db
      .insert(users)
      .values(
        ['support', 'admin', 'moderator', 'analyst', 'player'].map((n) => ({
          name: `KB ${n}`,
          email: `${n}@kb-api.test`,
        })),
      )
      .returning()
    ;[support, admin, moderator, analyst, player] = rows.map((r) => r.id) as [
      number,
      number,
      number,
      number,
      number,
    ]
    await grantPlatformRole(support, 'support')
    await grantPlatformRole(admin, 'admin')
    await grantPlatformRole(moderator, 'moderator')
    await grantPlatformRole(analyst, 'analyst')

    const s = await request('POST', '/api/platform/kb/sections', {
      user: support,
      body: { slug: 'igrokam', title: 'Игрокам' },
    })
    expect(s.status).toBe(201)
    sectionId = (s.body as { id: number }).id
    const a = await request('POST', '/api/platform/kb/articles', {
      user: support,
      body: {
        slug: 'kak-oplatit',
        title: 'Как оплатить игру',
        sectionId,
        body: '## Оплата\n\nТекст',
        roles: ['player'],
        supportTopics: ['Оплата'],
      },
    })
    expect(a.status).toBe(201)
    draft = a.body as KbAdminArticle
  })

  afterAll(async () => {
    await db.delete(kbArticles)
    await db.delete(kbSections)
    await truncateAll()
    await closeDb()
  })

  it('public knowledge base routes are exactly these', async () => {
    const actual = (await listApiRoutes())
      .filter(({ route }) => route.startsWith('/api/public/kb/'))
      .map(({ method, route }) => `${method.toUpperCase()} ${route}`)
      .sort()
    expect(actual).toEqual(PUBLIC_ROUTES)
  })

  it('a draft is not public: same 404 without, with a wrong or another article token', async () => {
    const other = await request('POST', '/api/platform/kb/articles', {
      user: admin,
      body: { slug: 'drugaya', title: 'Другая', sectionId, body: 'Текст', roles: ['coach'] },
    })
    expect(other.status).toBe(201)
    const otherToken = (other.body as KbAdminArticle).previewToken
    for (const query of ['', '?preview=nope', `?preview=${otherToken}`]) {
      const res = await request('GET', `/api/public/kb/articles/kak-oplatit${query}`)
      expect(res.status, query).toBe(404)
      expect(codeOf(res.body)).toBe('kb.article_not_found')
      expect(res.text).not.toContain('Текст')
    }
    const unknown = await request('GET', '/api/public/kb/articles/net-takoy')
    expect(unknown.status).toBe(404)
    const sections = await request('GET', '/api/public/kb/sections')
    expect(sections.status).toBe(200)
    expect(sections.body).toEqual({ sections: [] })

    const preview = await request(
      'GET',
      `/api/public/kb/articles/kak-oplatit?preview=${draft.previewToken}`,
    )
    expect(preview.status).toBe(200)
    expect(preview.body).toMatchObject({ slug: 'kak-oplatit', status: 'draft', preview: true })
    expect(preview.headers.get('cache-control')).toBe('no-store')
    // токен предпросмотра не уходит на сайт помощи
    expect(preview.text).not.toContain(draft.previewToken)
  })

  it('published: visible by role; a slug change answers 301 from the old address', async () => {
    const pub = await request('PATCH', `/api/platform/kb/articles/${draft.id}`, {
      user: support,
      body: { version: draft.version, status: 'published' },
    })
    expect(pub.status).toBe(200)
    const open = await request('GET', '/api/public/kb/articles/kak-oplatit')
    expect(open.status).toBe(200)
    expect(open.body).toMatchObject({
      slug: 'kak-oplatit',
      section: { slug: 'igrokam', title: 'Игрокам' },
      preview: false,
    })
    expect(open.text).not.toContain('previewToken')
    expect(open.text).not.toContain('supportTopics')
    const players = await request('GET', '/api/public/kb/sections?role=player')
    expect((players.body as { sections: unknown[] }).sections).toHaveLength(1)
    const coaches = await request('GET', '/api/public/kb/sections?role=coach')
    expect(coaches.body).toEqual({ sections: [] })
    expect((await request('GET', '/api/public/kb/sections?role=root')).status).toBe(422)

    const moved = await request('PATCH', `/api/platform/kb/articles/${draft.id}`, {
      user: support,
      body: { version: (pub.body as KbAdminArticle).version, slug: 'oplata-igry' },
    })
    expect(moved.status).toBe(200)
    expect((moved.body as KbAdminArticle).oldSlugs).toEqual(['kak-oplatit'])
    const old = await request('GET', '/api/public/kb/articles/kak-oplatit')
    expect(old.status).toBe(301)
    expect(old.headers.get('location')).toBe('/api/public/kb/articles/oplata-igry')
    expect((await request('GET', '/api/public/kb/articles/oplata-igry')).status).toBe(200)

    // архив: ни статьи, ни редиректа, ни раздела
    const archived = await request('PATCH', `/api/platform/kb/articles/${draft.id}`, {
      user: support,
      body: { version: (moved.body as KbAdminArticle).version, status: 'archived' },
    })
    expect(archived.status).toBe(200)
    expect((await request('GET', '/api/public/kb/articles/oplata-igry')).status).toBe(404)
    expect((await request('GET', '/api/public/kb/articles/kak-oplatit')).status).toBe(404)
    expect((await request('GET', '/api/public/kb/sections')).body).toEqual({ sections: [] })
    draft = archived.body as KbAdminArticle
  })

  it('Support and Admin edit; Moderator, Analyst and a player change nothing (403)', async () => {
    const before = await snapshot()
    const writes: [string, string, unknown][] = [
      ['POST', '/api/platform/kb/sections', { slug: 'novyi', title: 'Новый' }],
      ['PATCH', `/api/platform/kb/sections/${sectionId}`, { title: 'Чужое' }],
      [
        'POST',
        '/api/platform/kb/articles',
        { slug: 'chuzhaya', title: 'Чужая', sectionId, body: 'Текст', roles: ['player'] },
      ],
      [
        'PATCH',
        `/api/platform/kb/articles/${draft.id}`,
        { version: draft.version, status: 'draft' },
      ],
    ]
    for (const user of [moderator, analyst, player]) {
      for (const [method, path, body] of writes) {
        const res = await request(method, path, { user, body })
        expect(res.status, `${method} ${path} as ${user}`).toBe(403)
      }
      for (const path of [
        `/api/platform/kb/articles/${draft.id}`,
        `/api/platform/kb/articles/${draft.id}/versions`,
      ]) {
        const res = await request('GET', path, { user })
        expect(res.status).toBe(403)
        expect(res.text).not.toContain(draft.previewToken)
      }
    }
    expect(await snapshot()).toBe(before)

    const versions = await request('GET', `/api/platform/kb/articles/${draft.id}/versions`, {
      user: admin,
    })
    expect(versions.status).toBe(200)
    expect((versions.body as { version: number }[]).map((v) => v.version)).toEqual([4, 3, 2, 1])
  })

  it('IDOR: a missing or malformed id answers 404 and changes nothing', async () => {
    const before = await snapshot()
    for (const id of [MISSING, 'abc', 0]) {
      for (const [method, path, body] of [
        ['GET', `/api/platform/kb/articles/${id}`, undefined],
        ['GET', `/api/platform/kb/articles/${id}/versions`, undefined],
        ['PATCH', `/api/platform/kb/articles/${id}`, { version: 1, title: 'X' }],
        ['PATCH', `/api/platform/kb/sections/${id}`, { title: 'X' }],
      ] as const) {
        const res = await request(method, path, { user: support, body })
        expect(res.status, `${method} ${path}`).toBe(404)
      }
    }
    expect(await snapshot()).toBe(before)
  })

  it('conflicts: stale version, taken slug, unknown section, invalid transition', async () => {
    const stale = await request('PATCH', `/api/platform/kb/articles/${draft.id}`, {
      user: support,
      body: { version: 1, title: 'X' },
    })
    expect([stale.status, codeOf(stale.body)]).toEqual([409, 'kb.stale'])
    const taken = await request('POST', '/api/platform/kb/articles', {
      user: support,
      body: { slug: 'kak-oplatit', title: 'X', sectionId, body: 'Текст', roles: ['player'] },
    })
    expect([taken.status, codeOf(taken.body)]).toEqual([409, 'kb.slug_taken'])
    const section = await request('POST', '/api/platform/kb/articles', {
      user: support,
      body: { slug: 'novaya', title: 'X', sectionId: MISSING, body: 'Текст', roles: ['player'] },
    })
    expect([section.status, codeOf(section.body)]).toEqual([422, 'kb.section_invalid'])
    const transition = await request('PATCH', `/api/platform/kb/articles/${draft.id}`, {
      user: support,
      body: { version: draft.version, status: 'published' },
    })
    expect([transition.status, codeOf(transition.body)]).toEqual([409, 'kb.status_transition'])
    const invalid = await request('POST', '/api/platform/kb/articles', {
      user: support,
      body: { slug: 'Bad Slug', title: '', sectionId, body: ' ', roles: [] },
    })
    expect([invalid.status, codeOf(invalid.body)]).toEqual([422, 'validation_failed'])
  })
})
