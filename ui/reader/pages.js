// Keep the scroll track for the entire document, but only allocate canvases and
// text layers close to the viewport. A slot's lifetime is longer than its render.
import { t } from '../shared/locale.mjs'
import { resolveDestination, safeExternalURL } from './reader-nav.mjs'

export function pageStack(
  surface,
  { onPage, onHistory, onZoom, onRotate, openURL, onLinkHover, onLinkLeave, paint, report, createLayer },
) {
  let file,
    slots = [],
    base,
    scaleWidth = 0,
    zoom = 1,
    extraRotation = 0,
    spread = 'single',
    fitSlot,
    frame,
    resizeTimer,
    wheelTimer
  const live = new Set(),
    history = [],
    forwardHistory = []
  let current = 0,
    destination,
    jump

  const useSpread = () => spread !== 'single' && (surface.clientWidth || 0) >= 520
  function dimsOf(slot) {
    const raw = slot.base || base
    return extraRotation % 180 === 0 ? raw : { width: raw.height, height: raw.width }
  }
  function availableWidth() {
    const w = surface.clientWidth || 0
    return useSpread() ? Math.max(150, (w - 36) / 2) : Math.max(150, w - 20)
  }
  function notifyHistory() {
    onHistory?.(history.length > 0, forwardHistory.length > 0)
  }
  function at(y) {
    let left = 0,
      right = slots.length - 1
    while (left < right) {
      const mid = Math.ceil((left + right) / 2)
      if (slots[mid].box.offsetTop <= y) left = mid
      else right = mid - 1
    }
    return slots[left]
  }
  function anchor(offsetY = 12) {
    const s = at(surface.scrollTop + offsetY + 1)
    return {
      s,
      offsetY,
      fraction: (surface.scrollTop + offsetY - s.box.offsetTop) / Math.max(1, s.box.offsetHeight),
    }
  }
  function restore({ s, fraction, offsetY = 12 }) {
    surface.scrollTop = s.box.offsetTop - offsetY + fraction * s.box.offsetHeight
  }
  function size(slot) {
    const dims = dimsOf(slot)
    const scale = Math.min(5, (scaleWidth * zoom) / dims.width, 4500 / dims.width, 6000 / dims.height)
    slot.scale = scale
    slot.box.style.width = dims.width * scale + 'px'
    slot.box.style.height = dims.height * scale + 'px'
  }
  function clearStale(slot) {
    if (!slot.staleCanvas) return
    slot.staleCanvas.width = slot.staleCanvas.height = 0
    slot.staleCanvas.remove?.()
    slot.staleCanvas = null
  }
  function drop(slot) {
    clearStale(slot)
    const view = slot.view
    if (!view) return
    live.delete(slot)
    slot.view = null
    view.draw?.cancel()
    view.text?.cancel()
    slot.box.replaceChildren()
    if (view.canvas) view.canvas.width = view.canvas.height = 0
    view.page?.cleanup()
  }
  // Keep the old painted canvas scaled via CSS while re-rendering after zoom/resize so pages do not flash white.
  function invalidate(slot) {
    const view = slot.view
    if (!view) return
    live.delete(slot)
    slot.view = null
    view.draw?.cancel()
    view.text?.cancel()
    if (view.painted && view.canvas && view.canvas.parentElement === slot.box) {
      clearStale(slot)
      slot.staleCanvas = view.canvas
      view.layer?.remove()
      view.selectionLayer?.remove()
      view.overlay?.remove()
      view.links?.remove()
    } else {
      if (view.canvas) view.canvas.width = view.canvas.height = 0
      if (!slot.staleCanvas) slot.box.replaceChildren()
      else slot.box.replaceChildren(slot.staleCanvas)
    }
  }
  function clear() {
    cancelAnimationFrame(frame)
    frame = null
    clearTimeout(resizeTimer)
    clearTimeout(wheelTimer)
    for (const slot of slots) drop(slot)
    live.clear()
    slots = []
    file = null
    current = 0
    extraRotation = 0
    fitSlot = null
    history.length = 0
    forwardHistory.length = 0
    notifyHistory()
    destination = jump = null
    surface.classList?.remove('spread', 'spread-even')
    surface.replaceChildren()
  }
  function setCurrent(number) {
    if (current !== number) {
      current = number
      onPage(number)
    }
  }
  function flashDestination(slot, mark) {
    if (!slot?.box || !slot.view?.viewport) return
    slot.box.querySelectorAll('.link-jump-flash').forEach((el) => el.remove())
    let y = 24
    let left = 8
    if (Number.isFinite(mark?.topPdfY)) {
      const [vx, vy] = slot.view.viewport.convertToViewportPoint(
        Number.isFinite(mark?.leftPdfX) ? mark.leftPdfX : 0,
        mark.topPdfY,
      )
      if (Number.isFinite(vy)) y = Math.max(4, Math.min(slot.box.clientHeight - 28, vy - 4))
      if (Number.isFinite(mark?.leftPdfX) && Number.isFinite(vx) && vx > 12 && vx < slot.box.clientWidth - 80) {
        left = Math.max(8, vx - 8)
      }
    }
    const bar = document.createElement('div')
    bar.className = 'link-jump-flash'
    bar.style.top = y + 'px'
    bar.style.left = left + 'px'
    bar.style.right = '8px'
    slot.box.append(bar)
    setTimeout(() => bar.remove(), 2250)
  }
  function locate(slot, mark) {
    const target = mark?.position?.rects?.[0]
    let offset = 0
    const isLinkJump = Boolean(mark && !target && (mark.jumpFlash || Number.isFinite(mark.topPdfY)))
    if (target && target.length === 4 && slot.view?.viewport) {
      const r = slot.view.viewport.convertToViewportRectangle(target)
      offset = Math.max(0, Math.min(r[1], r[3]) - surface.clientHeight * 0.2)
    } else if (Number.isFinite(mark?.topPdfY) && slot.view?.viewport) {
      const [, y] = slot.view.viewport.convertToViewportPoint(0, mark.topPdfY)
      if (Number.isFinite(y)) offset = Math.max(0, y - 48)
    }
    if (isLinkJump) {
      if (slot.view?.painted && slot.view.viewport) flashDestination(slot, mark)
      else slot.pendingFlash = mark
    }
    surface.scrollTop = slot.box.offsetTop - 12 + offset
    // At low zoom the last several pages can share the same clamped scrollTop.
    jump = { top: surface.scrollTop, number: slot.number }
    setCurrent(slot.number)
  }
  function go(number, mark) {
    if (!slots.length) return
    const slot = slots[Math.min(slots.length, Math.max(1, Math.trunc(number) || 1)) - 1]
    if (current && (slot.number !== current || mark)) {
      const here = anchor()
      history.push({ ...here, number: current, left: surface.scrollLeft })
      if (history.length > 64) history.shift()
      forwardHistory.length = 0
      notifyHistory()
    }
    const wantsOffset = Boolean(mark?.position?.rects?.[0] || Number.isFinite(mark?.topPdfY) || mark?.jumpFlash)
    destination = wantsOffset && !slot.view?.viewport ? { slot, mark } : null
    locate(slot, mark)
    schedule()
  }
  function back() {
    const here = history.pop()
    if (!here) return
    forwardHistory.push({ ...anchor(), number: current, left: surface.scrollLeft })
    if (forwardHistory.length > 64) forwardHistory.shift()
    destination = null
    restore(here)
    surface.scrollLeft = here.left
    jump = { top: surface.scrollTop, number: here.number }
    setCurrent(here.number)
    notifyHistory()
    schedule()
  }
  function forward() {
    const next = forwardHistory.pop()
    if (!next) return
    history.push({ ...anchor(), number: current, left: surface.scrollLeft })
    if (history.length > 64) history.shift()
    destination = null
    restore(next)
    surface.scrollLeft = next.left
    jump = { top: surface.scrollTop, number: next.number }
    setCurrent(next.number)
    notifyHistory()
    schedule()
  }
  function linkBoxes(item, viewport) {
    const out = []
    if (Array.isArray(item.quadPoints) && item.quadPoints.length >= 8 && item.quadPoints.length % 8 === 0) {
      for (let i = 0; i < item.quadPoints.length; i += 8) {
        const xs = [item.quadPoints[i], item.quadPoints[i + 2], item.quadPoints[i + 4], item.quadPoints[i + 6]]
        const ys = [item.quadPoints[i + 1], item.quadPoints[i + 3], item.quadPoints[i + 5], item.quadPoints[i + 7]]
        if (!xs.every(Number.isFinite) || !ys.every(Number.isFinite)) continue
        const b = viewport.convertToViewportRectangle([
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ])
        out.push([Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])])
      }
    }
    if (!out.length && Array.isArray(item.rect) && item.rect.length === 4 && item.rect.every(Number.isFinite)) {
      const b = viewport.convertToViewportRectangle(item.rect)
      out.push([Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])])
    }
    return out.filter(([x1, y1, x2, y2]) => x2 - x1 >= 2 && y2 - y1 >= 2)
  }
  async function renderLinks(p, viewport, container, view, slot) {
    if (typeof p.getAnnotations !== 'function') return
    const items = await p.getAnnotations({ intent: 'display' }).catch(() => [])
    if (slot.view !== view || !Array.isArray(items) || !items.length) return
    const frag = document.createDocumentFragment()
    const internalEntries = []
    for (const item of items) {
      if (item?.subtype !== 'Link') continue
      const safeUrl = !item.dest && !item.action ? safeExternalURL(item.url || item.unsafeUrl) : ''
      const namedAction = typeof item.action === 'string' ? item.action : ''
      if (!item.dest && !namedAction && !safeUrl) continue
      const boxes = linkBoxes(item, viewport)
      for (const [x1, y1, x2, y2] of boxes) {
        const link = document.createElement('a')
        link.className = 'pdf-link'
        link.href = safeUrl || '#'
        Object.assign(link.style, {
          left: x1 + 'px',
          top: y1 + 'px',
          width: x2 - x1 + 'px',
          height: y2 - y1 + 'px',
        })
        if (safeUrl) {
          link.title = safeUrl
          link.setAttribute('aria-label', safeUrl)
          link.onclick = (e) => {
            e.preventDefault()
            e.stopPropagation()
            openURL?.(safeUrl)
          }
        } else if (item.dest) {
          const entry = { el: link, dest: item.dest, x1, y1, x2, y2 }
          internalEntries.push(entry)
          link.dataset.internal = '1'
          link.setAttribute('aria-label', t('跳转文内链接', 'Go to destination'))
          link.onclick = async (e) => {
            e.preventDefault()
            e.stopPropagation()
            onLinkLeave?.(true)
            if (slot.view !== view) return
            const target = await resolveDestination(file, item.dest)
            if (slot.view === view && target) go(target.pageNumber, { ...target, jumpFlash: true })
          }
          link.onpointerenter = () => {
            onLinkHover?.(entry, internalEntries, file)
          }
          link.onpointerleave = () => {
            onLinkLeave?.(false)
          }
        } else {
          link.setAttribute('aria-label', namedAction)
          link.onclick = (e) => {
            e.preventDefault()
            e.stopPropagation()
            if (namedAction === 'FirstPage') go(1)
            else if (namedAction === 'LastPage') go(file.numPages)
            else if (namedAction === 'PrevPage') go(slot.number - 1)
            else if (namedAction === 'NextPage') go(slot.number + 1)
            else if (namedAction === 'GoBack') back()
            else if (namedAction === 'GoForward') forward()
          }
        }
        frag.append(link)
      }
    }
    if (slot.view === view && frag.childNodes.length) container.append(frag)
  }
  async function render(slot) {
    const view = { number: slot.number, box: slot.box, busy: true, painted: false }
    let fitChanged = false
    slot.view = view
    live.add(slot)
    try {
      const p = await file.getPage(slot.number)
      if (slot.view !== view) return
      view.page = p
      // Mixed-size or rotated pages replace the first-page estimate as needed.
      if (!slot.base) {
        slot.base = p.getViewport({ scale: 1 })
        if (slot.base.width !== base.width || slot.base.height !== base.height) {
          const here = anchor()
          size(slot)
          restore(here)
          fitChanged = slot === fitSlot
        }
      }
      const rotation = ((p.rotate || 0) + extraRotation) % 360
      const viewport = p.getViewport({ scale: slot.scale, rotation })
      view.viewport = viewport
      slot.box.style.setProperty('--total-scale-factor', String(slot.scale * (p.userUnit || 1)))
      slot.box.style.setProperty('--scale-factor', String(slot.scale))
      const canvas = document.createElement('canvas'),
        layer = document.createElement('div'),
        selectionLayer = document.createElement('div'),
        overlay = document.createElement('div'),
        links = document.createElement('div')
      layer.className = 'layer'
      selectionLayer.className = 'selection-layer'
      overlay.className = 'overlay'
      links.className = 'linkLayer'
      Object.assign(view, { canvas, layer, selectionLayer, overlay, links })
      const ratio = Math.min(
        2,
        devicePixelRatio || 1,
        Math.sqrt(6000000 / Math.max(1, viewport.width * viewport.height)),
      )
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
      if (destination?.slot === slot) {
        locate(slot, destination.mark)
        destination = null
      }
      view.draw = p.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
      await view.draw.promise
      if (slot.view !== view) {
        canvas.width = canvas.height = 0
        return
      }
      view.painted = true
      clearStale(slot)
      slot.box.replaceChildren(canvas, layer, selectionLayer, overlay, links)
      paint(view)
      if (slot.pendingFlash) {
        flashDestination(slot, slot.pendingFlash)
        slot.pendingFlash = null
      }
      renderLinks(p, viewport, links, view, slot)
      view.text = createLayer({ textContentSource: p.streamTextContent(), container: layer, viewport })
      await view.text.render()
    } catch (e) {
      if (slot.view !== view) return
      if (!view.text) {
        clearStale(slot)
        const error = document.createElement('div')
        error.className = 'page-error'
        error.textContent =
          t(`第 ${slot.number} 页无法显示：`, `Cannot display page ${slot.number}: `) + e.message
        slot.box.replaceChildren(error)
      } else
        report(
          t(`第 ${slot.number} 页文字层无法加载：`, `Cannot load text layer on page ${slot.number}: `) +
            e.message,
        )
    } finally {
      if (slot.view === view) {
        view.busy = false
        if (fitChanged && slot === fitSlot) resize()
        schedule()
      }
    }
  }
  function update() {
    frame = null
    if (!slots.length || !surface.clientHeight) return
    const top = surface.scrollTop,
      bottom = top + surface.clientHeight
    const spreadActive = useSpread()
    let first = at(top + 12).number
    if (spreadActive) {
      while (first > 1 && slots[first - 2].box.offsetTop === slots[first - 1].box.offsetTop) first--
    }
    let last = at(bottom).number
    if (spreadActive) {
      while (last < slots.length && slots[last].box.offsetTop === slots[last - 1].box.offsetTop) last++
    }
    let visible = at(
      top + Math.min(surface.clientHeight * 0.35, slots[first - 1].box.offsetHeight * 0.6),
    ).number
    if (spreadActive) {
      while (visible > 1 && slots[visible - 2].box.offsetTop === slots[visible - 1].box.offsetTop)
        visible--
    }
    if (top > 0 && bottom >= surface.scrollHeight - 1) visible = slots.length
    if (jump && Math.abs(jump.top - top) > 1) jump = null
    setCurrent(jump?.number ?? visible)
    if (destination && (destination.slot.number < first || destination.slot.number > last))
      destination = null
    const margin = spreadActive ? 2 : 1
    for (const s of live) if (s.number < first - margin || s.number > last + margin) drop(s)
    // Also clean any off-screen stale canvases from a prior zoom.
    for (const s of slots)
      if (s.staleCanvas && (s.number < first - margin || s.number > last + margin)) clearStale(s)
    // Limit concurrent work so a fling through hundreds of pages stays responsive.
    const concurrency = spreadActive ? 3 : 2
    let budget = concurrency - Array.from(live).filter((s) => s.view.busy).length
    const queue = slots.slice(first - 1, last)
    queue.push(slots[last], slots[first - 2])
    if (spreadActive) queue.push(slots[last + 1], slots[first - 3])
    for (const s of queue) {
      if (budget <= 0) break
      if (s && !s.view) {
        budget--
        render(s)
      }
    }
  }
  function schedule() {
    if (!frame && slots.length) frame = requestAnimationFrame(update)
  }
  surface.addEventListener('scroll', schedule, { passive: true })
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) schedule()
  })

  function syncSpreadClasses() {
    const active = useSpread()
    surface.classList?.toggle('spread', active)
    surface.classList?.toggle('spread-even', active && spread === 'even')
  }

  function applyScale(nextWidth, nextZoom, { anchorPoint, defer = false, force = false } = {}) {
    if (!force && nextWidth === scaleWidth && nextZoom === zoom) return
    const prevZoom = zoom,
      prevWidth = scaleWidth
    const pointY = anchorPoint ? anchorPoint.y : 12
    const here = anchor(pointY)
    const prevLeft = surface.scrollLeft
    scaleWidth = nextWidth
    zoom = nextZoom
    for (const slot of [...live]) invalidate(slot)
    for (const slot of slots) size(slot)
    restore(here)
    if (anchorPoint && prevWidth > 0 && prevZoom > 0) {
      const ratio = (scaleWidth * zoom) / (prevWidth * prevZoom)
      surface.scrollLeft = Math.max(0, (prevLeft + anchorPoint.x) * ratio - anchorPoint.x)
    }
    onZoom?.(zoom)
    if (defer) {
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(schedule, 75)
    } else {
      clearTimeout(wheelTimer)
      schedule()
    }
  }

  function resize(factor = 1) {
    if (!slots.length || !surface.clientWidth) return
    syncSpreadClasses()
    const width = availableWidth()
    if (factor !== 1) fitSlot = null
    const dims = fitSlot && dimsOf(fitSlot)
    const next = dims
      ? Math.min(1, (Math.max(32, surface.clientHeight - 24) * dims.width) / (dims.height * width))
      : factor
        ? Math.min(6, Math.max(Math.min(0.4, zoom), zoom * factor))
        : 1
    if (factor === 0 || dims) surface.scrollLeft = 0
    applyScale(width, next)
  }

  function zoomBy(factor, clientX, clientY) {
    if (!slots.length || !surface.clientWidth) return
    fitSlot = null
    syncSpreadClasses()
    const width = availableWidth()
    const next = Math.min(6, Math.max(0.35, zoom * factor))
    let anchorPoint
    if (Number.isFinite(clientX) && Number.isFinite(clientY) && surface.getBoundingClientRect) {
      const rect = surface.getBoundingClientRect()
      anchorPoint = {
        x: Math.max(0, Math.min(surface.clientWidth, clientX - rect.left)),
        y: Math.max(0, Math.min(surface.clientHeight, clientY - rect.top)),
      }
    }
    applyScale(width, next, { anchorPoint, defer: true })
  }

  function rotate(delta = 90) {
    if (!slots.length) return extraRotation
    extraRotation = (((extraRotation + delta) % 360) + 360) % 360
    fitSlot = null
    const here = anchor()
    for (const slot of [...live]) drop(slot)
    for (const slot of slots) size(slot)
    restore(here)
    onRotate?.(extraRotation)
    schedule()
    return extraRotation
  }

  function setSpread(mode) {
    const next = ['odd', 'even'].includes(mode) ? mode : 'single'
    if (next === spread) return spread
    spread = next
    if (!slots.length) return spread
    fitSlot = null
    syncSpreadClasses()
    applyScale(availableWidth(), zoom, { force: true })
    return spread
  }

  // Smooth Ctrl+Wheel / trackpad pinch zoom.
  surface.addEventListener(
    'wheel',
    (e) => {
      if (!slots.length || !(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const factor = Math.max(0.8, Math.min(1.25, Math.exp(-e.deltaY * 0.0025)))
      zoomBy(factor, e.clientX, e.clientY)
    },
    { passive: false },
  )

  new ResizeObserver(() => {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      resize()
      schedule()
    }, 90)
  }).observe(surface)

  function mount(documentProxy, firstPage, number, mark, state = {}) {
    clear()
    file = documentProxy
    base = firstPage.getViewport({ scale: 1 })
    zoom = Number.isFinite(state.zoom) && state.zoom >= 0.35 && state.zoom <= 6 ? state.zoom : 1
    extraRotation = Number.isInteger(state.rotation) ? (((state.rotation % 360) + 360) % 360) : 0
    syncSpreadClasses()
    scaleWidth = availableWidth()
    const fragment = document.createDocumentFragment()
    slots = Array.from({ length: file.numPages }, (_, i) => {
      const box = document.createElement('div')
      box.className = 'paper'
      box.dataset.page = String(i + 1)
      box.setAttribute('aria-label', t(`第 ${i + 1} 页`, `Page ${i + 1}`))
      const slot = { box, number: i + 1 }
      size(slot)
      fragment.append(box)
      return slot
    })
    surface.append(fragment)
    onZoom?.(zoom)
    onRotate?.(extraRotation)
    if (!mark && Number.isFinite(state.scrollTop)) {
      surface.scrollTop = Math.max(0, state.scrollTop)
      surface.scrollLeft = Math.max(0, state.scrollLeft || 0)
      const clamped = Math.min(slots.length, Math.max(1, Math.trunc(number) || 1))
      jump = { top: surface.scrollTop, number: clamped }
      setCurrent(clamped)
      schedule()
    } else {
      surface.scrollLeft = 0
      go(number, mark)
    }
  }

  return {
    mount,
    go,
    back,
    forward,
    clear,
    resize,
    zoomBy,
    rotate,
    setSpread,
    getSpread: () => spread,
    getRotation: () => extraRotation,
    getZoom: () => zoom,
    fitPage() {
      if (!slots.length) return
      fitSlot = slots[Math.max(0, current - 1)]
      destination = null
      resize()
      locate(fitSlot)
      schedule()
    },
    repaint() {
      for (const s of live) if (s.view?.overlay) paint(s.view)
    },
    viewAt(node) {
      const element = node?.nodeType === 1 ? node : node?.parentElement
      const box = element?.closest('.paper')
      return slots[Number(box?.dataset.page) - 1]?.view
    },
  }
}
