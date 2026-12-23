// Load the local PDF renderer only when opening a document.
import { pageStack } from './pages.js'
import { t } from './locale.mjs'
import { readerTools, pageNumber, cleanSelectionRects, selectionBandRects } from './reader-tools.mjs'
import { readerText } from './reader-text.mjs'
import { readerNav, resolveDestination } from './reader-nav.mjs'
import { createCitationResolver, parseCitationNumbers } from './reader-citations.mjs'

const $ = (s) => document.querySelector(s)
const surface = $('#surface')
const tip = (text) => ($('#tip').textContent = text)
function rect(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
}
function highlight(overlay, bounds, color) {
  const [x, y, x2, y2] = bounds
  const el = document.createElement('div')
  Object.assign(el.style, {
    left: x + 'px',
    top: y + 'px',
    width: x2 - x + 'px',
    height: y2 - y + 'px',
    backgroundColor: color,
  })
  overlay.append(el)
  return el
}
const colors = ['#ffd400', '#ff6666', '#5fb236', '#2ea8e5', '#a28ae5', '#e56eee', '#f19837', '#aaaaaa']
const presetPool = [
  ...colors,
  '#f5120a',
  '#00b894',
  '#0984e3',
  '#fdcb6e',
  '#6c5ce7',
  '#e84393',
  '#00cec9',
  '#d63031',
]
let stylePalette = []
let styleTagEnabled = false
let styleCustom = false
export function swatches(
  parent,
  choose,
  palette = stylePalette.length ? stylePalette : colors.map((color) => ({ color, name: '' })),
) {
  parent.replaceChildren()
  for (const item of palette) {
    const color = typeof item === 'string' ? item : item.color
    const name =
      typeof item === 'string'
        ? stylePalette.find((c) => c.color === item.toLowerCase())?.name || ''
        : item.name || ''
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'swatch'
    chip.style.backgroundColor = color
    chip.title = color
    if (name) {
      chip.classList.add('named')
      chip.textContent = name
      chip.style.setProperty('--swatch', color)
      chip.style.backgroundColor = 'transparent'
    }
    chip.setAttribute('aria-label', name || color)
    chip.onclick = () => choose(color)
    parent.append(chip)
  }
}

async function copyText(text) {
  if (!text) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function reader({
  call,
  report,
  mark,
  list,
  usePassage,
  editMark,
  deleteMark,
  recolorMark,
  saveAnswer,
  tabs,
  currentItem,
  cite,
  getFiles,
  toggleInspector,
  openAppearance,
  openPaperChat,
  openURL,
  onSpreadChange,
  onRailWidthChange,
}) {
  let active,
    transfer,
    job,
    pdf,
    labels,
    citationResolver,
    page = 1,
    generation = 0,
    regionClick = false,
    origin,
    pan,
    spaceDown = false
  const byPage = new Map(),
    docCache = new Map()
  let maxCachedDocs = 6,
    maxCachedBytes = 120 * 1024 * 1024
  const compact = matchMedia('(max-width: 700px)'),
    tools = $('#selectionTools')
  const bar = readerTools($('#reader .controls'))
  const { findButton, listenButton } = bar
  const pageLabel = (n) => labels?.[n - 1] || String(n)
  const nav = readerNav({
    rail: $('#markRail'),
    go: (n, target) => stack.go(n, target ? { ...target, jumpFlash: true } : { jumpFlash: true }),
    openURL,
    pageLabel,
  })
  const rt = readerText({
    surface,
    go: (n) => stack.go(n),
    page: () => page,
    tip,
    findButton,
    listenButton,
  })

  // Lightweight Zotero-style popover when clicking an existing annotation on the PDF page.
  const markPopover = document.createElement('div')
  markPopover.id = 'markPopover'
  markPopover.setAttribute('role', 'dialog')
  markPopover.hidden = true
  $('#reader').append(markPopover)
  let popoverMark = null,
    popoverAnchor = null

  // Floating citation / internal-link hover preview card (matches reference preview UX).
  const linkPreview = document.createElement('div')
  linkPreview.id = 'linkPreview'
  linkPreview.setAttribute('role', 'tooltip')
  linkPreview.hidden = true
  $('#reader').append(linkPreview)
  let linkHoverTimer = 0,
    linkHideTimer = 0,
    linkPreviewSeq = 0,
    linkPreviewKey = ''

  function hideLinkPreview(immediate = false) {
    clearTimeout(linkHoverTimer)
    clearTimeout(linkHideTimer)
    if (immediate) {
      linkPreviewSeq++
      linkPreviewKey = ''
      linkPreview.hidden = true
      linkPreview.replaceChildren()
      return
    }
    linkHideTimer = setTimeout(() => {
      linkPreviewSeq++
      linkPreviewKey = ''
      linkPreview.hidden = true
      linkPreview.replaceChildren()
    }, 150)
  }
  linkPreview.onpointerenter = () => clearTimeout(linkHideTimer)
  linkPreview.onpointerleave = () => hideLinkPreview(false)

  function showLinkPreview(entries, anchorRect) {
    if (!entries.length || !anchorRect) return
    linkPreview.replaceChildren()
    for (const entry of entries) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'link-preview-item'
      btn.textContent = entry.text
      const meta = document.createElement('span')
      meta.className = 'link-preview-meta'
      meta.textContent = t(`跳转至第 ${pageLabel(entry.target.pageNumber)} 页 →`, `Jump to p. ${pageLabel(entry.target.pageNumber)} →`)
      btn.append(meta)
      btn.onclick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        hideLinkPreview(true)
        stack.go(entry.target.pageNumber, { ...entry.target, jumpFlash: true })
      }
      linkPreview.append(btn)
    }
    linkPreview.hidden = false
    const w = linkPreview.offsetWidth,
      h = linkPreview.offsetHeight
    const cx = (anchorRect.left + anchorRect.right) / 2
    const left = Math.max(8, Math.min(innerWidth - w - 8, cx - w / 2))
    const preferAbove = anchorRect.top - h - 12 >= 8
    const top = preferAbove
      ? anchorRect.top - h - 10
      : Math.min(innerHeight - h - 8, anchorRect.bottom + 10)
    linkPreview.style.left = left + 'px'
    linkPreview.style.top = Math.max(8, top) + 'px'
    linkPreview.style.setProperty('--arrow-x', Math.max(left + 16, Math.min(left + w - 16, cx)) + 'px')
    linkPreview.style.setProperty('--arrow-y', (preferAbove ? top + h : top) + 'px')
    linkPreview.style.setProperty('--arrow-rot', preferAbove ? '45deg' : '225deg')
  }

  function onLinkHover(entry, siblings, doc) {
    if (!pdf || doc !== pdf || !citationResolver || !getSelection().isCollapsed) return
    clearTimeout(linkHideTimer)
    clearTimeout(linkHoverTimer)
    const seq = ++linkPreviewSeq
    linkHoverTimer = setTimeout(async () => {
      if (seq !== linkPreviewSeq || doc !== pdf || !entry.el.isConnected) return
      // Group adjacent citation links on the same horizontal line (e.g. [12, 49, 5, 56]).
      const sameLine = siblings
        .filter((s) => {
          const minH = Math.min(entry.y2 - entry.y1, s.y2 - s.y1)
          const ov = Math.min(entry.y2, s.y2) - Math.max(entry.y1, s.y1)
          return ov > minH * 0.4
        })
        .sort((a, b) => a.x1 - b.x1)
      const idx = sameLine.indexOf(entry)
      const cluster = [entry]
      if (idx >= 0) {
        let leftEdge = entry.x1
        for (let i = idx - 1; i >= 0 && cluster.length < 8; i--) {
          if (leftEdge - sameLine[i].x2 <= 30) {
            cluster.unshift(sameLine[i])
            leftEdge = sameLine[i].x1
          } else break
        }
        let rightEdge = entry.x2
        for (let i = idx + 1; i < sameLine.length && cluster.length < 8; i++) {
          if (sameLine[i].x1 - rightEdge <= 30) {
            cluster.push(sameLine[i])
            rightEdge = sameLine[i].x2
          } else break
        }
      }
      const resolved = await Promise.all(
        cluster.map(async (item) => {
          const target = await resolveDestination(doc, item.dest)
          if (!target) return null
          return citationResolver.previewTarget(target)
        }),
      )
      if (seq !== linkPreviewSeq || doc !== pdf || !entry.el.isConnected) return
      const unique = []
      const seen = new Set()
      for (const r of resolved) {
        if (!r?.text) continue
        const key = `${r.target.pageNumber}:${Math.round(r.target.topPdfY ?? 0)}:${r.text.slice(0, 32)}`
        if (seen.has(key)) continue
        seen.add(key)
        unique.push(r)
      }
      if (!unique.length) return
      if (unique.every((u) => Number.isInteger(u.num))) unique.sort((a, b) => a.num - b.num)
      const rects = cluster.map((c) => c.el.getBoundingClientRect())
      const union = {
        left: Math.min(...rects.map((r) => r.left)),
        right: Math.max(...rects.map((r) => r.right)),
        top: Math.min(...rects.map((r) => r.top)),
        bottom: Math.max(...rects.map((r) => r.bottom)),
      }
      showLinkPreview(unique, union)
    }, 180)
  }

  // Subtle draggable top bar with grip + close button for #selectionTools.
  const dragBar = document.createElement('div')
  dragBar.className = 'selection-drag-bar'
  dragBar.title = t('拖动移动浮窗', 'Drag to move toolbar')
  const dragGrip = document.createElement('span')
  dragGrip.className = 'drag-grip'
  const selectionClose = document.createElement('button')
  selectionClose.type = 'button'
  selectionClose.className = 'selection-close'
  selectionClose.textContent = '×'
  selectionClose.setAttribute('aria-label', t('关闭', 'Close'))
  selectionClose.onclick = () => {
    dismiss()
    getSelection().removeAllRanges()
    clearSelectionVisual()
  }
  dragBar.append(dragGrip, selectionClose)

  // Capture-mode header + screenshot thumbnail inside #selectionTools for region AI explain.
  const captureHead = document.createElement('div')
  captureHead.className = 'capture-head'
  captureHead.hidden = true
  const captureTitle = document.createElement('strong')
  const captureClose = document.createElement('button')
  captureClose.type = 'button'
  captureClose.textContent = '×'
  captureClose.onclick = () => dismiss()
  captureHead.append(captureTitle, captureClose)
  const regionThumb = document.createElement('img')
  regionThumb.id = 'regionThumb'
  regionThumb.hidden = true
  tools.prepend(dragBar, captureHead, regionThumb)

  let toolsDragged = false,
    dragTools = null
  tools.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    if (e.target.closest('button, input, textarea, select')) return
    const inHandle =
      e.target.closest('.selection-drag-bar, .capture-head') || e.target === tools
    if (!inHandle) return
    e.preventDefault()
    const r = tools.getBoundingClientRect()
    dragTools = {
      pointer: e.pointerId,
      offsetX: e.clientX - r.left,
      offsetY: e.clientY - r.top,
    }
    tools.setPointerCapture?.(e.pointerId)
    tools.classList.add('dragging')
  })
  tools.addEventListener('pointermove', (e) => {
    if (dragTools?.pointer !== e.pointerId) return
    toolsDragged = true
    const left = Math.max(4, Math.min(innerWidth - tools.offsetWidth - 4, e.clientX - dragTools.offsetX))
    const top = Math.max(4, Math.min(innerHeight - tools.offsetHeight - 4, e.clientY - dragTools.offsetY))
    tools.style.left = Math.round(left) + 'px'
    tools.style.top = Math.round(top) + 'px'
  })
  const stopToolDrag = (e) => {
    if (dragTools?.pointer !== e.pointerId) return
    dragTools = null
    tools.classList.remove('dragging')
  }
  tools.addEventListener('pointerup', stopToolDrag)
  tools.addEventListener('pointercancel', stopToolDrag)

  // Draggable splitter between #markRail and #surface.
  const resizer = $('#railResizer')
  function setRailWidth(width) {
    const railEl = $('#markRail')
    if (!railEl) return
    if (Number.isFinite(width) && width >= 180 && width <= 560) {
      railEl.style.setProperty('--rail-width', Math.round(width) + 'px')
    } else {
      railEl.style.removeProperty('--rail-width')
    }
  }
  if (resizer) {
    let dragRail = null
    const clampRail = (w) => {
      const area = $('#readingArea')?.clientWidth || 900
      return Math.round(Math.min(Math.min(560, Math.max(220, area * 0.6)), Math.max(180, w)))
    }
    resizer.onpointerdown = (e) => {
      if (e.button !== 0 || compact.matches) return
      e.preventDefault()
      resizer.setPointerCapture?.(e.pointerId)
      resizer.classList.add('dragging')
      dragRail = {
        pointer: e.pointerId,
        startX: e.clientX,
        startW: $('#markRail').getBoundingClientRect().width,
        width: $('#markRail').getBoundingClientRect().width,
      }
    }
    resizer.onpointermove = (e) => {
      if (dragRail?.pointer !== e.pointerId) return
      dragRail.width = clampRail(dragRail.startW + (e.clientX - dragRail.startX))
      setRailWidth(dragRail.width)
    }
    const finishRail = (e) => {
      if (dragRail?.pointer !== e.pointerId) return
      const finalWidth = dragRail.width
      dragRail = null
      resizer.classList.remove('dragging')
      onRailWidthChange?.(finalWidth)
    }
    resizer.onpointerup = finishRail
    resizer.onpointercancel = finishRail
    resizer.ondblclick = () => {
      setRailWidth(null)
      onRailWidthChange?.(null)
    }
    resizer.onkeydown = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      const cur = $('#markRail').getBoundingClientRect().width
      const next = clampRail(cur + (e.key === 'ArrowRight' ? 16 : -16))
      setRailWidth(next)
      onRailWidthChange?.(next)
    }
  }

  let all = [],
    annotationsForItem = [],
    hideUnmatched = false,
    filter = '',
    focused = '',
    choice,
    selecting = false,
    selectionTimer,
    selectionPaintFrame = 0,
    paintedSelectionLayer = null,
    lastColor = colors[0],
    style = 'highlight',
    anchor

  // Inject a compact Copy button into #selectionTools if not already present.
  const copySelectionButton = document.createElement('button')
  copySelectionButton.id = 'copySelection'
  copySelectionButton.type = 'button'
  copySelectionButton.textContent = t('复制', 'Copy')
  $('#selectionTools .actions')?.prepend(copySelectionButton)
  copySelectionButton.onclick = async () => {
    if (!choice?.text) return
    const ok = await copyText(choice.text.trim())
    dismiss()
    getSelection().removeAllRanges()
    tip(ok ? t('已复制选段文字', 'Copied selected text') : t('无法访问剪贴板', 'Clipboard unavailable'))
  }

  function syncActiveEditors() {
    for (const box of $('#railMarks').querySelectorAll('.card-comment-input')) {
      box.style.height = '0px'
      if (box.scrollHeight > 0) box.style.height = Math.min(360, Math.max(24, box.scrollHeight)) + 'px'
    }
  }
  if ($('#markRail')) new ResizeObserver(syncActiveEditors).observe($('#markRail'))

  function rail(show) {
    $('#markRail').hidden = !show
    $('#showMarks').setAttribute('aria-expanded', String(show))
    $('#showMarks').classList.toggle('active', show)
    if (show) {
      nav.onRailShown()
      syncActiveEditors()
    }
  }
  function locateMark() {
    let first, focus
    for (const el of $('#railMarks').children) {
      const current = Number(el.dataset.page) === page
      el.classList.toggle('current', current)
      el.classList.toggle('target', el.dataset.key === focused)
      if (current && !first) first = el
      if (el.dataset.key === focused) focus = el
    }
    const row = focus || first
    if (row && !$('#markRail').hidden && !$('#railMarks').matches(':hover'))
      row.scrollIntoView({ block: 'nearest' })
  }
  function matchesMark(a, search) {
    return (
      (!filter || a.color === filter) &&
      [a.text, a.comment, a.label, ...(a.tags || [])].join(' ').toLowerCase().includes(search)
    )
  }
  const markQuery = () => $('#findMark').value.toLowerCase().trim()
  function displayMarks() {
    const search = markQuery()
    const filtered = all.filter((a) => matchesMark(a, search))
    $('#railCount').textContent = all.length
    list($('#railMarks'), filtered, active)
    if (!filtered.length && !$('#railMarks').children.length)
      $('#railMarks').textContent = all.length
        ? t('无匹配标注', 'No matching annotations')
        : t(
            '暂无标注。选中文字即可选择颜色、添加批注或翻译。',
            'No annotations yet. Select text to highlight, comment or translate.',
          )
    locateMark()
    if (hideUnmatched) stack.repaint()
  }
  function filterColors() {
    const palette = [...new Set(all.map((a) => a.color).filter(Boolean))]
    if (!palette.includes(filter)) filter = ''
    const wrap = $('#colorFilter')
    swatches(
      wrap,
      (c) => {
        filter = c === filter ? '' : c
        filterColors()
        displayMarks()
      },
      palette,
    )
    for (const chip of wrap.children) chip.setAttribute('aria-pressed', String(chip.title === filter))
  }
  $('#findMark').oninput = displayMarks
  $('#showMarks').onclick = () => {
    rail($('#markRail').hidden)
    locateMark()
  }
  $('#hideMarks').onclick = () => rail(false)
  compact.addEventListener('change', () => rail(!compact.matches))

  function closePopover() {
    markPopover.hidden = true
    markPopover.replaceChildren()
    popoverMark = popoverAnchor = null
  }
  function placePopover() {
    if (markPopover.hidden || !popoverAnchor) return
    const b = popoverAnchor
    const below = b.bottom + 8
    const y = below + markPopover.offsetHeight < innerHeight ? below : b.top - markPopover.offsetHeight - 8
    markPopover.style.top = Math.max(5, Math.min(innerHeight - markPopover.offsetHeight - 5, y)) + 'px'
    markPopover.style.left =
      Math.max(
        5,
        Math.min(innerWidth - markPopover.offsetWidth - 5, (b.left + b.right - markPopover.offsetWidth) / 2),
      ) + 'px'
  }
  function openMarkPopover(a, anchorRect) {
    dismiss()
    popoverMark = a
    popoverAnchor = anchorRect
    markPopover.replaceChildren()
    const number = (a.position.pageIndex ?? 0) + 1
    const kind =
      {
        highlight: t('高亮', 'Highlight'),
        image: t('区域', 'Area'),
        underline: t('下划线', 'Underline'),
        note: t('便签', 'Sticky note'),
        ink: t('手写', 'Ink'),
        text: t('文本', 'Text'),
      }[a.type] || a.type
    markPopover.setAttribute('aria-label', `${kind} · p. ${a.label || number}`)
    const head = document.createElement('div')
    head.className = 'mark-pop-head'
    const meta = document.createElement('small')
    meta.textContent = t(`页 ${a.label || number}`, `p. ${a.label || number}`)
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'mark-pop-close'
    closeBtn.textContent = '×'
    closeBtn.setAttribute('aria-label', t('关闭', 'Close'))
    closeBtn.onclick = closePopover
    head.append(meta, closeBtn)
    markPopover.append(head)

    if (!a.external && recolorMark) {
      const colorRow = document.createElement('div')
      colorRow.className = 'swatches'
      swatches(colorRow, async (color) => {
        if (color.toLowerCase() === (a.color || '').toLowerCase()) return
        for (const btn of colorRow.querySelectorAll('button')) btn.disabled = true
        try {
          await recolorMark(a, color)
          closePopover()
        } catch (e) {
          report(e.message)
        } finally {
          for (const btn of colorRow.querySelectorAll('button')) btn.disabled = false
        }
      })
      for (const chip of colorRow.children)
        chip.setAttribute('aria-pressed', String(chip.title.toLowerCase() === (a.color || '').toLowerCase()))
      markPopover.append(colorRow)
    }

    if (a.text) {
      const quote = document.createElement('blockquote')
      quote.style.borderColor = a.color || '#ffd400'
      quote.textContent = a.text.length > 260 ? a.text.slice(0, 260) + '…' : a.text
      markPopover.append(quote)
    }
    if (a.comment) {
      const comment = document.createElement('p')
      comment.className = 'mark-pop-comment'
      comment.textContent = a.comment
      markPopover.append(comment)
    }
    if (a.tags?.length) {
      const tagRow = document.createElement('div')
      tagRow.className = 'mark-pop-tags'
      for (const tag of a.tags) {
        const chip = document.createElement('span')
        chip.textContent = tag
        tagRow.append(chip)
      }
      markPopover.append(tagRow)
    }

    const actions = document.createElement('div')
    actions.className = 'actions'
    const act = (label, fn, className) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      if (className) btn.className = className
      btn.onclick = fn
      actions.append(btn)
      return btn
    }
    if (!a.external) {
      if (deleteMark)
        act(
          t('删除', 'Delete'),
          () => {
            closePopover()
            deleteMark(a)
          },
          'deleteMark',
        )
    } else {
      const ro = document.createElement('small')
      ro.textContent = t('外部标注 · 只读', 'External · Read only')
      actions.append(ro)
    }
    if (a.text || a.comment) {
      const payload = {
        key: a.file.key,
        page: number - 1,
        label: a.label,
        text: a.text || a.comment,
      }
      act(t('复制', 'Copy'), async () => {
        const ok = await copyText(payload.text)
        closePopover()
        tip(ok ? t('已复制标注内容', 'Copied annotation') : t('无法访问剪贴板', 'Clipboard unavailable'))
      })
    }
    markPopover.append(actions)
    markPopover.hidden = false
    placePopover()
  }

  function clearSelectionVisual() {
    if (selectionPaintFrame) {
      cancelAnimationFrame(selectionPaintFrame)
      selectionPaintFrame = 0
    }
    if (paintedSelectionLayer) {
      paintedSelectionLayer.replaceChildren()
      paintedSelectionLayer = null
    }
  }
  function paintSelection() {
    selectionPaintFrame = 0
    if (paintedSelectionLayer) {
      paintedSelectionLayer.replaceChildren()
      paintedSelectionLayer = null
    }
    if (!pdf || surface.classList.contains('region')) return
    const sel = getSelection()
    if (!sel.rangeCount || sel.isCollapsed) return
    const view = stack.viewAt(sel.anchorNode)
    if (!view?.layer || !view.selectionLayer || !view.layer.contains(sel.anchorNode)) return
    const box = (view.box || view.layer).getBoundingClientRect()
    const raw = Array.from(sel.getRangeAt(0).getClientRects())
      .filter(
        (r) =>
          r.width > 0.5 &&
          r.height > 0.5 &&
          r.right > box.left &&
          r.left < box.right &&
          r.bottom > box.top &&
          r.top < box.bottom,
      )
      .map((r) => [
        Math.max(0, r.left - box.left),
        Math.max(0, r.top - box.top),
        Math.min(box.width, r.right - box.left),
        Math.min(box.height, r.bottom - box.top),
      ])
    const rects = selectionBandRects(raw)
    if (!rects.length) return
    const frag = document.createDocumentFragment()
    for (const [x, y, x2, y2] of rects) {
      const el = document.createElement('div')
      Object.assign(el.style, {
        left: x + 'px',
        top: y + 'px',
        width: x2 - x + 'px',
        height: y2 - y + 'px',
      })
      frag.append(el)
    }
    view.selectionLayer.append(frag)
    paintedSelectionLayer = view.selectionLayer
  }
  function scheduleSelectionPaint() {
    if (!selectionPaintFrame) selectionPaintFrame = requestAnimationFrame(paintSelection)
  }
  function dismiss() {
    $('#translate').disabled = $('#explain').disabled = false
    tools.hidden = true
    tools.classList.remove('capture-mode', 'dragging')
    toolsDragged = false
    dragTools = null
    captureHead.hidden = true
    regionThumb.hidden = true
    regionThumb.removeAttribute('src')
    $('#asComment').hidden = false
    $('#inlineResult').hidden = true
    $('#inlineText').value = ''
    choice = null
    clearTimeout(selectionTimer)
  }
  let TextLayer
  const stack = pageStack(surface, {
    onPage,
    onHistory: (backAvailable, forwardAvailable) => {
      bar.history.disabled = !backAvailable
      bar.forward.disabled = !forwardAvailable
    },
    onZoom: (z) => {
      const pct = Math.round(z * 100)
      bar.fit.title = t(`适合宽度 (${pct}%, Ctrl+0)`, `Fit width (${pct}%, Ctrl+0)`)
      bar.fit.setAttribute('aria-label', bar.fit.title)
    },
    onRotate: (rot) => {
      bar.rotate.classList.toggle('active', rot !== 0)
      bar.rotate.setAttribute('aria-pressed', String(rot !== 0))
      nav.onRotate(rot)
    },
    openURL,
    onLinkHover,
    onLinkLeave: (immediate) => hideLinkPreview(immediate),
    paint,
    report,
    createLayer: (options) => new TextLayer(options),
  })
  function syncSpreadButton() {
    const mode = stack.getSpread()
    const active = mode !== 'single'
    bar.spread.classList.toggle('active', active)
    bar.spread.setAttribute('aria-pressed', String(active))
  }
  function setRegion(on) {
    origin = null
    surface.classList.toggle('region', on)
    $('#region').classList.toggle('active', on)
    bar.region.setAttribute('aria-pressed', String(on))
    syncStyle()
    tip(
      on
        ? t(
            '拖动框选图表、公式或区域，发送截图给 AI 解释（Esc 取消）',
            'Drag to capture a figure, equation, or area for AI explanation (Esc cancels)',
          )
        : '',
    )
  }
  function saveCachedView() {
    if (!active || !pdf) return
    const entry = docCache.get(active.key)
    if (!entry) return
    entry.page = page
    entry.zoom = stack.getZoom()
    entry.rotation = stack.getRotation()
    entry.scrollTop = surface.scrollTop
    entry.scrollLeft = surface.scrollLeft
  }
  function cacheTotalBytes() {
    let sum = 0
    for (const v of docCache.values()) sum += v.size || 0
    return sum
  }
  // Evict the least recently used documents beyond the configured limits. The open document is never dropped.
  function trimCache(keep) {
    while (docCache.size > maxCachedDocs || (docCache.size > 1 && cacheTotalBytes() > maxCachedBytes)) {
      const oldest = [...docCache.keys()].find((k) => k !== keep && k !== active?.key)
      if (!oldest) break
      const old = docCache.get(oldest)
      docCache.delete(oldest)
      old?.job?.destroy()?.catch(() => {})
    }
  }
  function setCacheLimits({ docs, mib } = {}) {
    if (Number.isFinite(docs)) maxCachedDocs = Math.min(20, Math.max(1, Math.round(docs)))
    if (Number.isFinite(mib)) maxCachedBytes = Math.min(2048, Math.max(32, Math.round(mib))) * 1024 * 1024
    trimCache()
  }
  function cacheStats() {
    return { docs: docCache.size, bytes: cacheTotalBytes() }
  }
  function cacheDocument(key, entry) {
    docCache.delete(key)
    docCache.set(key, entry)
    trimCache(key)
  }
  function evict(key) {
    if (!key) return
    const entry = docCache.get(key)
    if (!entry) return
    docCache.delete(key)
    if (active?.key !== key) entry.job?.destroy()?.catch(() => {})
  }
  function clearCache() {
    for (const [key, entry] of docCache) {
      if (active?.key !== key) entry.job?.destroy()?.catch(() => {})
    }
    docCache.clear()
  }
  function close() {
    saveCachedView()
    hideLinkPreview(true)
    closePopover()
    rt.close()
    nav.close()
    for (const panel of [bar.palette, bar.files]) if (panel.matches(':popover-open')) panel.hidePopover()
    tabs?.close()
    generation++
    transfer?.abort()
    transfer = null
    stack.clear()
    if (job && (!active || !docCache.has(active.key))) job.destroy()?.catch(() => {})
    active = pdf = job = labels = citationResolver = null
    byPage.clear()
    $('#detailTools').append($('#readingTools'))
    $('#reader').hidden = true
    $('main').classList.remove('reading', 'reader-inspector')
    bar.inspector.setAttribute('aria-expanded', 'false')
    bar.inspector.classList.remove('active')
    bar.paperChat.classList.remove('active')
    bar.paperChat.disabled = false
    clearSelectionVisual()
    dismiss()
    selecting = false
    pan = null
    spaceDown = false
    surface.classList.remove('panning', 'pan-ready')
    all = annotationsForItem = []
    filter = focused = $('#findMark').value = ''
    $('#railMarks').replaceChildren()
    $('#pages').textContent = $('#page').value = ''
    setRegion(false)
  }
  function onPage(number) {
    if (number !== page) focused = ''
    page = number
    tabs?.page(number)
    nav.onPage(number)
    if (document.activeElement !== $('#page')) $('#page').value = pageLabel(number)
    $('#pages').textContent = `${number}/${pdf.numPages}`
    $('#previous').disabled = page === 1
    $('#following').disabled = page === pdf.numPages
    locateMark()
  }
  function paint({ viewport, overlay, number }) {
    overlay.replaceChildren()
    const search = hideUnmatched ? markQuery() : ''
    for (const a of byPage.get(number) || []) {
      if (hideUnmatched && !matchesMark(a, search)) continue
      const rects = (a.position.rects || []).filter(
        (r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite),
      )
      if (!rects.length) continue
      const grouped = a.type === 'highlight' || a.type === 'underline'
      let host = overlay
      if (grouped) {
        host = document.createElement('div')
        host.className = 'mark-group'
        if (focused === a.key) host.classList.add('selected')
        overlay.append(host)
      }
      const converted = rects.map((r) => {
        const b = viewport.convertToViewportRectangle(r)
        return rect(b.slice(0, 2), b.slice(2))
      })
      // Highlights use the same banded geometry as the live text selection, so line spacing is identical.
      const boxes = a.type === 'highlight' ? selectionBandRects(converted) : converted
      for (const bounds of boxes) {
        if (a.type === 'underline') bounds[1] = bounds[3] - 2
        const el = highlight(host, bounds, a.color || '#ffd400')
        el.dataset.key = a.key
        if (a.type === 'image') {
          el.style.backgroundColor = 'transparent'
          el.style.border = `2px solid ${a.color}`
        }
        if (a.type === 'note') {
          el.classList.add('reader-note-mark')
          el.title = a.comment || t('便签', 'Sticky note')
        }
        if (!grouped && focused === a.key) el.classList.add('selected')
      }
    }
  }
  function update(annotations) {
    if (!active) return
    annotationsForItem = annotations
    byPage.clear()
    all = annotations.filter((a) => a.file.key === active.key)
    if (focused && !all.some((a) => a.key === focused)) focused = ''
    if (popoverMark && !all.some((a) => a.key === popoverMark.key)) closePopover()
    for (const a of all) {
      const n = a.position.pageIndex + 1
      if (!byPage.has(n)) byPage.set(n, [])
      byPage.get(n).push(a)
    }
    filterColors()
    displayMarks()
    if (pdf) {
      onPage(page)
      stack.repaint()
    }
  }
  async function open(file, number, annotations, target) {
    if (active?.key === file.key && pdf) {
      hideLinkPreview(true)
      closePopover()
      setRegion(false)
      dismiss()
      stack.go(number, target)
      focused = target?.key || ''
      locateMark()
      stack.repaint()
      if (compact.matches) rail(false)
      return
    }
    close()
    active = file
    showVersions()
    tabs?.open(file, currentItem(), number)
    refreshOptions()
    rail(!compact.matches)
    update(annotations)
    const id = generation
    bar.actions.insertBefore($('#readingTools'), $('#close'))
    $('#reader').hidden = false
    $('main').classList.add('reading')
    syncSpreadButton()
    const cached = docCache.get(file.key)
    if (cached && TextLayer) {
      cacheDocument(file.key, cached)
      job = cached.job
      pdf = cached.pdf
      labels = cached.labels
      citationResolver = cached.resolver
      tip('')
      const restorePos = !target && number === cached.page
      stack.mount(pdf, cached.firstPage, number, target, {
        zoom: cached.zoom,
        rotation: cached.rotation,
        ...(restorePos ? { scrollTop: cached.scrollTop, scrollLeft: cached.scrollLeft } : {}),
      })
      rt.mount(pdf)
      nav.mount(pdf)
      focused = target?.key || ''
      locateMark()
      surface.focus({ preventScroll: true })
      return
    }
    tip(t('读取本地 PDF…', 'Opening local PDF…'))
    transfer = new AbortController()
    let progress = 0
    const options = {
      signal: transfer.signal,
      onWait(ms) {
        if (id === generation)
          tip(
            t(
              `已加载 ${progress}% · 请求较多，约 ${Math.ceil(ms / 1000)} 秒后自动继续`,
              `${progress}% · Rate limited, resuming in ${Math.ceil(ms / 1000)} s`,
            ),
          )
      },
    }
    try {
      const [info, renderer] = await Promise.all([
        call('pdf', { key: file.key }, options),
        import('../vendor/pdf.min.mjs'),
        import('../vendor/pdf.worker.min.mjs'),
      ])
      TextLayer = renderer.TextLayer
      if (id !== generation) return
      const data = new Uint8Array(info.size)
      for (let offset = 0; offset < info.size; ) {
        const result = await call('chunk', { id: info.id, offset }, options)
        if (id !== generation) return
        const raw = atob(result.data)
        if (!raw.length || offset + raw.length > info.size)
          throw Error(t('PDF 数据不完整，请重新打开。', 'Incomplete PDF. Please reopen.'))
        for (let i = 0; i < raw.length; i++) data[offset++] = raw.charCodeAt(i)
        progress = Math.floor((100 * offset) / info.size)
        tip(t('加载 ', 'Loading ') + progress + '%')
      }
      job = renderer.getDocument({
        data,
        isEvalSupported: false,
        useWorkerFetch: false,
        useWasm: false,
        useSystemFonts: true,
      })
      const loaded = await job.promise
      if (id !== generation) return
      const [first, numbering] = await Promise.all([
        loaded.getPage(1),
        loaded.getPageLabels().catch(() => null),
      ])
      if (id !== generation) return
      pdf = loaded
      labels = numbering
      citationResolver = createCitationResolver(pdf)
      cacheDocument(file.key, {
        job,
        pdf,
        labels,
        firstPage: first,
        size: info.size,
        resolver: citationResolver,
        page: number,
        zoom: 1,
        rotation: 0,
      })
      tip('')
      stack.mount(pdf, first, number, target)
      rt.mount(pdf)
      nav.mount(pdf)
      focused = target?.key || ''
      locateMark()
      surface.focus({ preventScroll: true })
    } catch (e) {
      if (id === generation) tip(t('无法打开 PDF：', 'Cannot open PDF: ') + e.message)
    } finally {
      if (id === generation) transfer = null
    }
  }
  function proposal(view, rects, text, type) {
    if (!view || !rects.length) return tip(t('请先选取内容', 'Select a passage first'))
    const { viewport, number } = view
    const positions = rects.map(([x, y, x2, y2]) =>
      rect(viewport.convertToPdfPoint(x, y), viewport.convertToPdfPoint(x2, y2)).map(
        (v) => Math.round(v * 100) / 100,
      ),
    )
    return {
      key: active.key,
      page: number - 1,
      label: labels?.[number - 1] || String(number),
      top: Math.max(0, Math.round(rects[0][1] / viewport.scale)),
      type,
      rects: positions,
      text,
    }
  }
  function revealMark(key, edit = false) {
    if (!key) return
    focused = key
    if ($('#markRail').hidden) rail(true)
    const marksTab = document.querySelector('[data-rail-tab="marks"]')
    if (marksTab && !marksTab.classList.contains('active')) marksTab.click()
    locateMark()
    stack.repaint()
    const card = $('#railMarks')?.querySelector(`article[data-key="${key}"]`)
    card?.scrollIntoView({ block: 'nearest' })
    card?.dispatchEvent(new CustomEvent('mark-reveal', { detail: { edit } }))
  }

  function choose(color, comment = '') {
    if (!choice) return
    const selection = choice
    setColor(color)
    dismiss()
    getSelection().removeAllRanges()
    clearSelectionVisual()
    Promise.resolve(mark({ ...selection, type: style, color, comment }))
      .then((res) => {
        if (res?.key) revealMark(res.key)
      })
      .catch((e) => report(e.message))
  }
  surface.addEventListener('dragstart', (e) => {
    if (
      !(e.ctrlKey || e.metaKey) ||
      !choice ||
      !e.dataTransfer ||
      !surface.contains(getSelection().anchorNode)
    )
      return
    const text = cite(choice)
    if (!text) return
    e.dataTransfer.clearData()
    e.dataTransfer.setData('text/plain', text + '\n')
    e.dataTransfer.effectAllowed = 'copy'
  })
  tools.onmousedown = (e) => {
    if (e.target.closest('button')) e.preventDefault()
  }
  function syncStyle() {
    const selectingText = !surface.classList.contains('region')
    for (const kind of ['highlight', 'underline']) {
      $('#' + kind + 'Mode').setAttribute('aria-pressed', String(style === kind))
      bar[kind].setAttribute('aria-pressed', String(selectingText && style === kind))
    }
  }
  function setStyle(kind) {
    style = kind
    syncStyle()
  }
  for (const kind of ['highlight', 'underline']) {
    $('#' + kind + 'Mode').onclick = () => setStyle(kind)
    bar[kind].onclick = () => {
      setRegion(false)
      setStyle(kind)
    }
  }
  setStyle(style)
  function setColor(color) {
    lastColor = color
    bar.dot.style.backgroundColor = color
    for (const chip of bar.palette.querySelectorAll('.swatch'))
      chip.setAttribute('aria-pressed', String(chip.title === color))
  }
  function showVersions() {
    const files = getFiles?.() || []
    bar.files.replaceChildren()
    bar.versions.hidden = files.length < 2
    for (const file of files) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = file.title || 'PDF'
      btn.setAttribute('aria-pressed', String(file.key === active?.key))
      btn.onclick = () => {
        bar.files.hidePopover()
        if (file.key !== active?.key) open(file, 1, annotationsForItem)
      }
      bar.files.append(btn)
    }
  }
  async function extractSurroundingText(center = page, maxChars = 5500) {
    if (!pdf) return ''
    const order = [center, center - 1, center + 1].filter(
      (n, i, arr) => n >= 1 && n <= pdf.numPages && arr.indexOf(n) === i,
    )
    const parts = []
    let remaining = maxChars
    for (const n of order) {
      if (remaining < 160) break
      try {
        const p = await pdf.getPage(n)
        const { items } = await p.getTextContent()
        const raw = items
          .map((item) => (item.str || '') + (item.hasEOL ? '\n' : ''))
          .join('')
          .replace(/-\s*\n\s*/g, '')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
        if (!raw) continue
        const header = `[p. ${pageLabel(n)}]\n`
        const slice = raw.slice(0, Math.max(0, remaining - header.length))
        if (!slice) continue
        parts.push(header + slice)
        remaining -= header.length + slice.length + 2
      } catch {}
    }
    return parts.join('\n\n')
  }
  bar.paperChat.hidden = !openPaperChat
  bar.paperChat.onclick = async () => {
    if (!pdf || !active || !openPaperChat || bar.paperChat.disabled) return
    const id = generation
    bar.paperChat.disabled = true
    tip(t('正在为本文打开专属对话…', 'Opening dedicated chat for this paper…'))
    try {
      const pagesText = await extractSurroundingText(page)
      if (id !== generation) return
      const res = await openPaperChat({ file: active.key, page, label: pageLabel(page), pagesText })
      if (id !== generation) return
      if (res) bar.paperChat.classList.add('active')
      tip('')
    } catch (e) {
      if (id === generation) tip('')
      report(e.message)
    } finally {
      if (id === generation) bar.paperChat.disabled = false
    }
  }
  bar.appearance.hidden = !openAppearance
  bar.appearance.onclick = () => openAppearance?.(bar.appearance)
  bar.inspector.hidden = !toggleInspector
  bar.inspector.setAttribute('aria-expanded', 'false')
  bar.inspector.onclick = () => {
    const expanded = Boolean(toggleInspector?.())
    bar.inspector.setAttribute('aria-expanded', String(expanded))
    bar.inspector.classList.toggle('active', expanded)
  }
  const custom = document.createElement('input')
  custom.type = 'color'
  custom.title = t('自定义颜色', 'Custom color')
  custom.value = '#008577'
  custom.id = 'customColor'
  custom.onchange = () => choose(custom.value)
  function openPaletteEditor() {
    document.getElementById('paletteDialog')?.remove()
    const dialog = document.createElement('dialog')
    dialog.id = 'paletteDialog'
    const form = document.createElement('form')
    form.className = 'palette-form'
    const h3 = document.createElement('h3')
    h3.textContent = t('自定义标注颜色', 'Customize Annotation Colors')
    const intro = document.createElement('p')
    intro.textContent = t(
      '可自由增减颜色数量（1–24 个），名称可选。保存后立即应用于工具栏与划词面板。',
      'Add or remove as many annotation colors as you need (1–24). Names are optional and apply immediately.',
    )
    const rowsWrap = document.createElement('div')
    rowsWrap.className = 'palette-rows'
    const addRow = document.createElement('div')
    addRow.className = 'palette-add-row'
    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.id = 'addPaletteColor'
    addBtn.textContent = t('＋ 添加颜色', '+ Add Color')
    const countText = document.createElement('small')
    countText.id = 'paletteCount'
    addRow.append(addBtn, countText)

    const tagLabel = document.createElement('label')
    tagLabel.className = 'autoLabel'
    const tagCheck = document.createElement('input')
    tagCheck.type = 'checkbox'
    tagCheck.id = 'paletteAutoTag'
    tagCheck.checked = styleTagEnabled
    tagLabel.append(
      tagCheck,
      document.createTextNode(
        t(' 新建标注时自动添加颜色名称作为 Zotero 标签', ' Add color name as a Zotero tag on new annotations'),
      ),
    )

    const status = document.createElement('p')
    status.id = 'paletteStatus'
    status.setAttribute('role', 'status')

    const footer = document.createElement('footer')
    const resetBtn = document.createElement('button')
    resetBtn.type = 'button'
    resetBtn.id = 'resetPalette'
    resetBtn.textContent = t('恢复默认', 'Restore Defaults')
    const actionsRight = document.createElement('div')
    actionsRight.className = 'palette-footer-right'
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.id = 'cancelPalette'
    cancelBtn.textContent = t('取消', 'Cancel')
    const saveBtn = document.createElement('button')
    saveBtn.type = 'submit'
    saveBtn.id = 'savePalette'
    saveBtn.className = 'accent'
    saveBtn.textContent = t('保存', 'Save')
    actionsRight.append(cancelBtn, saveBtn)
    footer.append(resetBtn, actionsRight)
    form.append(h3, intro, rowsWrap, addRow, tagLabel, status, footer)
    dialog.append(form)

    const draft = (
      stylePalette.length ? stylePalette : colors.map((color) => ({ color, name: '' }))
    ).map((entry) => ({ color: entry.color.toLowerCase(), name: entry.name || '' }))

    function renderDraft() {
      rowsWrap.replaceChildren()
      draft.forEach((entry, idx) => {
        const line = document.createElement('div')
        line.className = 'palette-row'
        const picker = document.createElement('input')
        picker.type = 'color'
        picker.className = 'palette-color'
        picker.value = entry.color
        picker.setAttribute('aria-label', t(`第 ${idx + 1} 个颜色`, `Color ${idx + 1}`))
        picker.oninput = () => {
          entry.color = picker.value.toLowerCase()
        }
        const nameInput = document.createElement('input')
        nameInput.type = 'text'
        nameInput.className = 'palette-name'
        nameInput.maxLength = 32
        nameInput.value = entry.name
        nameInput.placeholder = t('颜色名称（可选，如：背景）', 'Color name (optional)')
        nameInput.setAttribute('aria-label', t(`第 ${idx + 1} 个颜色名称`, `Color ${idx + 1} name`))
        nameInput.oninput = () => {
          entry.name = nameInput.value
        }
        const up = document.createElement('button')
        up.type = 'button'
        up.className = 'palette-move'
        up.textContent = '↑'
        up.disabled = idx === 0
        up.title = t('上移', 'Move up')
        up.setAttribute('aria-label', up.title)
        up.onclick = () => {
          ;[draft[idx - 1], draft[idx]] = [draft[idx], draft[idx - 1]]
          renderDraft()
        }
        const down = document.createElement('button')
        down.type = 'button'
        down.className = 'palette-move'
        down.textContent = '↓'
        down.disabled = idx === draft.length - 1
        down.title = t('下移', 'Move down')
        down.setAttribute('aria-label', down.title)
        down.onclick = () => {
          ;[draft[idx], draft[idx + 1]] = [draft[idx + 1], draft[idx]]
          renderDraft()
        }
        const del = document.createElement('button')
        del.type = 'button'
        del.className = 'palette-remove'
        del.textContent = '×'
        del.disabled = draft.length <= 1
        del.title = t('删除颜色', 'Remove color')
        del.setAttribute('aria-label', del.title)
        del.onclick = () => {
          if (draft.length <= 1) return
          draft.splice(idx, 1)
          renderDraft()
        }
        line.append(picker, nameInput, up, down, del)
        rowsWrap.append(line)
      })
      addBtn.disabled = draft.length >= 24
      countText.textContent = t(`当前 ${draft.length} 个颜色（最多 24 个）`, `${draft.length} / 24 colors`)
    }

    addBtn.onclick = () => {
      if (draft.length >= 24) return
      const used = new Set(draft.map((d) => d.color.toLowerCase()))
      const nextColor = presetPool.find((c) => !used.has(c.toLowerCase())) || '#3973da'
      draft.push({ color: nextColor, name: '' })
      renderDraft()
      rowsWrap.lastElementChild?.querySelector('.palette-name')?.focus()
    }

    const setBusy = (busy) => {
      saveBtn.disabled = cancelBtn.disabled = resetBtn.disabled = addBtn.disabled = busy
      if (!busy) addBtn.disabled = draft.length >= 24
    }

    resetBtn.onclick = async () => {
      setBusy(true)
      status.textContent = ''
      try {
        const res = await call('saveStyleSettings', { reset: true })
        setPalette(res?.palette || [], { tag: !!res?.tag, custom: !!res?.custom })
        dialog.close()
        report(t('已恢复默认标注颜色', 'Restored default annotation colors'))
      } catch (e) {
        status.textContent = e.message
      } finally {
        setBusy(false)
      }
    }

    form.onsubmit = async (e) => {
      e.preventDefault()
      setBusy(true)
      status.textContent = ''
      try {
        const cleaned = draft.map((d) => ({ color: d.color, name: d.name.trim() }))
        const res = await call('saveStyleSettings', { palette: cleaned, tag: tagCheck.checked })
        setPalette(res?.palette || cleaned, { tag: !!res?.tag, custom: true })
        dialog.close()
        report(t('已保存自定义标注颜色', 'Saved custom annotation colors'))
      } catch (e) {
        status.textContent = e.message
      } finally {
        setBusy(false)
      }
    }

    cancelBtn.onclick = () => dialog.close()
    dialog.oncancel = (e) => {
      if (saveBtn.disabled) e.preventDefault()
    }
    dialog.onclose = () => dialog.remove()
    renderDraft()
    document.body.append(dialog)
    dialog.showModal()
  }

  function setPalette(entries, meta = {}) {
    stylePalette = entries
    if (typeof meta.tag === 'boolean') styleTagEnabled = meta.tag
    if (typeof meta.custom === 'boolean') styleCustom = meta.custom
    if (entries.length && !entries.some((c) => c.color === lastColor)) lastColor = entries[0].color
    else if (!entries.length && !colors.includes(lastColor)) lastColor = colors[0]
    swatches($('#palette'), choose)
    $('#palette').append(custom)
    swatches(bar.palette, (color) => {
      setColor(color)
      bar.palette.hidePopover()
      bar.color.focus()
    })
    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.id = 'editPaletteBtn'
    editBtn.className = 'palette-edit-btn'
    editBtn.textContent = t('自定义颜色…', 'Customize colors…')
    editBtn.onclick = () => {
      bar.palette.hidePopover()
      openPaletteEditor()
    }
    bar.palette.append(editBtn)
    setColor(lastColor)
    filterColors()
  }
  let refreshId = 0
  async function refreshOptions() {
    const id = ++refreshId
    const [config, styleData] = await Promise.all([
      call('readingPreferences').catch(() => null),
      call('styleSettings').catch(() => null),
    ])
    if (id !== refreshId) return
    if (
      styleData?.palette &&
      (JSON.stringify(stylePalette) !== JSON.stringify(styleData.palette) ||
        styleTagEnabled !== Boolean(styleData.tag) ||
        styleCustom !== Boolean(styleData.custom))
    )
      setPalette(styleData.palette, { tag: !!styleData.tag, custom: !!styleData.custom })
    $('#translate').title =
      config?.translate?.model || t('使用指定 Orca 对话翻译', 'Translate with the selected Orca chat')
  }
  document.addEventListener('languagechange', () => {
    custom.title = t('自定义颜色', 'Custom color')
    copySelectionButton.textContent = t('复制', 'Copy')
    setPalette(stylePalette)
    refreshOptions()
    for (const box of surface.querySelectorAll('.paper'))
      box.setAttribute('aria-label', t(`第 ${box.dataset.page} 页`, `Page ${box.dataset.page}`))
    if (popoverMark && !markPopover.hidden) openMarkPopover(popoverMark, popoverAnchor)
  })
  setPalette([])
  refreshOptions()
  window.addEventListener('focus', refreshOptions)
  function reposition() {
    if (tools.hidden) return
    if (toolsDragged) {
      const curLeft = parseFloat(tools.style.left) || 0
      const curTop = parseFloat(tools.style.top) || 0
      tools.style.left = Math.max(4, Math.min(innerWidth - tools.offsetWidth - 4, curLeft)) + 'px'
      tools.style.top = Math.max(4, Math.min(innerHeight - tools.offsetHeight - 4, curTop)) + 'px'
      return
    }
    const b = anchor
    if (!b) return
    const below = b.bottom + 9
    const y = below + tools.offsetHeight < innerHeight ? below : b.top - tools.offsetHeight - 9
    tools.style.top = Math.max(5, Math.min(innerHeight - tools.offsetHeight - 5, y)) + 'px'
    tools.style.left =
      Math.max(
        5,
        Math.min(innerWidth - tools.offsetWidth - 5, (b.left + b.right - tools.offsetWidth) / 2),
      ) + 'px'
  }
  new ResizeObserver(reposition).observe(tools)
  new ResizeObserver(placePopover).observe(markPopover)
  $('#copyInline').onclick = async () => {
    const val = $('#inlineText').value
    if (!val) return
    const ok = await copyText(val)
    tip(ok ? t('已复制结果', 'Copied result') : t('无法访问剪贴板', 'Clipboard unavailable'))
  }
  function perform(action) {
    if (!choice) return
    const quote = choice
    const button = $('#' + action)
    if (button.disabled) return
    button.disabled = true
    quote.show = action
    usePassage(
      action,
      quote,
      (item) => {
        if (choice !== quote || quote.show !== action || tools.hidden) return false
        $('#inlineResult').hidden = false
        $('#inlineStatus').textContent = item.status
        const output = $('#inlineText')
        output.hidden = !item.answer
        $('#saveActions').hidden = !item.answer || item.done === false
        output.value = item.answer || ''
        if (item.answer)
          output.style.height =
            Math.min(180, Math.max(68, Math.ceil(item.answer.length / 22) * 22 + 14)) + 'px'
        $('#asComment').onclick = () => choose(lastColor, output.value)
        reposition()
        return true
      },
    ).finally(() => {
      if (choice === quote) button.disabled = false
    })
  }
  $('#translate').onclick = () => perform('translate')
  $('#explain').onclick = () => perform('explain')
  function showSelection() {
    if (!pdf || selecting || $('dialog[open]') || surface.classList.contains('region'))
      return
    const sel = getSelection()
    const view = stack.viewAt(sel.anchorNode)
    if (
      !sel.rangeCount ||
      sel.isCollapsed ||
      !view?.layer ||
      !view.layer.contains(sel.anchorNode) ||
      !sel.toString().trim()
    )
      return
    if (!view.layer.contains(sel.focusNode))
      return tip(t('请在一页内选择文字。', 'Select text on one page.'))
    const box = (view.box || view.layer).getBoundingClientRect()
    const rects = cleanSelectionRects(
      Array.from(sel.getRangeAt(0).getClientRects())
        .filter(
          (r) =>
            r.width > 0.5 &&
            r.height > 0.5 &&
            r.right > box.left &&
            r.left < box.right &&
            r.bottom > box.top &&
            r.top < box.bottom,
        )
        .map((r) => [
          Math.max(0, r.left - box.left),
          Math.max(0, r.top - box.top),
          Math.min(box.width, r.right - box.left),
          Math.min(box.height, r.bottom - box.top),
        ]),
    )
    if (!rects.length) return
    paintSelection()
    closePopover()
    tip('')
    toolsDragged = false
    choice = proposal(view, rects, sel.toString(), 'highlight')
    anchor = sel.getRangeAt(0).getBoundingClientRect()
    tools.hidden = false
    reposition()
  }
  document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer)
    scheduleSelectionPaint()
    const sel = getSelection()
    if (!sel.rangeCount || sel.isCollapsed || !surface.contains(sel.anchorNode)) {
      clearSelectionVisual()
      if (
        !tools.hidden &&
        !tools.classList.contains('capture-mode') &&
        !tools.contains(document.activeElement) &&
        $('#inlineResult').hidden
      ) {
        dismiss()
      }
      return
    }
    if (!selecting && !choice && pdf && surface.contains(sel.anchorNode))
      selectionTimer = setTimeout(showSelection, 120)
  })
  document.addEventListener('pointerdown', (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      choice &&
      surface.contains(e.target) &&
      !getSelection().isCollapsed
    ) {
      return
    }
    if (!tools.contains(e.target)) {
      dismiss()
      if (!surface.contains(e.target)) clearSelectionVisual()
    }
    if (!markPopover.hidden && !markPopover.contains(e.target)) closePopover()
  })
  document.addEventListener('pointerup', () => {
    if (!selecting) return
    selecting = false
    clearTimeout(selectionTimer)
    const sel = getSelection()
    if (!sel.rangeCount || sel.isCollapsed || !sel.toString().trim()) {
      clearSelectionVisual()
      if (!tools.hidden && !tools.classList.contains('capture-mode') && $('#inlineResult').hidden)
        dismiss()
      return
    }
    selectionTimer = setTimeout(showSelection, 0)
  })
  const typingTarget = (el) =>
    el && (el.matches?.('input, textarea, select') || el.isContentEditable)
  document.addEventListener('keydown', (e) => {
    if (!$('dialog[open]') && e.key === 'Escape') {
      hideLinkPreview(true)
      clearSelectionVisual()
      dismiss()
      closePopover()
      getSelection().removeAllRanges()
      setRegion(false)
      stack.repaint()
      return
    }
    if (e.shiftKey && e.key.startsWith('Arrow')) dismiss()
    if (!pdf || $('#reader').hidden || $('dialog[open]') || typingTarget(e.target)) return
    if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey && surface.scrollWidth > surface.clientWidth) {
      spaceDown = true
      surface.classList.add('pan-ready')
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key === '=' || e.key === '+') {
        e.preventDefault()
        stack.resize(1.25)
      } else if (e.key === '-') {
        e.preventDefault()
        stack.resize(0.8)
      } else if (e.key === '0') {
        e.preventDefault()
        stack.resize(0)
      }
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        stack.back()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        stack.forward()
      }
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'r') {
      e.preventDefault()
      stack.rotate(90)
    }
  })
  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown = false
      if (!pan) surface.classList.remove('pan-ready')
    }
  })
  surface.addEventListener(
    'scroll',
    () => {
      hideLinkPreview(true)
      dismiss()
      closePopover()
    },
    { passive: true },
  )
  window.addEventListener('resize', () => {
    hideLinkPreview(true)
    dismiss()
    closePopover()
  })
  surface.onclick = (e) => {
    if (regionClick || $('dialog[open]')) return
    if (e.target.closest?.('a.pdf-link')) return
    if (!getSelection().isCollapsed || e.detail > 1 || surface.classList.contains('region')) return
    const view = stack.viewAt(e.target)
    if (!view?.overlay) return
    const hits = [...view.overlay.querySelectorAll('[data-key]')].filter((el) => {
      const b = el.getBoundingClientRect()
      // Underlines are only 2px tall; give them a comfortable click target.
      const pad = all.find((m) => m.key === el.dataset.key)?.type === 'underline' ? 6 : 0
      return (
        e.clientX >= b.left &&
        e.clientX <= b.right &&
        e.clientY >= b.top - pad &&
        e.clientY <= b.bottom + pad
      )
    })
    const hit = hits.find((el) => el.classList.contains('reader-note-mark')) || hits[0]
    const a = hit && all.find((a) => a.key === hit.dataset.key)
    // Clicking a highlight or underline interacts with its annotation card directly:
    // first click opens the card, a second click starts editing its comment.
    if (a) revealMark(a.key, true)
    else {
      focused = ''
      locateMark()
      stack.repaint()
    }
  }
  $('#region').onclick = () => {
    getSelection().removeAllRanges()
    closePopover()
    setRegion(!surface.classList.contains('region'))
  }
  function position(e, view) {
    const b = (view.box || view.layer).getBoundingClientRect()
    return [
      Math.min(b.width, Math.max(0, e.clientX - b.left)),
      Math.min(b.height, Math.max(0, e.clientY - b.top)),
    ]
  }
  function captureRegionPNG(view, box) {
    const canvas = view.canvas
    const vw = view.viewport?.width || view.box?.clientWidth || 1
    const vh = view.viewport?.height || view.box?.clientHeight || 1
    const scaleX = canvas.width / vw,
      scaleY = canvas.height / vh
    const sx = Math.max(0, Math.floor(box[0] * scaleX))
    const sy = Math.max(0, Math.floor(box[1] * scaleY))
    const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil((box[2] - box[0]) * scaleX)))
    const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil((box[3] - box[1]) * scaleY)))
    const maxDim = 1600
    const down = Math.min(1, maxDim / Math.max(sw, sh))
    const out = document.createElement('canvas')
    out.width = Math.max(1, Math.round(sw * down))
    out.height = Math.max(1, Math.round(sh * down))
    const ctx = out.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height)
    const dataUrl = out.toDataURL('image/png')
    const base64 = dataUrl.slice('data:image/png;base64,'.length)
    let boxedText = ''
    if (view.layer) {
      const pageRect = (view.box || view.layer).getBoundingClientRect()
      const parts = []
      for (const span of view.layer.querySelectorAll('span')) {
        const sr = span.getBoundingClientRect()
        const rx = sr.left - pageRect.left,
          ry = sr.top - pageRect.top,
          rx2 = sr.right - pageRect.left,
          ry2 = sr.bottom - pageRect.top
        if (rx2 > box[0] && rx < box[2] && ry2 > box[1] && ry < box[3] && span.textContent?.trim())
          parts.push(span.textContent.trim())
      }
      boxedText = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 3000)
    }
    return { dataUrl, base64, boxedText }
  }
  function explainCapturedRegion(view, box) {
    if (!view?.canvas || !active) return
    const { dataUrl, base64, boxedText } = captureRegionPNG(view, box)
    const pageRect = (view.box || view.layer).getBoundingClientRect()
    dismiss()
    closePopover()
    hideLinkPreview(true)
    const token = { key: active.key, page: view.number - 1, label: pageLabel(view.number), show: 'explainImage' }
    choice = token
    anchor = {
      left: pageRect.left + box[0],
      right: pageRect.left + box[2],
      top: pageRect.top + box[1],
      bottom: pageRect.top + box[3],
    }
    tools.classList.add('capture-mode')
    captureTitle.textContent = t(`截图解释 · p. ${token.label}`, `Explain area · p. ${token.label}`)
    captureClose.setAttribute('aria-label', t('关闭', 'Close'))
    captureHead.hidden = false
    regionThumb.src = dataUrl
    regionThumb.alt = captureTitle.textContent
    regionThumb.hidden = false
    $('#inlineResult').hidden = false
    $('#inlineText').hidden = true
    $('#saveActions').hidden = true
    $('#asComment').hidden = true
    tools.hidden = false
    reposition()
    usePassage(
      'explainImage',
      {
        key: active.key,
        page: view.number - 1,
        label: token.label,
        text: boxedText,
        image: base64,
        previewUrl: dataUrl,
      },
      (item) => {
        if (choice !== token || tools.hidden) return false
        $('#inlineResult').hidden = false
        $('#inlineStatus').textContent = item.status
        const output = $('#inlineText')
        output.hidden = !item.answer
        $('#saveActions').hidden = !item.answer || item.done === false
        $('#asComment').hidden = true
        output.value = item.answer || ''
        if (item.answer)
          output.style.height =
            Math.min(180, Math.max(68, Math.ceil(item.answer.length / 22) * 22 + 14)) + 'px'
        reposition()
        return true
      },
    )
  }
  surface.onpointerdown = (e) => {
    regionClick = false
    hideLinkPreview(true)
    if (e.target.closest?.('a.pdf-link')) return
    if (e.button === 1 || (e.button === 0 && spaceDown)) {
      e.preventDefault()
      pan = {
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: surface.scrollLeft,
        top: surface.scrollTop,
      }
      surface.setPointerCapture?.(e.pointerId)
      surface.classList.add('panning')
      return
    }
    const view = stack.viewAt(e.target)
    if (
      !surface.classList.contains('region') &&
      e.button === 0 &&
      view?.layer?.contains(e.target)
    )
      selecting = true
    if (surface.classList.contains('region') && e.button === 0 && view?.layer?.contains(e.target)) {
      view.layer.setPointerCapture(e.pointerId)
      origin = { view, start: position(e, view), pointer: e.pointerId }
    }
  }
  surface.onpointermove = (e) => {
    if (pan?.pointer === e.pointerId) {
      surface.scrollLeft = pan.left - (e.clientX - pan.x)
      surface.scrollTop = pan.top - (e.clientY - pan.y)
      return
    }
    if (origin?.pointer === e.pointerId) {
      const { view, start } = origin
      paint(view)
      highlight(view.overlay, rect(start, position(e, view)), '#47a9ef')
      return
    }
    // Plain-text citation hover fallback for PDFs without embedded Link annotations.
    if (
      pdf &&
      citationResolver &&
      !selecting &&
      !surface.classList.contains('region') &&
      getSelection().isCollapsed
    ) {
      if (e.target?.closest?.('a.pdf-link')) return
      if (e.target?.tagName === 'SPAN' && e.target.closest?.('.layer')) {
        const nums = parseCitationNumbers(e.target.textContent)
        if (nums.length) {
          const key = `${e.target.closest('.paper')?.dataset.page}:${nums.join(',')}`
          if (key === linkPreviewKey && !linkPreview.hidden) return
          clearTimeout(linkHideTimer)
          clearTimeout(linkHoverTimer)
          const span = e.target
          const doc = pdf
          const seq = ++linkPreviewSeq
          linkHoverTimer = setTimeout(async () => {
            if (seq !== linkPreviewSeq || doc !== pdf || !span.isConnected || !getSelection().isCollapsed)
              return
            const entries = await citationResolver.lookupRefs(nums)
            if (seq !== linkPreviewSeq || doc !== pdf || !entries.length || !span.isConnected) return
            linkPreviewKey = key
            showLinkPreview(entries, span.getBoundingClientRect())
          }, 240)
          return
        }
      }
      if (!linkPreview.hidden && !linkPreview.matches(':hover')) hideLinkPreview(false)
    }
  }
  surface.onpointerup = (e) => {
    if (pan?.pointer === e.pointerId) {
      pan = null
      surface.classList.remove('panning')
      if (!spaceDown) surface.classList.remove('pan-ready')
      regionClick = true
      return
    }
    if (origin?.pointer !== e.pointerId) return
    const { view, start } = origin
    regionClick = true
    const box = rect(start, position(e, view))
    origin = null
    paint(view)
    if (box[2] - box[0] <= 5 || box[3] - box[1] <= 5) return
    setRegion(false)
    explainCapturedRegion(view, box)
  }
  surface.onpointercancel = () => {
    selecting = false
    pan = null
    surface.classList.remove('panning', 'pan-ready')
    setRegion(false)
    stack.repaint()
  }
  $('#close').onclick = close
  $('#page').onchange = (e) => {
    const n = pdf ? pageNumber(e.target.value, labels, pdf.numPages) : null
    if (n !== null) stack.go(n)
    e.target.value = pdf ? pageLabel(page) : ''
  }
  $('#page').onblur = () => {
    $('#page').value = pdf ? pageLabel(page) : ''
  }
  $('#page').onkeydown = (e) => {
    if (e.key === 'Enter') e.target.blur()
  }
  $('#previous').onclick = () => stack.go(page - 1)
  $('#following').onclick = () => stack.go(page + 1)
  for (const [selector, factor] of [
    ['#smaller', 0.8],
    ['#fit', 0],
    ['#bigger', 1.25],
  ])
    $(selector).onclick = () => stack.resize(factor)
  bar.full.onclick = () => stack.fitPage()
  bar.rotate.onclick = () => stack.rotate(90)
  bar.spread.onclick = () => {
    const next = stack.getSpread() === 'single' ? 'odd' : 'single'
    stack.setSpread(next)
    syncSpreadButton()
    onSpreadChange?.(next)
  }
  bar.history.disabled = true
  bar.history.onclick = () => stack.back()
  bar.forward.disabled = true
  bar.forward.onclick = () => stack.forward()
  return {
    open,
    close,
    evict,
    clearCache,
    setCacheLimits,
    cacheStats,
    update,
    openPaletteEditor,
    extractSurroundingText,
    setRailWidth,
    rotate: (delta = 90) => stack.rotate(delta),
    getRotation: () => stack.getRotation(),
    getSpread: () => stack.getSpread(),
    setSpread(mode) {
      stack.setSpread(mode)
      syncSpreadButton()
    },
    setHideUnmatched(value) {
      hideUnmatched = Boolean(value)
      stack.repaint()
    },
  }
}
