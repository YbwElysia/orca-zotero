// Reader left sidebar navigation: Annotations (existing), PDF Outline, and lazy Thumbnails.
import { t } from '../shared/locale.mjs'

export function safeExternalURL(raw) {
  const value = String(raw || '').trim()
  if (!/^https?:\/\//i.test(value)) return ''
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url.href
  } catch {}
  return ''
}

export async function resolveDestination(pdf, dest) {
  if (!pdf || !dest) return null
  try {
    let named = dest
    if (named instanceof Uint8Array) named = new TextDecoder().decode(named)
    const array = typeof named === 'string' ? await pdf.getDestination(named) : named
    if (!Array.isArray(array) || !array.length) return null
    const ref = array[0]
    let index
    if (Number.isInteger(ref)) index = ref
    else if (ref && typeof ref === 'object') index = await pdf.getPageIndex(ref)
    else return null
    if (!Number.isInteger(index) || index < 0 || index >= pdf.numPages) return null
    const kind = typeof array[1] === 'string' ? array[1] : array[1]?.name
    let topPdfY = null,
      leftPdfX = null
    if (kind === 'XYZ') {
      if (Number.isFinite(array[2])) leftPdfX = array[2]
      if (Number.isFinite(array[3])) topPdfY = array[3]
    } else if ((kind === 'FitH' || kind === 'FitBH') && Number.isFinite(array[2])) {
      topPdfY = array[2]
    } else if (kind === 'FitR') {
      if (Number.isFinite(array[2])) leftPdfX = array[2]
      if (Number.isFinite(array[5])) topPdfY = array[5]
    }
    return { pageNumber: index + 1, topPdfY, ...(leftPdfX !== null ? { leftPdfX } : {}) }
  } catch {
    return null
  }
}

export function filterOutline(items, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return items || []
  const out = []
  for (const item of items || []) {
    const title = String(item?.title || '')
    const kids = filterOutline(item?.items, needle)
    if (title.toLowerCase().includes(needle) || kids.length) {
      out.push({ ...item, items: kids })
    }
  }
  return out
}

export function readerNav({ rail, go, openURL, pageLabel }) {
  const doc = rail.ownerDocument
  const win = doc.defaultView
  const header = rail.querySelector(':scope > .row')
  const heading = header.querySelector('strong')

  const tabs = doc.createElement('div')
  tabs.className = 'rail-tabs'
  tabs.setAttribute('role', 'tablist')

  const marksPanel = doc.createElement('div')
  marksPanel.className = 'rail-panel'
  marksPanel.dataset.panel = 'marks'
  const outlinePanel = doc.createElement('div')
  outlinePanel.className = 'rail-panel'
  outlinePanel.dataset.panel = 'outline'
  outlinePanel.hidden = true
  const thumbsPanel = doc.createElement('div')
  thumbsPanel.className = 'rail-panel'
  thumbsPanel.dataset.panel = 'thumbs'
  thumbsPanel.hidden = true

  // Move existing annotation filter and list into the Marks panel without changing IDs.
  while (header.nextSibling) marksPanel.append(header.nextSibling)

  const outlineSearch = doc.createElement('input')
  outlineSearch.type = 'search'
  outlineSearch.className = 'rail-search'
  const outlineTree = doc.createElement('div')
  outlineTree.className = 'rail-outline'
  outlinePanel.append(outlineSearch, outlineTree)

  const thumbGrid = doc.createElement('div')
  thumbGrid.className = 'rail-thumbs'
  thumbsPanel.append(thumbGrid)

  const tabSpecs = [
    ['marks', '标注', 'Marks', marksPanel],
    ['outline', '目录', 'Outline', outlinePanel],
    ['thumbs', '缩略图', 'Pages', thumbsPanel],
  ]
  const tabButtons = new Map()
  let activeTab = 'marks'

  function switchTab(id) {
    activeTab = id
    for (const [key, zh, en, panel] of tabSpecs) {
      const active = key === id
      panel.hidden = !active
      const btn = tabButtons.get(key)
      btn.setAttribute('aria-selected', String(active))
      btn.classList.toggle('active', active)
      if (active) heading.textContent = t(zh === '标注' ? '全部标注' : zh, en === 'Marks' ? 'All Annotations' : en)
    }
    if (id === 'thumbs') {
      observeThumbs()
      scrollCurrentThumb()
    }
  }

  for (const [key, zh, en] of tabSpecs) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.setAttribute('role', 'tab')
    btn.dataset.railTab = key
    btn.textContent = t(zh, en)
    btn.onclick = () => switchTab(key)
    tabButtons.set(key, btn)
    tabs.append(btn)
  }
  rail.append(tabs, marksPanel, outlinePanel, thumbsPanel)

  let pdf = null
  let generation = 0
  let currentPage = 1
  let extraRotation = 0
  let rawOutline = []
  let thumbSlots = []
  let observer = null
  const renderedThumbs = new Map() // pageNumber -> canvas
  const visibleQueue = new Set()
  let thumbBusy = false
  const MAX_THUMBS = 24

  function localize() {
    tabs.setAttribute('aria-label', t('阅读导航', 'Reader navigation'))
    outlineSearch.placeholder = t('筛选目录', 'Filter outline')
    outlineSearch.setAttribute('aria-label', outlineSearch.placeholder)
    for (const [key, zh, en] of tabSpecs) {
      tabButtons.get(key).textContent = t(zh, en)
    }
    switchTab(activeTab)
    if (pdf) renderOutline()
  }

  function renderOutline() {
    outlineTree.replaceChildren()
    if (!rawOutline.length) {
      const empty = doc.createElement('small')
      empty.className = 'rail-empty'
      empty.textContent = t('此 PDF 没有内置目录。', 'This PDF has no outline.')
      outlineTree.append(empty)
      outlineSearch.hidden = true
      return
    }
    outlineSearch.hidden = false
    const query = outlineSearch.value.trim()
    const filtered = filterOutline(rawOutline, query)
    if (!filtered.length) {
      const empty = doc.createElement('small')
      empty.className = 'rail-empty'
      empty.textContent = t('无匹配目录项', 'No matching outline items')
      outlineTree.append(empty)
      return
    }
    function build(parent, entries, depth) {
      for (const entry of entries) {
        const title = String(entry.title || '').trim() || t('未命名章节', 'Untitled section')
        const hasKids = Array.isArray(entry.items) && entry.items.length > 0
        const activate = async () => {
          const id = generation
          if (entry.dest) {
            const target = await resolveDestination(pdf, entry.dest)
            if (id === generation && target) go(target.pageNumber, target)
          } else if (entry.url) {
            const safe = safeExternalURL(entry.url)
            if (safe) openURL?.(safe)
          }
        }
        if (hasKids) {
          const group = doc.createElement('details')
          group.className = 'outline-group'
          group.open = Boolean(query) || depth < 1
          const summary = doc.createElement('summary')
          const btn = doc.createElement('button')
          btn.type = 'button'
          btn.className = 'outline-item'
          btn.textContent = title
          btn.title = title
          btn.onclick = (e) => {
            e.preventDefault()
            activate()
          }
          summary.append(btn)
          const branch = doc.createElement('div')
          branch.className = 'outline-branch'
          build(branch, entry.items, depth + 1)
          group.append(summary, branch)
          parent.append(group)
        } else {
          const btn = doc.createElement('button')
          btn.type = 'button'
          btn.className = 'outline-item leaf'
          btn.textContent = title
          btn.title = title
          btn.onclick = activate
          parent.append(btn)
        }
      }
    }
    build(outlineTree, filtered, 0)
  }

  outlineSearch.oninput = renderOutline

  function clearThumbCanvases() {
    visibleQueue.clear()
    for (const [number, canvas] of renderedThumbs) {
      canvas.width = canvas.height = 0
      canvas.remove()
      const slot = thumbSlots[number - 1]
      if (slot) slot.renderedRotation = null
    }
    renderedThumbs.clear()
  }

  function evictOldThumb() {
    while (renderedThumbs.size >= MAX_THUMBS) {
      const oldest = renderedThumbs.keys().next().value
      if (oldest === undefined) break
      const canvas = renderedThumbs.get(oldest)
      renderedThumbs.delete(oldest)
      canvas.width = canvas.height = 0
      canvas.remove()
      const slot = thumbSlots[oldest - 1]
      if (slot) slot.renderedRotation = null
    }
  }

  async function pumpThumbs() {
    if (thumbBusy || !pdf || activeTab !== 'thumbs' || rail.hidden) return
    const next = visibleQueue.values().next().value
    if (next === undefined) return
    visibleQueue.delete(next)
    const slot = thumbSlots[next - 1]
    if (!slot || slot.renderedRotation === extraRotation) return pumpThumbs()
    const id = generation
    const rot = extraRotation
    thumbBusy = true
    try {
      const p = await pdf.getPage(next)
      if (id !== generation || rot !== extraRotation) return
      const base = p.getViewport({ scale: 1, rotation: (p.rotate + rot) % 360 })
      const width = 128
      const scale = Math.min(0.6, width / base.width)
      const viewport = p.getViewport({ scale, rotation: (p.rotate + rot) % 360 })
      const ratio = Math.min(1.5, win.devicePixelRatio || 1)
      const canvas = doc.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
      const task = p.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
      await task.promise
      if (id !== generation || rot !== extraRotation) {
        canvas.width = canvas.height = 0
        return
      }
      evictOldThumb()
      const prev = renderedThumbs.get(next)
      if (prev) {
        prev.width = prev.height = 0
        prev.remove()
      }
      slot.frame.style.aspectRatio = `${viewport.width} / ${viewport.height}`
      slot.frame.replaceChildren(canvas)
      slot.renderedRotation = rot
      renderedThumbs.set(next, canvas)
    } catch {
      /* Ignore thumbnail render failures on malformed pages. */
    } finally {
      thumbBusy = false
      if (id === generation && visibleQueue.size) pumpThumbs()
    }
  }

  function observeThumbs() {
    if (!pdf || !thumbSlots.length) return
    observer?.disconnect()
    if (typeof win.IntersectionObserver === 'function') {
      observer = new win.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const n = Number(entry.target.dataset.page)
            if (entry.isIntersecting) visibleQueue.add(n)
            else visibleQueue.delete(n)
          }
          pumpThumbs()
        },
        { root: thumbGrid, rootMargin: '180px 0px' },
      )
      for (const slot of thumbSlots) observer.observe(slot.button)
    } else {
      for (let i = 1; i <= Math.min(thumbSlots.length, 8); i++) visibleQueue.add(i)
      pumpThumbs()
    }
  }

  function scrollCurrentThumb() {
    if (activeTab !== 'thumbs' || rail.hidden) return
    const slot = thumbSlots[currentPage - 1]
    if (slot && !thumbGrid.matches(':hover')) slot.button.scrollIntoView({ block: 'nearest' })
  }

  function buildThumbs() {
    observer?.disconnect()
    clearThumbCanvases()
    thumbGrid.replaceChildren()
    thumbSlots = []
    if (!pdf) return
    const fragment = doc.createDocumentFragment()
    for (let i = 1; i <= pdf.numPages; i++) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'thumb-item'
      button.dataset.page = String(i)
      button.setAttribute('aria-label', t(`第 ${i} 页`, `Page ${i}`))
      const frame = doc.createElement('span')
      frame.className = 'thumb-frame'
      const caption = doc.createElement('small')
      caption.textContent = pageLabel(i)
      button.append(frame, caption)
      button.onclick = () => go(i)
      fragment.append(button)
      thumbSlots.push({ button, frame, caption, renderedRotation: null })
    }
    thumbGrid.append(fragment)
    onPage(currentPage)
    if (activeTab === 'thumbs') observeThumbs()
  }

  function onPage(number) {
    currentPage = number
    for (const slot of thumbSlots) {
      const current = Number(slot.button.dataset.page) === number
      slot.button.classList.toggle('current', current)
      if (current) slot.button.setAttribute('aria-current', 'page')
      else slot.button.removeAttribute('aria-current')
    }
    scrollCurrentThumb()
  }

  function onRotate(rotation) {
    extraRotation = rotation
    clearThumbCanvases()
    if (activeTab === 'thumbs') observeThumbs()
  }

  async function mount(documentProxy) {
    close()
    pdf = documentProxy
    const id = generation
    buildThumbs()
    const outline = await pdf.getOutline?.().catch(() => null)
    if (id !== generation) return
    rawOutline = Array.isArray(outline) ? outline : []
    renderOutline()
  }

  function close() {
    generation++
    observer?.disconnect()
    observer = null
    clearThumbCanvases()
    thumbGrid.replaceChildren()
    outlineTree.replaceChildren()
    outlineSearch.value = ''
    thumbSlots = []
    rawOutline = []
    pdf = null
    extraRotation = 0
    currentPage = 1
    switchTab('marks')
  }

  doc.addEventListener('languagechange', localize)
  localize()

  return {
    mount,
    close,
    onPage,
    onRotate,
    openTab: switchTab,
    onRailShown() {
      if (activeTab === 'thumbs') {
        observeThumbs()
        scrollCurrentThumb()
      }
    },
  }
}
