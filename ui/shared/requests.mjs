// Orca's 120 panel calls / 10 s are shared by all views of this plugin. A frame
// only knows its own activity, so reserve headroom and respect host backpressure.
import { t } from './locale.mjs'
const windowMs = 10100
const limited = () =>
  Error(
    t('读取请求持续受限，请稍后重新打开。', 'Requests are still rate limited. Please try again later.'),
  )
const safeReads = new Set(['connect', 'list', 'collections', 'detail', 'annotations', 'pdf', 'chunk'])
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}
function throttled(e) {
  return (
    e?.code === 'rate_limited' ||
    /too many (?:panel )?(?:requests|calls|messages)|请求过多|请求过于频繁/i.test(e?.message || '')
  )
}
export function panelClient(request, { now = () => performance.now(), sleep = delay } = {}) {
  const times = []
  let cooldown = 0
  return async function send(payload, { signal, onWait } = {}) {
    const read = safeReads.has(payload.op)
    const uploading = payload.op === 'stagePDF'
    const limit = payload.op === 'chunk' || uploading ? 96 : 112
    const start = now()
    let retries = 0
    for (;;) {
      signal?.throwIfAborted()
      const time = now()
      while (times.length && times[0] <= time - windowMs) times.shift()
      if (read || uploading) {
        const allowAt = Math.max(
          cooldown,
          times.length >= limit ? times[times.length - limit] + windowMs : 0,
        )
        if (allowAt > time) {
          if (allowAt - start > 45000) throw limited()
          const ms = Math.ceil(allowAt - time)
          onWait?.(ms)
          await sleep(ms, signal)
          continue
        }
      }
      times.push(time)
      try {
        const result = await request(payload, signal)
        if (result.error) throw Error(result.error)
        return result
      } catch (e) {
        // No automatic replay of writes, sends, or ambiguous transport failures.
        if (!read || !throttled(e)) throw e
        if (++retries > 5) throw limited()
        const wait = Number.isFinite(e.retryAfterMs) ? Math.max(200, e.retryAfterMs + 100) : windowMs
        cooldown = Math.max(cooldown, now() + wait)
      }
    }
  }
}
