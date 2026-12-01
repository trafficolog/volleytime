<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'

import RosterPayLine from './RosterPayLine.vue'

import {
  attendanceWindowOf,
  buildAttendancePayload,
  canMarkIn,
  countsOf,
  initialSeats,
  MARK_ICONS,
  MARK_LABELS,
  MARK_LEGEND,
  MARKS,
  rejectedBookingId,
  setAllSeats,
  setSeat,
  staticMarkOf,
  walkInCandidates,
  windowNote,
  type AttendanceMark,
  type AttendanceRowLike,
  type SeatDraft,
  type WalkInDraft,
} from '~/utils/attendance'
import { displayName } from '~/utils/labels'
import type { PlayerLevelView } from '~/utils/player-level'
import {
  levelChipOf,
  paymentLineOf,
  positionCounts,
  toPayCount,
  type MoneyRowFields,
} from '~/utils/roster-today'

/**
 * «Отметить пришедших» (30.2.1, P-19, M-26): общий экран отметки для Mini App организатора и
 * тренера и для кабинета. Три кнопки по записи («пришёл / опоздал / не пришёл»), места по
 * отдельности у записи на несколько мест, «пришёл без записи» и пакетное сохранение одним PATCH.
 * Денег здесь нет: у тренера строки состава приходят без сумм, экран их не показывает вовсе.
 * Окно отметки и права проверяет сервер; экран лишь объясняет состояние («ещё рано», «открыто»,
 * «закрыто для тренера») и не даёт нажать то, что заведомо будет отклонено.
 */
interface MemberOption {
  user: { id: number; name: string | null; telegramUsername: string | null; image?: string | null }
}
type MarkRow = AttendanceRowLike &
  MoneyRowFields & {
    user: { image?: string | null }
    /** Уровень и амплуа игрока в группе (30.2.3): не деньги, приходят и тренеру. */
    level?: string | null
    position?: string | null
  }

const props = defineProps<{
  orgId: number
  eventId: number
  startsAt: string | Date
  /** Статус события: отменённое и черновик не отмечаются. */
  eventStatus: string
  /** Состав: записи события (подтверждённые, посещение, no-show; ждущие оплаты — отдельной строкой). */
  rows: MarkRow[]
  /** Владелец или организатор: окно +24 ч для них не закрывается. */
  manager: boolean
  tz: string
  /** Mini App: кнопка сохранения прилипает над таб-баром (как в референсе). */
  sticky?: boolean
  /** Справочник уровней В1–В4+ (GET /api/levels): подпись уровня в строке игрока. */
  levels?: readonly PlayerLevelView[]
  /**
   * Показывать деньги (30.2.3, M-26): счётчик «к оплате», статус оплаты в строке и «Принять» /
   * «Подтвердить». Включает экран только для тех, кто видит деньги события; тренер без флага —
   * `false`, и ни одной суммы на экране нет, даже если бы поля пришли в строках.
   */
  money?: boolean
}>()
const emit = defineEmits<{ saved: []; refresh: []; pay: [row: MarkRow] }>()

const uid = useId()
const now = ref(new Date())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => (timer = setInterval(() => (now.value = new Date()), 60_000)))
onBeforeUnmount(() => clearInterval(timer))

const window_ = computed(() => attendanceWindowOf(props.startsAt, now.value, props.manager))
const note = computed(() => windowNote(window_.value, props.tz))
const blockedByEvent = computed(
  () => props.eventStatus === 'cancelled' || props.eventStatus === 'draft',
)
const editable = computed(() => canMarkIn(window_.value) && !blockedByEvent.value)
// окно закрыто для тренера: отметки только для просмотра, без кнопок и сохранения
const readonlyView = computed(() => window_.value.state === 'closed')
// отмечаемость решает сервер (`markable`): у тренера статус оплаты скрыт, по статусу не судим
const markable = computed(() => props.rows.filter((r) => r.markable))
const waiting = computed(() => props.rows.filter((r) => !r.markable))
const toPay = computed(() => (props.money ? toPayCount(props.rows) : null))
const positionChips = computed(() => positionCounts(props.rows))
const levelOf = (r: MarkRow) => levelChipOf(r.level, props.levels ?? [])
const payLineOf = (r: MarkRow) => (props.money ? paymentLineOf(r) : null)
/** Строка оплаты, по которой деньги ещё не приняты: «не оплачено» или заявление игрока. */
const unsettledOf = (r: MarkRow) => {
  const line = payLineOf(r)
  return line && line.kind !== 'paid' ? line : null
}

const drafts = ref<Record<number, SeatDraft>>({})
const expanded = ref<Record<number, boolean>>({})
const walkIns = ref<WalkInDraft[]>([])
const walkInNames = ref<Record<number, string>>({})
// запись, из-за которой сервер отклонил пакет: подсвечиваем строку, черновик не сбрасываем
const rejectedId = ref<number | null>(null)
function resetDrafts() {
  drafts.value = Object.fromEntries(props.rows.map((r) => [r.id, initialSeats(r)]))
  walkIns.value = []
  rejectedId.value = null
}
resetDrafts()
watch(() => props.rows, resetDrafts)

const seatsOf = (r: MarkRow): SeatDraft => drafts.value[r.id] ?? initialSeats(r)
const counts = computed(() => {
  const c = countsOf(markable.value.map(seatsOf))
  const w = walkIns.value.length
  return { ...c, came: c.came + w, total: c.total + w }
})
const payload = computed(() => buildAttendancePayload(markable.value, drafts.value, walkIns.value))
const dirty = computed(
  () =>
    payload.value.ok &&
    ((payload.value.body.marks?.length ?? 0) > 0 || (payload.value.body.walkIns?.length ?? 0) > 0),
)
const incompleteIds = computed(() => (payload.value.ok ? [] : payload.value.incomplete))

function pressAll(r: MarkRow, mark: AttendanceMark) {
  if (!editable.value) return
  drafts.value = { ...drafts.value, [r.id]: setAllSeats(seatsOf(r), mark) }
}
function pressSeat(r: MarkRow, index: number, mark: AttendanceMark) {
  if (!editable.value) return
  drafts.value = { ...drafts.value, [r.id]: setSeat(seatsOf(r), index, mark) }
}
/** Кнопка строки горит, когда все места отмечены этим значением. */
const rowPressed = (r: MarkRow, mark: AttendanceMark) => seatsOf(r).every((s) => s === mark)
const rowMixed = (r: MarkRow) => {
  const s = seatsOf(r)
  return r.seats > 1 && s.some((x) => x !== s[0])
}
const sourceLabel = (r: MarkRow) =>
  r.attendance.source === 'walk_in'
    ? 'без записи'
    : r.attendance.source === 'auto'
      ? 'отмечено автоматически'
      : null
/** Подпись под именем: незавершённая отметка, разные места, источник отметки. */
const subline = (r: MarkRow) =>
  [
    levelOf(r),
    payLineOf(r)?.kind === 'paid' ? 'оплачено' : null,
    incompleteIds.value.includes(r.id) ? null : rowMixed(r) ? 'Места отмечены по-разному' : null,
    sourceLabel(r),
  ]
    .filter(Boolean)
    .join(' · ')

// «Пришёл без записи»
const walkInOpen = ref(false)
const members = ref<MemberOption[] | null>(null)
const membersLoading = ref(false)
const membersError = ref('')
const query = ref('')
async function toggleWalkIn() {
  walkInOpen.value = !walkInOpen.value
  if (!walkInOpen.value || members.value || membersLoading.value) return
  membersLoading.value = true
  membersError.value = ''
  try {
    members.value = (
      await $fetch<{ members: MemberOption[] }>(`/api/organizations/${props.orgId}/members`)
    ).members
  } catch (e) {
    membersError.value = apiErrorMessage(e, 'Не удалось загрузить участников группы')
  } finally {
    membersLoading.value = false
  }
}
const candidates = computed(() => {
  const list = walkInCandidates(
    members.value ?? [],
    props.rows,
    walkIns.value.map((w) => w.userId),
  )
  const q = query.value.trim().toLowerCase()
  return (q ? list.filter((m) => displayName(m.user).toLowerCase().includes(q)) : list).slice(0, 30)
})
function addWalkIn(m: MemberOption) {
  walkInNames.value = { ...walkInNames.value, [m.user.id]: displayName(m.user) }
  walkIns.value = [...walkIns.value, { userId: m.user.id, status: 'attended', seats: 1 }]
  query.value = ''
  walkInOpen.value = false
}
function setWalkInStatus(userId: number, status: 'attended' | 'late') {
  walkIns.value = walkIns.value.map((w) => (w.userId === userId ? { ...w, status } : w))
}
function removeWalkIn(userId: number) {
  walkIns.value = walkIns.value.filter((w) => w.userId !== userId)
}

// Сохранение
const saving = ref(false)
const error = ref('')
const staleRoster = ref(false)
const savedNote = ref('')
const ERRORS: Record<string, string> = {
  'booking.attendance_too_early': 'Отметка откроется с начала события',
  'booking.attendance_window_closed':
    'Окно отметки закрыто: прошло больше 24 часов. Попросите организатора',
  'booking.event_not_bookable':
    'Не удалось сохранить: одну из записей сейчас нельзя отметить. Обновите состав',
  'booking.already_booked': 'Этот игрок уже записан на событие: обновите состав',
  'booking.walk_in_not_member': 'Без записи отмечаются только активные участники группы',
  'booking.not_found': 'Запись не найдена: обновите состав',
}
// состав на экране устарел: помогает перезагрузка списка
const STALE_CODES = ['booking.event_not_bookable', 'booking.already_booked', 'booking.not_found']
function refreshRoster() {
  error.value = ''
  staleRoster.value = false
  emit('refresh')
}
async function save() {
  if (saving.value || !editable.value || !payload.value.ok || !dirty.value) return
  const body = payload.value.body
  saving.value = true
  error.value = ''
  staleRoster.value = false
  savedNote.value = ''
  rejectedId.value = null
  try {
    const res = await $fetch<{ saved: number }>(
      `/api/organizations/${props.orgId}/events/${props.eventId}/attendance`,
      { method: 'PATCH', body },
    )
    savedNote.value = `Посещаемость сохранена · отметок: ${res.saved}`
    emit('saved')
  } catch (e) {
    rejectedId.value = rejectedBookingId(e) ?? null
    staleRoster.value = STALE_CODES.includes(apiErrorCode(e) ?? '')
    error.value =
      ERRORS[apiErrorCode(e) ?? ''] ?? apiErrorMessage(e, 'Не удалось сохранить отметки')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="attendance space-y-3" :aria-labelledby="`${uid}-title`">
    <h2 :id="`${uid}-title`" class="sr-only">Отметка посещаемости</h2>

    <p
      class="attendance__note vt-card flex items-start gap-2.5 p-3 text-sm"
      :data-window="window_.state"
      role="status"
    >
      <VtIcon :name="editable ? 'clock' : 'lock'" :size="16" class="mt-0.5 shrink-0" />
      <span v-if="eventStatus === 'cancelled'">Событие отменено: посещаемость не отмечается</span>
      <span v-else-if="eventStatus === 'draft'">
        Событие — черновик: посещаемость не отмечается
      </span>
      <span v-else>{{ note }}</span>
    </p>

    <div
      class="attendance__counts grid gap-1.5 text-center"
      :class="toPay === null ? 'grid-cols-3' : 'grid-cols-4'"
    >
      <div class="vt-card px-1.5 py-2.5">
        <div class="vt-mono text-lg font-bold">{{ counts.came }}</div>
        <div class="vt-cap !text-[10px]">пришли</div>
      </div>
      <div class="vt-card px-1.5 py-2.5">
        <div class="vt-mono text-lg font-bold">{{ counts.absent }}</div>
        <div class="vt-cap !text-[10px]">не пришли</div>
      </div>
      <div class="vt-card px-1.5 py-2.5">
        <div class="vt-mono text-lg font-bold">{{ counts.unmarked }}</div>
        <div class="vt-cap !text-[10px]">не отмечены</div>
      </div>
      <div v-if="toPay !== null" class="vt-card px-1.5 py-2.5" data-testid="to-pay-counter">
        <div class="vt-mono text-lg font-bold" :class="toPay > 0 ? 'text-vt-amber-ink' : ''">
          {{ toPay }}
        </div>
        <div class="vt-cap !text-[10px]">к оплате</div>
      </div>
    </div>

    <ul
      v-if="positionChips.length > 0"
      class="attendance__positions flex flex-wrap gap-1.5"
      aria-label="Амплуа игроков в составе"
    >
      <li v-for="(p, i) in positionChips" :key="p.code">
        <VtChip :tone="i === 0 ? 'amber' : 'default'" data-testid="position-chip"
          >{{ p.label }} {{ p.count }}</VtChip
        >
      </li>
    </ul>

    <ul
      v-if="markable.length > 0 && !readonlyView"
      class="attendance__legend flex justify-end gap-3 text-xs text-vt-mute-2"
      aria-label="Значки отметок"
    >
      <li v-for="m in MARKS" :key="m" class="flex items-center gap-1">
        <VtIcon :name="MARK_ICONS[m]" :size="12" /> {{ MARK_LEGEND[m] }}
      </li>
    </ul>

    <p v-if="markable.length === 0 && walkIns.length === 0" class="text-sm text-vt-mute-2">
      Подтверждённых записей нет. Игрока без записи можно добавить ниже.
    </p>
    <ul v-else class="attendance__rows vt-card divide-y divide-[var(--vt-stroke)] overflow-hidden">
      <li
        v-for="r in markable"
        :key="r.id"
        class="attendance__row px-3.5 py-2.5"
        :class="{ 'attendance__row--rejected': rejectedId === r.id }"
      >
        <div class="flex items-center gap-2.5">
          <VtAvatar size="sm" :name="displayName(r.user)" :src="r.user.image" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 text-[13px] font-semibold">
              <span class="truncate">{{ displayName(r.user) }}</span>
              <VtChip
                v-if="r.seats > 1"
                tone="flame"
                :aria-label="`ещё ${r.seats - 1} к месту игрока`"
                >+{{ r.seats - 1 }}</VtChip
              >
            </div>
            <div v-if="rejectedId === r.id" class="text-xs text-vt-rose-ink">
              Эту запись сейчас нельзя отметить
            </div>
            <div
              v-else-if="incompleteIds.includes(r.id)"
              class="text-xs text-vt-rose-ink"
              role="alert"
            >
              Отметьте все места
            </div>
            <div v-else-if="subline(r)" class="text-xs text-vt-mute-2">{{ subline(r) }}</div>
          </div>
          <div
            v-if="readonlyView"
            class="attendance__static flex min-h-[44px] items-center gap-1.5 text-xs font-medium"
            :class="staticMarkOf(seatsOf(r)).mark ? `is-${staticMarkOf(seatsOf(r)).mark}` : ''"
          >
            <VtIcon
              v-if="staticMarkOf(seatsOf(r)).mark"
              :name="MARK_ICONS[staticMarkOf(seatsOf(r)).mark!]"
              :size="14"
            />
            {{ staticMarkOf(seatsOf(r)).text }}
          </div>
          <div
            v-else
            class="flex gap-1"
            role="group"
            :aria-label="`Посещаемость: ${displayName(r.user)}`"
          >
            <button
              v-for="m in MARKS"
              :key="m"
              type="button"
              class="attendance__btn"
              :class="[`attendance__btn--${m}`, { 'is-on': rowPressed(r, m) }]"
              :aria-pressed="rowPressed(r, m)"
              :aria-label="`${MARK_LABELS[m]}: ${displayName(r.user)}`"
              :title="MARK_LABELS[m]"
              :disabled="!editable || saving"
              @click="pressAll(r, m)"
            >
              <VtIcon :name="MARK_ICONS[m]" :size="16" />
            </button>
          </div>
        </div>
        <RosterPayLine
          v-if="unsettledOf(r)"
          class="mt-1.5"
          :line="unsettledOf(r)!"
          :user="r.user"
          @pay="emit('pay', r)"
        />
        <div v-if="r.seats > 1 && !readonlyView" class="mt-1.5 pl-[42px]">
          <button
            type="button"
            class="min-h-[44px] text-xs font-medium text-vt-mute-2 underline"
            :aria-expanded="!!expanded[r.id]"
            @click="expanded = { ...expanded, [r.id]: !expanded[r.id] }"
          >
            {{ expanded[r.id] ? 'Скрыть места' : 'Отметить по местам' }}
          </button>
          <ul v-if="expanded[r.id]" class="mt-1.5 space-y-1.5">
            <li
              v-for="(seat, i) in seatsOf(r)"
              :key="i"
              class="flex items-center justify-between gap-2"
            >
              <span class="text-xs text-vt-mute-2">Место {{ i + 1 }}</span>
              <div
                class="flex gap-1"
                role="group"
                :aria-label="`Место ${i + 1}: ${displayName(r.user)}`"
              >
                <button
                  v-for="m in MARKS"
                  :key="m"
                  type="button"
                  class="attendance__btn attendance__btn--seat"
                  :class="[`attendance__btn--${m}`, { 'is-on': seat === m }]"
                  :aria-pressed="seat === m"
                  :aria-label="`Место ${i + 1}, ${MARK_LABELS[m]}: ${displayName(r.user)}`"
                  :title="MARK_LABELS[m]"
                  :disabled="!editable || saving"
                  @click="pressSeat(r, i, m)"
                >
                  <VtIcon :name="MARK_ICONS[m]" :size="14" />
                </button>
              </div>
            </li>
          </ul>
        </div>
      </li>
      <li
        v-for="w in walkIns"
        :key="`walk-${w.userId}`"
        class="attendance__row attendance__row--walkin flex items-center gap-2.5 px-3.5 py-2.5"
      >
        <VtAvatar size="sm" :name="walkInNames[w.userId] ?? 'Игрок'" />
        <div class="min-w-0 flex-1">
          <div class="truncate text-[13px] font-semibold">{{ walkInNames[w.userId] }}</div>
          <div class="text-xs text-vt-mute-2">без записи · запись появится после сохранения</div>
        </div>
        <div class="flex gap-1" role="group" :aria-label="`Посещаемость: ${walkInNames[w.userId]}`">
          <button
            v-for="m in ['attended', 'late'] as const"
            :key="m"
            type="button"
            class="attendance__btn"
            :class="[`attendance__btn--${m}`, { 'is-on': w.status === m }]"
            :aria-pressed="w.status === m"
            :aria-label="`${MARK_LABELS[m]}: ${walkInNames[w.userId]}`"
            :title="MARK_LABELS[m]"
            :disabled="saving"
            @click="setWalkInStatus(w.userId, m)"
          >
            <VtIcon :name="MARK_ICONS[m]" :size="16" />
          </button>
          <button
            type="button"
            class="attendance__btn"
            :aria-label="`Убрать: ${walkInNames[w.userId]}`"
            title="Убрать"
            :disabled="saving"
            @click="removeWalkIn(w.userId)"
          >
            <VtIcon name="trash" :size="16" />
          </button>
        </div>
      </li>
    </ul>

    <ul
      v-if="money && waiting.length > 0"
      class="attendance__waiting vt-card divide-y divide-[var(--vt-stroke)] overflow-hidden"
      aria-label="Записи, которые пока нельзя отметить"
    >
      <li v-for="r in waiting" :key="r.id" class="attendance__waiting-row px-3.5 py-2.5">
        <div class="flex items-center gap-2.5">
          <VtAvatar size="sm" :name="displayName(r.user)" :src="r.user.image" />
          <div class="min-w-0 flex-1">
            <div class="truncate text-[13px] font-semibold">{{ displayName(r.user) }}</div>
            <div class="text-xs text-vt-mute-2">
              {{ [levelOf(r), 'пока нельзя отметить'].filter(Boolean).join(' · ') }}
            </div>
          </div>
        </div>
        <RosterPayLine
          v-if="unsettledOf(r)"
          class="mt-1.5"
          :line="unsettledOf(r)!"
          :user="r.user"
          @pay="emit('pay', r)"
        />
      </li>
    </ul>
    <p v-else-if="waiting.length > 0" class="attendance__unmarkable text-sm text-vt-mute-2">
      Пока нельзя отметить: {{ waiting.map((r) => displayName(r.user)).join(', ') }} — запись ещё не
      подтверждена
    </p>

    <div v-if="editable">
      <button
        type="button"
        class="vt-btn vt-btn--ghost vt-btn--full !justify-start"
        :aria-expanded="walkInOpen"
        :disabled="saving"
        @click="toggleWalkIn"
      >
        <VtIcon name="plus" :size="16" /> Пришёл без записи
      </button>
      <div v-if="walkInOpen" class="attendance__walkin vt-card mt-2 space-y-2 p-3">
        <p class="text-xs text-vt-mute-2">
          Если игрок в листе ожидания, его запись станет посещением.
        </p>
        <label class="sr-only" :for="`${uid}-q`">Найти участника группы</label>
        <input
          :id="`${uid}-q`"
          v-model="query"
          class="vt-field"
          type="search"
          placeholder="Имя участника"
          autocomplete="off"
        />
        <p v-if="membersLoading" class="text-sm text-vt-mute-2">Загружаем участников…</p>
        <p v-else-if="membersError" class="text-sm text-vt-rose-ink" role="alert">
          {{ membersError }}
        </p>
        <p v-else-if="candidates.length === 0" class="text-sm text-vt-mute-2">
          Некого добавить: все подходящие участники уже записаны или добавлены.
        </p>
        <ul v-else class="max-h-56 space-y-0.5 overflow-y-auto">
          <li v-for="m in candidates" :key="m.user.id">
            <button
              type="button"
              class="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-2 text-left text-sm hover:bg-[var(--vt-bone-2)]"
              @click="addWalkIn(m)"
            >
              <VtAvatar size="sm" :name="displayName(m.user)" :src="m.user.image" />
              <span class="truncate">{{ displayName(m.user) }}</span>
            </button>
          </li>
        </ul>
      </div>
    </div>

    <p v-if="error" class="text-sm text-vt-rose-ink" role="alert">{{ error }}</p>
    <button
      v-if="error && staleRoster"
      type="button"
      class="vt-btn vt-btn--ghost vt-btn--full"
      @click="refreshRoster"
    >
      Обновить состав
    </button>
    <p v-if="!error && savedNote" class="text-sm text-vt-grass-ink" role="status">
      {{ savedNote }}
    </p>

    <div v-if="!readonlyView" :class="sticky ? 'attendance__save' : ''">
      <button
        type="button"
        class="vt-btn vt-btn--primary vt-btn--lg vt-btn--full !justify-between"
        :disabled="!editable || saving || !dirty || incompleteIds.length > 0"
        @click="save"
      >
        <span>{{ saving ? 'Сохраняем…' : 'Сохранить отметки' }}</span>
        <span class="vt-mono opacity-85">{{ counts.came }} / {{ counts.total }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.attendance__save {
  position: sticky;
  /* низ панели = верх плавающего дока (его отступ снизу 14px + safe-area): подложка до дока */
  bottom: calc(var(--player-dock-height, 58px) + 14px + var(--vt-safe-bottom, 0px));
  z-index: 5;
  padding: 12px 0 10px;
  background: var(--vt-paper);
  border-top: 1px solid var(--vt-stroke);
}
.attendance__static {
  color: var(--vt-mute-2);
}
.attendance__static.is-attended {
  color: var(--vt-grass-ink);
}
.attendance__static.is-late {
  color: var(--vt-amber-ink);
}
.attendance__static.is-no_show {
  color: var(--vt-rose-ink);
}
.attendance__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  border-radius: 12px;
  background: var(--vt-ctl);
  color: var(--vt-mute-2);
  cursor: pointer;
}
.attendance__btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.attendance__row--rejected {
  background: var(--vt-rose-soft);
}
.attendance__btn.is-on.attendance__btn--attended {
  background: var(--vt-grass-soft);
  color: var(--vt-grass-ink);
}
.attendance__btn.is-on.attendance__btn--late {
  background: var(--vt-amber-soft);
  color: var(--vt-amber-ink);
}
.attendance__btn.is-on.attendance__btn--no_show {
  background: var(--vt-rose-soft);
  color: var(--vt-rose-ink);
}
.attendance__btn:focus-visible {
  outline: 2px solid var(--vt-ink);
  outline-offset: 2px;
}
</style>
