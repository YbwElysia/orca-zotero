import { t } from '../shared/locale.mjs'

// Normalize extracted text and the live PDF.js text layer the same way. Keep
// offsets only for live DOM text so compatibility characters still highlight.
function textBuilder(offsets = false) {
  let text = ''
  const positions = offsets ? [] : null
  return {
    append(value, node) {
      let at = 0
      for (const char of value) {
        if (!/[\u00ad\u200b\ufeff]/u.test(char)) {
          for (const part of char.normalize('NFKD').toLowerCase()) {
            const space = /\s/u.test(part)
            if (space && (!text || text.endsWith(' '))) continue
            text += space ? ' ' : part
            if (positions)
              for (let n = 0; n < part.length; n++) positions.push({ node, at, end: at + char.length })
          }
        }
        at += char.length
      }
    },
    get text() {
      return text
    },
    positions,
  }
}

export function searchTerm(value) {
  const build = textBuilder()
  build.append(value)
  return build.text.trim()
}

export function pageSearchText(items) {
  const build = textBuilder()
  for (const item of items) {
    if (typeof item.str === 'string') build.append(item.str)
    if (item.hasEOL) build.append(' ')
  }
  return build.text
}

function* hits(text, query) {
  if (!query) return
  for (let from = 0; ; ) {
    const offset = text.indexOf(query, from)
    if (offset < 0) return
    yield offset
    from = offset + query.length
  }
}

// Only counts survive a scan when no external page-text cache is passed.
export async function findPageMatch(pdf, query, start, active, direction, counts, current, pageTexts) {
  const total = pdf.numPages
  if (!query || !total) return null
  const origin = active?.number || Math.max(1, Math.min(total, start || 1))
  for (let step = 0; step <= total && current(); step++) {
    const number = ((((origin - 1 + step * direction) % total) + total) % total) + 1
    if (step === total && !active) break
    if (!counts.has(number)) {
      try {
        let text = pageTexts?.get(number)
        if (text === undefined) {
          const p = await pdf.getPage(number)
          if (!current()) return null
          const { items } = await p.getTextContent()
          if (!current()) return null
          text = pageSearchText(items)
          pageTexts?.set(number, text)
        }
        let count = 0
        for (const _ of hits(text, query)) count++
        counts.set(number, count)
      } catch {
        if (!current()) return null
        counts.set(number, null)
      }
    }
    const count = counts.get(number) || 0
    const index = step === 0 && active ? active.index + direction : direction > 0 ? 0 : count - 1
    if (index >= 0 && index < count) return { number, index, count }
  }
  return null
}

export function localVoice(voices, language) {
  const local = Array.from(voices || []).filter((voice) => voice.localService === true)
  const preferred = language.toLowerCase().split('-')[0]
  return (
    local.find((v) => v.lang?.toLowerCase() === language.toLowerCase()) ||
    local.find((v) => v.lang?.toLowerCase().split('-')[0] === preferred) ||
    local[0]
  )
}

function layerText(doc, layer) {
  const build = textBuilder(true)
  const walker = doc.createTreeWalker(layer, 5) // SHOW_ELEMENT | SHOW_TEXT
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') build.append(' ', null)
    else if (node.nodeType === 3) build.append(node.data, node)
  }
  return build
}

function control(doc, tag, parent) {
  const element = doc.createElement(tag)
  if (tag === 'button') element.type = 'button'
  parent.append(element)
  return element
}

export function readerText({ surface, go, page, tip, findButton, listenButton }) {
  const doc = surface.ownerDocument,
    win = doc.defaultView
  const registry = win.CSS?.highlights
  const synth = win.speechSynthesis
  const Utterance = win.SpeechSynthesisUtterance
  const pendingName = 'zotero-pdf-find',
    activeName = 'zotero-pdf-find-active'
  const bar = doc.createElement('form')
  bar.className = 'pdf-findbar'
  bar.id = 'pdf-findbar'
  bar.setAttribute('role', 'search')
  bar.hidden = true
  const readingArea = surface.closest('#readingArea') || surface
  readingArea.before(bar)
  const input = control(doc, 'input', bar)
  input.type = 'search'
  input.maxLength = 120
  input.autocomplete = 'off'
  input.spellcheck = false
  const previous = control(doc, 'button', bar),
    next = control(doc, 'button', bar)
  const status = control(doc, 'span', bar),
    dismiss = control(doc, 'button', bar)
  previous.textContent = '↑'
  next.textContent = '↓'
  dismiss.textContent = '×'
  status.setAttribute('aria-live', 'polite')
  findButton.setAttribute('aria-controls', bar.id)

  let source,
    query = '',
    active,
    counts = new Map(),
    pageTexts = new Map(),
    reveal,
    timer,
    frame,
    revision = 0,
    busy = false,
    searching = false,
    audio = 0,
    speaking = false,
    utterance
  const observer = new win.MutationObserver(queuePaint)
  function clearPaint() {
    win.cancelAnimationFrame(frame)
    frame = undefined
    registry?.delete(pendingName)
    registry?.delete(activeName)
  }
  function queuePaint() {
    if (!query || bar.hidden || frame !== undefined || !registry || !win.Highlight) return
    frame = win.requestAnimationFrame(paint)
  }
  function paint() {
    frame = undefined
    if (!query || bar.hidden) return
    const all = new win.Highlight(),
      selected = new win.Highlight()
    let budget = 3000
    for (const layer of surface.querySelectorAll('.paper > .layer')) {
      const number = Number(layer.parentElement.dataset.page)
      const { text, positions } = layerText(doc, layer)
      let index = -1
      for (const offset of hits(text, query)) {
        index++
        const current = active?.number === number && active.index === index
        if (!current && budget <= 0) continue
        const start = positions[offset],
          end = positions[offset + query.length - 1]
        if (!start?.node || !end?.node) continue
        const range = doc.createRange()
        range.setStart(start.node, start.at)
        range.setEnd(end.node, end.end)
        if (current) {
          selected.add(range)
          if (reveal === active) {
            const rect = range.getBoundingClientRect(),
              viewport = surface.getBoundingClientRect()
            if (!rect.height) continue
            reveal = null
            if (rect.top < viewport.top || rect.bottom > viewport.bottom)
              surface.scrollTop += rect.top - viewport.top - surface.clientHeight * 0.25
          }
        } else {
          all.add(range)
          budget--
        }
      }
    }
    selected.priority = 1
    registry.set(pendingName, all)
    registry.set(activeName, selected)
  }
  function labels() {
    const find = t('在 PDF 中查找', 'Find in PDF')
    findButton.title = `${find} (Ctrl+F)`
    findButton.setAttribute('aria-label', findButton.title)
    findButton.setAttribute('aria-expanded', String(!bar.hidden))
    findButton.disabled = !source
    input.placeholder = find
    input.setAttribute('aria-label', find)
    for (const [button, label] of [
      [previous, t('上一个匹配', 'Previous match')],
      [next, t('下一个匹配', 'Next match')],
      [dismiss, t('关闭查找', 'Close find')],
    ])
      button.setAttribute('aria-label', (button.title = label))
    previous.disabled = next.disabled = busy || !query
    status.textContent = !query
      ? ''
      : busy
        ? t('正在查找…', 'Searching…')
        : active
          ? t(
              `第 ${active.number} 页 · ${active.index + 1}/${active.count}`,
              `Page ${active.number} · ${active.index + 1}/${active.count}`,
            )
          : searching
            ? t('正在查找…', 'Searching…')
            : [...counts.values()].includes(null)
              ? t(
                  '未找到匹配；部分页面无法搜索。',
                  'No matches found; some pages could not be searched.',
                )
              : t('无匹配', 'No matches')
    const allowed = !!getVoice('en')
    listenButton.disabled = !source || !allowed
    listenButton.title = speaking
      ? t('停止朗读', 'Stop reading')
      : allowed
        ? t('朗读选段或当前页', 'Read the selection or current page aloud')
        : t('没有可用的本地音色', 'No local voice available')
    listenButton.setAttribute('aria-label', listenButton.title)
    listenButton.setAttribute('aria-pressed', String(speaking))
  }
  function resetSearch() {
    win.clearTimeout(timer)
    timer = undefined
    revision++
    busy = searching = false
    query = ''
    active = reveal = null
    counts = new Map()
    clearPaint()
  }
  function closeFind(focus = false) {
    resetSearch()
    input.value = ''
    bar.hidden = true
    labels()
    if (focus) surface.focus({ preventScroll: true })
  }
  function openFind() {
    if (!source) return
    bar.hidden = false
    labels()
    input.focus()
    input.select()
  }
  async function step(direction) {
    if (!source || !query || busy) return
    const id = revision
    busy = true
    labels()
    const alive = () => id === revision
    const result = await findPageMatch(
      source,
      query,
      page(),
      active,
      direction,
      counts,
      alive,
      pageTexts,
    )
    if (!alive()) return
    busy = searching = false
    if (result) {
      active = reveal = result
      go(result.number)
    } else active = reveal = null
    labels()
    queuePaint()
  }
  function change() {
    resetSearch()
    query = searchTerm(input.value)
    if (query) {
      searching = true
      timer = win.setTimeout(() => {
        timer = undefined
        step(1)
      }, 150)
      queuePaint()
    }
    labels()
  }
  function navigate(direction) {
    if (timer !== undefined) {
      win.clearTimeout(timer)
      timer = undefined
    }
    return step(direction)
  }
  input.addEventListener('input', change)
  bar.addEventListener('submit', (event) => {
    event.preventDefault()
    navigate(1)
  })
  bar.addEventListener('keydown', (event) => {
    if (event.target === input && event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      navigate(event.shiftKey ? -1 : 1)
    }
  })
  previous.onclick = () => navigate(-1)
  next.onclick = () => navigate(1)
  dismiss.onclick = () => closeFind(true)
  findButton.onclick = () => (bar.hidden ? openFind() : closeFind(true))
  doc.addEventListener(
    'keydown',
    (event) => {
      if (!source || !surface.getClientRects().length || doc.querySelector('dialog[open]')) return
      const find = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f'
      if (find || (event.key === 'Escape' && !bar.hidden)) {
        event.preventDefault()
        event.stopPropagation()
        if (find) openFind()
        else closeFind(true)
      } else if (!bar.hidden && event.key === 'F3' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        navigate(event.shiftKey ? -1 : 1)
      }
    },
    true,
  )

  function getVoice(language) {
    try {
      return Utterance && localVoice(synth?.getVoices(), language)
    } catch {
      return undefined
    }
  }
  function stop() {
    audio++
    const running = utterance
    utterance = undefined
    speaking = false
    if (running) {
      running.onend = running.onerror = null
      synth.cancel()
    }
    labels()
  }
  function selection() {
    const sel = win.getSelection()
    return sel && !sel.isCollapsed && surface.contains(sel.anchorNode) && surface.contains(sel.focusNode)
      ? sel.toString().trim()
      : ''
  }
  // Keep a highlighted PDF passage selected when the toolbar icon is clicked.
  listenButton.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && !speaking && selection()) event.preventDefault()
  })
  async function listen() {
    if (speaking) return stop()
    if (!source || !getVoice('en')) return
    const id = ++audio
    speaking = true
    labels()
    try {
      let text = selection()
      if (!text) {
        const p = await source.getPage(page())
        if (id !== audio) return
        const { items } = await p.getTextContent()
        if (id !== audio) return
        text = items
          .map((item) => (item.str || '') + (item.hasEOL ? '\n' : ''))
          .join('')
          .trim()
      }
      if (!text) {
        stop()
        tip(t('此页没有可朗读的文字。', 'There is no readable text on this page.'))
        return
      }
      const language = /\p{Script=Han}/u.test(text) ? 'zh-CN' : 'en'
      let offset = 0
      function speakNext() {
        if (id !== audio) return
        utterance = undefined
        if (offset >= text.length) return stop()
        const voice = getVoice(language)
        if (!voice) return stop()
        let end = Math.min(text.length, offset + 180)
        if (end < text.length) {
          const chunk = text.slice(offset, end)
          const boundary = Math.max(
            chunk.lastIndexOf(' '),
            chunk.lastIndexOf('\n'),
            chunk.lastIndexOf('。'),
          )
          if (boundary > 60) end = offset + boundary + 1
          else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
        }
        const line = new Utterance(text.slice(offset, end))
        line.voice = voice
        line.lang = voice.lang
        offset = end
        line.onend = () => {
          line.onend = line.onerror = null
          speakNext()
        }
        line.onerror = () => {
          if (id !== audio) return
          stop()
          tip(t('无法使用本地音色朗读。', 'The local voice could not read the text.'))
        }
        utterance = line
        try {
          synth.speak(line)
        } catch {
          line.onerror?.()
        }
      }
      speakNext()
    } catch {
      if (id !== audio) return
      stop()
      tip(t('无法读取此页文字。', 'Could not read the text on this page.'))
    }
  }
  listenButton.onclick = listen
  const voicesChanged = () => (speaking && !getVoice('en') ? stop() : labels())
  doc.addEventListener('languagechange', labels)
  labels()

  function close() {
    source = undefined
    pageTexts.clear()
    observer.disconnect()
    synth?.removeEventListener('voiceschanged', voicesChanged)
    stop()
    closeFind()
  }
  return {
    mount(pdf) {
      close()
      source = pdf
      observer.observe(surface, { childList: true, characterData: true, subtree: true })
      synth?.addEventListener('voiceschanged', voicesChanged)
      labels()
    },
    close,
  }
}
