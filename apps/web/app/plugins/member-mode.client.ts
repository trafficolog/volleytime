import { isPlayModeRequest } from '../utils/member-mode'

/**
 * Режим «Играю» (30.1.3, M-25): запросы группы, в которой выбран «Играю», уходят с заголовком
 * `X-VT-Mode: play` — сервер сужает права до игрока (30.1.1). Mini App — SPA, плагин только
 * клиентский. `useFetch` берёт `$fetch` из сборки, а не из `globalThis`, поэтому заголовок
 * ставится на уровне `fetch` — так его получают и `useFetch`, и `$fetch`.
 */
export default defineNuxtPlugin(() => {
  const modes = useMemberModeState()
  const original = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    if (url.origin !== window.location.origin || !isPlayModeRequest(url.pathname, modes.value)) {
      return original(input, init)
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}))
    headers.set('x-vt-mode', 'play')
    return original(input, { ...init, headers })
  }
})
