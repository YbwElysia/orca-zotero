// Only show results attached to an explicit request from this view. A late reply
// may update its own request, never a subsequent selection or another paper.
import { t } from './locale.mjs'

const $ = (s) => document.querySelector(s)
const name = (action) =>
  action === 'translate'
    ? t('翻译', 'Translate')
    : action === 'explainImage'
      ? t('截图解释', 'Explain area')
      : t('解释', 'Explain')

export function readingResults(call, report) {
  const active = new Set()
  const translateCache = new Map()
  let inline
  document.addEventListener('languagechange', () => {
    const status = $('#inlineStatus')
    // Repaint just the label so edited answer text is not overwritten.
    if (inline && status?.textContent === inline.displayed) status.textContent = inline.displayed = inline.item.status
  })
  function notify(item) {
    if (!item.render) return false
    const status = $('#inlineStatus')
    // The reader ignores stale results; track only updates it accepted.
    const changes = new MutationObserver(() => {})
    if (status) changes.observe(status, { childList: true, characterData: true, subtree: true })
    const accepted = item.render(item)
    const taken = accepted === true || changes.takeRecords().length > 0
    changes.disconnect()
    if (taken) inline = { item, displayed: item.status }
    return taken
  }
  return async function request(action, clip, render, automatic = false) {
    let status = () =>
      action === 'translate'
        ? t('正在翻译…', 'Translating…')
        : action === 'explainImage'
          ? t('正在发送截图至 Orca 对话…', 'Sending screenshot to Orca chat…')
          : t('正在发送至 Orca 对话…', 'Sending to Orca chat…')
    const item = {
      action,
      clip,
      render,
      done: false,
      failed: false,
      get status() {
        return status()
      },
    }
    active.add(item)
    notify(item)
    try {
      const prefs = await call('readingPreferences')
      const { getContext, image, previewUrl, ...cleanClip } = clip
      const cacheKey =
        action === 'translate'
          ? JSON.stringify([
              prefs.host,
              prefs.chat,
              prefs.translate?.agent || '',
              prefs.translate?.model || '',
              prefs.translate?.instruction || '',
              cleanClip.text,
            ])
          : ''
      if (cacheKey && translateCache.has(cacheKey)) {
        const hit = translateCache.get(cacheKey)
        item.answer = hit.answer
        item.done = true
        status = () => `${name(action)} · ${hit.target}`
        notify(item)
        item.render = null
        active.delete(item)
        return
      }
      // Only attach surrounding paper context for explanations, never for fast passage translation.
      const paperContext =
        action !== 'translate' && prefs.paperChat && typeof getContext === 'function'
          ? await getContext().catch(() => null)
          : null
      const sent =
        action === 'explainImage'
          ? await call('readingSendImage', {
              clip: cleanClip,
              image,
              prefs,
              confirm: true,
              ...(paperContext ? { paperContext } : {}),
            })
          : await call('readingSend', {
              action,
              clips: [cleanClip],
              prefs,
              confirm: true,
              automatic,
              ...(paperContext ? { paperContext } : {}),
            })
      if (sent.ticket) {
        status = () => t(`已发送至 ${sent.target} · 等待回复`, `Waiting for a reply from ${sent.target}`)
        notify(item)
        // Direct API replies come from memory, so poll quickly. Orca CLI reads cost ~0.7 s each.
        const delays = sent.direct ? [80, 120, 150] : [600, 300, 250]
        let attempt = 0
        const until = Date.now() + 270000
        while (Date.now() < until && active.has(item)) {
          const waitMs = delays[Math.min(attempt++, delays.length - 1)]
          await new Promise((resolve) => setTimeout(resolve, waitMs))
          const reply = await call('readingReply', { ticket: sent.ticket })
          if (reply.answer) {
            sent.answer = reply.answer
            break
          }
          if (reply.partial && reply.partial !== item.answer) {
            item.answer = reply.partial
            status = () => t(`正在接收 ${sent.target} 回复…`, `Streaming from ${sent.target}…`)
            notify(item)
          }
        }
      }
      item.answer = sent.answer
      item.done = true
      if (cacheKey && item.answer) {
        translateCache.set(cacheKey, { answer: item.answer, target: sent.target })
        if (translateCache.size > 60) translateCache.delete(translateCache.keys().next().value)
      }
      status = () =>
        item.answer
          ? `${name(action)} · ${sent.target}`
          : t(`请在 ${sent.target} 查看回复。`, `Check ${sent.target} for the reply.`)
    } catch (e) {
      item.done = true
      item.failed = true
      status = () => e.message
    }
    // Always give the requester a final update; surface a failure even if the selection was closed meanwhile.
    if (!notify(item) && item.failed) report(item.status)
    item.render = null
    active.delete(item)
  }
}
