<script setup lang="ts">
import { plural } from '~/utils/group-schedule'
import {
  capitalDay,
  coachMoneyHint,
  coachToday,
  eventPlace,
  isToday,
  shortName,
} from '~/utils/member-mode'

definePageMeta({ layout: 'miniapp-org', middleware: ['auth'] })

/**
 * «Сегодня» тренера (30.1.3, M-25): ближайшая тренировка с «Отметить пришедших», плитки
 * «Разминка» и «Составы», подсказка о праве на оплату и «На неделе». Сумм на экране нет.
 */
const route = useRoute()
const orgId = computed(() => Number(route.params.orgId))
const { tz } = useOrgTimezone(orgId)
const { membership, isCoach, events, error, status, refresh } = await useCoachEvents(orgId)
const { data: ownerData } = await useFetch<{ members: { user: { name: string | null } }[] }>(
  () => `/api/organizations/${orgId.value}/members?role=owner`,
  { key: () => `coach-owner-${orgId.value}` },
)
const now = ref(new Date())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => (now.value = new Date()), 60_000)
})
onUnmounted(() => clearInterval(timer))

const day = computed(() => coachToday(events.value, now.value, tz.value))
const sub = computed(() => {
  const n = day.value.todayCount
  const lead = n
    ? `вы ведёте ${n} ${plural(n, 'тренировку', 'тренировки', 'тренировок')}`
    : 'сегодня тренировок нет'
  return `${capitalDay(now.value, tz.value)} · ${lead}`
})
const hint = computed(() =>
  coachMoneyHint(
    membership.value?.canAcceptPayment === true,
    shortName(ownerData.value?.members?.[0]?.user?.name),
  ),
)
const rosterTo = (id: number) => `/m/orgs/${orgId.value}/events/${id}/roster`
</script>

<template>
  <div>
    <header class="px-4 pt-3">
      <h1 class="text-[20px] font-bold">Сегодня</h1>
      <p class="mt-0.5 text-[13px] text-vt-mute-2">{{ sub }}</p>
    </header>
    <main class="grid gap-3 px-4 py-4">
      <SkeletonList v-if="status === 'pending'" :count="3" />
      <ErrorState
        v-else-if="error"
        :message="apiErrorMessage(error, 'Не удалось загрузить тренировки')"
        @retry="refresh"
      />
      <ErrorState v-else-if="!isCoach" message="Этот экран — для тренера группы" />
      <template v-else>
        <section
          v-if="day.next"
          class="vt-card vt-card--hero grid gap-3 p-5"
          aria-labelledby="coach-next-title"
        >
          <p class="vt-cap !text-[var(--vt-on-hero-2)]">{{ day.startLabel }}</p>
          <h2 id="coach-next-title" class="text-[26px] font-bold leading-tight">
            {{ day.next.title }} ·
            {{
              new Intl.DateTimeFormat('ru-RU', {
                timeZone: tz,
                hour: '2-digit',
                minute: '2-digit',
              }).format(new Date(day.next.startsAt))
            }}
          </h2>
          <p v-if="eventPlace(day.next)" class="text-[13px] text-[var(--vt-on-hero-2)]">
            {{ eventPlace(day.next) }}
          </p>
          <div class="flex items-center gap-3">
            <VtMeter
              class="flex-1"
              :value="day.next.taken"
              :max="day.next.capacity"
              tone="amber"
              :label="`Занято ${day.next.taken} из ${day.next.capacity}`"
            />
            <span class="vt-mono text-[14px] font-semibold"
              >{{ day.next.taken }} / {{ day.next.capacity }}</span
            >
          </div>
          <NuxtLink
            :to="rosterTo(day.next.id)"
            class="vt-btn vt-btn--lg vt-btn--full"
            style="background: var(--vt-on-hero); color: var(--vt-blue-ink)"
          >
            Отметить пришедших
          </NuxtLink>
        </section>
        <EmptyState
          v-else
          title="Тренировок нет"
          description="Здесь появится ближайшая тренировка, где вы тренер."
        />
        <div v-if="day.next" class="grid grid-cols-2 gap-3">
          <div class="vt-card p-4">
            <VtIcon name="ball" :size="20" />
            <div class="mt-2 text-[15px] font-bold">Разминка</div>
            <div class="text-[12.5px] text-vt-mute-2">
              таймер у {{ day.next.taken }}
              {{ plural(day.next.taken, 'игрока', 'игроков', 'игроков') }}
            </div>
          </div>
          <div class="vt-card p-4">
            <VtIcon name="users" :size="20" />
            <div class="mt-2 text-[15px] font-bold">Составы</div>
            <div class="text-[12.5px] text-vt-mute-2">по уровням В1–В4+</div>
          </div>
        </div>
        <p
          class="vt-card flex gap-3 p-4 text-[13px]"
          :class="membership?.canAcceptPayment ? '!bg-[var(--vt-grass-soft)]' : ''"
          data-testid="coach-money-hint"
        >
          <VtIcon :name="membership?.canAcceptPayment ? 'wallet' : 'lock'" :size="18" />
          <span>{{ hint }}</span>
        </p>
        <section v-if="day.week.length" aria-labelledby="coach-week-title">
          <h2 id="coach-week-title" class="font-display mt-2 text-xl font-bold uppercase">
            На неделе
          </h2>
          <CoachEventRow
            v-for="e in day.week"
            :key="e.id"
            :event="e"
            :tz="tz"
            :today="isToday(e, now, tz)"
          />
        </section>
      </template>
    </main>
  </div>
</template>
