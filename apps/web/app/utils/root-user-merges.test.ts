import type {
  UserDuplicateAccount,
  UserMergeConflictReason,
  UserMergeSummary,
} from '@volley-time/shared'
import { describe, expect, it } from 'vitest'

import {
  accountMeta,
  accountTitle,
  mergeConflictText,
  mergeErrorView,
  mergeMovedLines,
  mergeStatus,
  pairReasonText,
} from './root-user-merges'

const NOW = new Date('2026-12-01T12:00:00.000Z')
const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()

const account = (over: Partial<UserDuplicateAccount> = {}): UserDuplicateAccount => ({
  id: 1,
  name: 'Маша Волкова',
  email: null,
  telegramUsername: 'm_volk',
  telegramLinked: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  groups: 2,
  bookings: 14,
  ...over,
})

function summary(over: Partial<UserMergeSummary> = {}): UserMergeSummary {
  return {
    id: 5,
    primary: { id: 1, name: 'Маша Волкова' },
    secondary: { id: 2, name: 'Maria Volk' },
    author: { id: 9, name: 'Админ' },
    createdAt: iso(NOW.getTime() - 2 * DAY),
    undoUntil: iso(NOW.getTime() + 5 * DAY),
    undoneAt: null,
    canUndo: true,
    moved: {
      bookings: 3,
      payments: 2,
      subscriptions: 1,
      autoBookings: 0,
      inviteRequests: 0,
      memberships: 1,
      mergedMemberships: 1,
      ownedGroups: 0,
      signInMethods: 1,
    },
    ...over,
  }
}

describe('pairReasonText', () => {
  it('names the reasons in plain words', () => {
    expect(pairReasonText(['name'])).toBe('одинаковое имя')
    expect(pairReasonText(['phone'])).toBe('один телефон')
    expect(pairReasonText(['name', 'phone'])).toBe('одинаковое имя и один телефон')
    expect(pairReasonText([])).toBe('похожи')
  })
})

describe('accountTitle and accountMeta', () => {
  it('shows the name with @telegram or the email', () => {
    expect(accountTitle(account())).toEqual({ name: 'Маша Волкова', contact: '@m_volk' })
    expect(
      accountTitle(
        account({
          name: 'Maria',
          telegramUsername: null,
          telegramLinked: false,
          email: 'maria@vt.by',
        }),
      ),
    ).toEqual({ name: 'Maria', contact: 'maria@vt.by' })
    expect(
      accountTitle(account({ name: '  ', telegramUsername: null, telegramLinked: true })),
    ).toEqual({ name: 'Без имени', contact: 'Telegram' })
  })

  it('describes sign-in, bookings and groups with Russian plurals', () => {
    expect(accountMeta(account())).toBe('Telegram · 14 записей · 2 группы')
    expect(
      accountMeta(
        account({
          telegramLinked: false,
          telegramUsername: null,
          email: 'a@b.by',
          bookings: 1,
          groups: 1,
        }),
      ),
    ).toBe('email · 1 запись · 1 группа')
    expect(
      accountMeta(account({ telegramLinked: false, email: 'a@b.by', bookings: 3, groups: 0 })),
    ).toBe('email · 3 записи · нет групп')
  })
})

describe('mergeConflictText', () => {
  const reasons: UserMergeConflictReason[] = [
    'same_event',
    'same_series',
    'invite_request',
    'collection_payment',
    'ownership_transfer',
    'both_email',
    'both_telegram',
    'membership_changed',
    'ownership_changed',
  ]
  it('has a distinct Russian text for every reason', () => {
    const texts = reasons.map((r) => mergeConflictText(r))
    expect(new Set(texts).size).toBe(reasons.length)
    for (const t of texts) expect(t).toMatch(/[а-яё]/i)
    expect(mergeConflictText('same_event')).toContain('одно событие')
    expect(mergeConflictText('both_email')).toContain('email')
    expect(mergeConflictText('both_telegram')).toContain('Telegram')
  })
})

describe('mergeErrorView', () => {
  const err = (status: number, code: string, extra: Record<string, unknown> = {}) => ({
    statusCode: status,
    data: { data: { code, ...extra } },
  })

  it('lists every conflict of a refused merge', () => {
    const view = mergeErrorView(
      err(409, 'platform.user_merge_conflict', {
        conflicts: [
          { reason: 'same_event', ids: [4] },
          { reason: 'both_email', ids: [] },
        ],
      }),
    )
    expect(view.conflicts).toEqual([
      mergeConflictText('same_event'),
      mergeConflictText('both_email'),
    ])
    expect(view.message).toContain('невозможн')
    expect(view.stale).toBe(false)
  })

  it('explains the other refusals and marks stale lists', () => {
    expect(mergeErrorView(err(409, 'platform.user_merge_staff')).message).toContain(
      'команды платформы',
    )
    expect(mergeErrorView(err(409, 'platform.user_merge_blocked')).message).toContain(
      'заблокирован',
    )
    const merged = mergeErrorView(err(409, 'platform.user_merged'))
    expect(merged.message).toContain('уже склеена')
    expect(merged.stale).toBe(true)
    expect(mergeErrorView(err(409, 'platform.user_merge_not_last')).message).toContain(
      'более позднюю склейку',
    )
    expect(mergeErrorView(err(409, 'platform.user_merge_expired')).message).toContain('7 дней')
    expect(mergeErrorView(err(409, 'platform.user_merge_undone')).stale).toBe(true)
    expect(mergeErrorView(err(404, 'platform.user_not_found')).stale).toBe(true)
    expect(mergeErrorView(err(403, 'forbidden.platform_role')).message).toBe('Недостаточно прав')
  })

  it('falls back for an unknown shape', () => {
    expect(mergeErrorView(new Error('boom')).message).toBe('Не удалось выполнить действие')
    expect(mergeErrorView(new Error('boom'), 'Свой текст').message).toBe('Свой текст')
    expect(
      mergeErrorView(err(409, 'platform.user_merge_conflict', { conflicts: 'x' })).conflicts,
    ).toEqual([])
  })
})

describe('mergeMovedLines', () => {
  it('lists only what was moved, with counts', () => {
    expect(mergeMovedLines(summary().moved)).toEqual([
      'записей: 3',
      'платежей: 2',
      'абонементов: 1',
      'членств: 1 (общих групп: 1)',
      'способов входа: 1',
    ])
    expect(
      mergeMovedLines({
        ...summary().moved,
        bookings: 0,
        payments: 0,
        subscriptions: 0,
        memberships: 0,
        mergedMemberships: 0,
        signInMethods: 0,
      }),
    ).toEqual(['записей, платежей и членств у второй записи не было'])
  })
})

describe('mergeStatus', () => {
  it('active: can be undone, with the remaining time', () => {
    const s = mergeStatus(summary(), NOW)
    expect(s.kind).toBe('active')
    expect(s.text).toContain('5 дн.')
  })

  it('under a day left reads as less than a day', () => {
    const s = mergeStatus(summary({ undoUntil: iso(NOW.getTime() + 3_600_000) }), NOW)
    expect(s.text).toContain('меньше суток')
  })

  it('undone, expired, and superseded by a later merge', () => {
    expect(
      mergeStatus(summary({ undoneAt: iso(NOW.getTime() - DAY), canUndo: false }), NOW).kind,
    ).toBe('undone')
    const expired = mergeStatus(summary({ undoUntil: iso(NOW.getTime() - 1), canUndo: false }), NOW)
    expect(expired.kind).toBe('expired')
    expect(expired.text).toContain('срок отмены')
    const later = mergeStatus(summary({ canUndo: false }), NOW)
    expect(later.kind).toBe('blocked')
    expect(later.text).toContain('более позднюю')
  })
})
