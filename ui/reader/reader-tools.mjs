import { t } from '../shared/locale.mjs'

const paths = {
  back: 'M14 4l-6 6 6 6',
  rail: 'M2 4h16v12H2zM7 4v12',
  minus: 'M4 10h12',
  plus: 'M4 10h12M10 4v12',
  width: 'M2 4v12m16-12v12M4 10h12m-9-3-3 3 3 3m6-6 3 3-3 3',
  full: 'M7 2h6v16H7zM5 2H2v3m13-3h3v3M5 18H2v-3m13 3h3v-3',
  rotate: 'M15.5 6.5A6.5 6.5 0 1 0 16.5 11M15.5 2.5v4h-4',
  spread: 'M2 4h7v12H2zm9 0h7v12h-7z',
  listen: 'M3 11V9a7 7 0 0 1 14 0v2M3 10h3v6H4l-1-2zm14 0h-3v6h2l1-2z',
  history: 'M3 9h5M3 9l4-4M3 9l4 4m1-4h6a4 4 0 0 1 0 8h-3',
  forward: 'M17 9h-5m5 0-4-4m4 4-4 4m-1-4H6a4 4 0 0 0 0 8h3',
  up: 'M5 12l5-5 5 5',
  down: 'M5 8l5 5 5-5',
  highlight: 'M4 13l8-9 4 4-8 9H4zM9 8l4 4M2 18h16',
  underline: 'M5 14l5-11 5 11M7 10h6M3 18h14',
  note: 'M3 3h14v9l-5 5H3zM12 17v-5h5M6 7h7',
  region: 'M2 7V2h5m6 0h5v5m0 6v5h-5m-6 0H2v-5',
  files: 'M5 4h10l2 2v12H5zM3 15V2h10m-5 7h6m-6 3h6',
  paperChat: 'M3 4h14v9H8l-4 3v-3H3zM10 6.5v4m-2-2h4',
  type: 'M2 15l5-11 5 11M4 11h6m4-2h2q2 0 2 2v4m0-3h-3a1.5 1.5 0 1 0 0 3h3',
  find: 'M13 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0m-1 4 5 5',
  sidebar: 'M2 4h16v12H2zM13 4v12',
}

export function pageNumber(value, labels, total) {
  const input = value.trim()
  if (!input.startsWith('#')) {
    const i = labels?.indexOf(input) ?? -1
    if (i >= 0 && i < total) return i + 1
  }
  if (!/^#?\d+$/.test(input)) return null
  const n = Number(input.replace(/^#/, ''))
  return n >= 1 && n <= total ? n : null
}

// Merge fragmented rects on the same line (including wider LaTeX inter-sentence gaps, without
// bridging multi-column gutters) and normalize inter-line edges. When lineGap > 0, preserves a
// subtle hairline separation between consecutive lines for crisp live text selection.
export function cleanSelectionRects(raw, { lineGap = 0 } = {}) {
  const valid = raw
    .filter(([x, y, x2, y2]) => x2 - x > 1 && y2 - y > 1)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
  const lines = valid.map((r) => [...r])
  let merged = true
  while (merged) {
    merged = false
    lines.sort((a, b) => a[1] - b[1] || a[0] - b[0])
    for (let i = 0; i < lines.length; i++) {
      const a = lines[i]
      for (let j = i + 1; j < lines.length; j++) {
        const b = lines[j]
        const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
        const minH = Math.min(a[3] - a[1], b[3] - b[1])
        const maxGap = Math.max(6, minH * 0.95)
        if (overlap > minH * 0.55 && b[0] <= a[2] + maxGap && b[2] >= a[0] - maxGap) {
          a[0] = Math.min(a[0], b[0])
          a[1] = Math.min(a[1], b[1])
          a[2] = Math.max(a[2], b[2])
          a[3] = Math.max(a[3], b[3])
          lines.splice(j, 1)
          j--
          merged = true
        }
      }
    }
  }
  lines.sort((a, b) => a[1] - b[1] || a[0] - b[0])
  for (let i = 0; i < lines.length - 1; i++) {
    const cur = lines[i]
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]
      if (!(cur[0] < next[2] && next[0] < cur[2])) continue
      const curH = cur[3] - cur[1],
        nextH = next[3] - next[1],
        minH = Math.min(curH, nextH)
      const dist = next[1] - cur[3]
      if (lineGap > 0) {
        // Normalize every near-neighbor line pair to one constant hairline so annotation highlights and
        // live text selection share exactly the same line spacing.
        const gap = Math.min(lineGap, Math.max(1.2, minH * 0.14))
        if (dist < minH * 0.6 && -dist < minH * 0.45) {
          const mid = (cur[3] + next[1]) / 2
          cur[3] = Math.max(cur[1] + curH * 0.65, mid - gap / 2)
          next[1] = Math.min(next[3] - nextH * 0.65, mid + gap / 2)
        }
      } else if (dist < 0 && -dist < minH * 0.45) {
        const mid = (cur[3] + next[1]) / 2
        cur[3] = mid
        next[1] = mid
      }
      break
    }
  }
  return lines.filter(([x, y, x2, y2]) => x2 - x > 1 && y2 - y > 1)
}

export function selectionBandRects(raw) {
  return cleanSelectionRects(raw, { lineGap: 2 })
}

export function readerTools(controls) {
  const refs = []
  const get = (id) => controls.querySelector('#' + id)
  const railCount = get('railCount'),
    page = get('page'),
    pages = get('pages')
  function button(id, glyph, zh, en) {
    const el = get(id) || Object.assign(document.createElement('button'), { id, type: 'button' })
    refs.push([el, zh, en])
    if (glyph) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      const path = document.createElementNS(svg.namespaceURI, 'path')
      svg.setAttribute('viewBox', '0 0 20 20')
      svg.setAttribute('aria-hidden', 'true')
      path.setAttribute('d', paths[glyph])
      svg.append(path)
      el.replaceChildren(svg)
    }
    return el
  }
  function group(className, ...children) {
    const el = document.createElement('div')
    el.className = 'reader-tool-group ' + className
    el.append(...children)
    return el
  }
  function popup(id, anchor) {
    const panel = document.createElement('div')
    panel.id = id
    panel.className = 'reader-tool-popup'
    panel.setAttribute('popover', 'auto')
    controls.append(panel)
    anchor.setAttribute('popovertarget', id)
    panel.addEventListener('beforetoggle', (e) => {
      if (e.newState !== 'open') return
      const r = anchor.getBoundingClientRect()
      panel.style.top = `${r.bottom + 4}px`
      panel.style.left = '4px'
    })
    panel.addEventListener('toggle', (e) => {
      if (e.newState !== 'open') return
      const left = Math.min(
        anchor.getBoundingClientRect().right - panel.offsetWidth,
        innerWidth - panel.offsetWidth - 4,
      )
      panel.style.left = `${Math.max(4, left)}px`
    })
    return panel
  }
  const close = button('close', 'back', '返回条目', 'Back to item')
  const rail = button('showMarks', 'rail', '导航与标注侧栏', 'Navigation and annotations sidebar')
  rail.append(railCount)
  const minus = button('smaller', 'minus', '缩小 (Ctrl+-)', 'Zoom out (Ctrl+-)')
  const plus = button('bigger', 'plus', '放大 (Ctrl+=)', 'Zoom in (Ctrl+=)')
  const fit = button('fit', 'width', '适合宽度 (Ctrl+0)', 'Fit width (Ctrl+0)')
  const full = button('readerFitPage', 'full', '适合整页', 'Fit page')
  const spread = button('readerSpread', 'spread', '切换单页 / 双页', 'Toggle single / two-page spread')
  const rotate = button('readerRotate', 'rotate', '顺时针旋转 90° (R)', 'Rotate 90° clockwise (R)')
  const listenButton = button('readerListen', 'listen', '本地朗读', 'Read aloud locally')
  listenButton.disabled = true
  const history = button(
    'readerBackLocation',
    'history',
    '返回上一位置 (Alt+←)',
    'Back to previous position (Alt+Left)',
  )
  const forward = button(
    'readerForwardLocation',
    'forward',
    '前进到下一位置 (Alt+→)',
    'Forward to next position (Alt+Right)',
  )
  forward.disabled = true
  const up = button('previous', 'up', '上一页', 'Previous page')
  const down = button('following', 'down', '下一页', 'Next page')
  const highlight = button('readerHighlight', 'highlight', '高亮', 'Highlight')
  const underline = button('readerUnderline', 'underline', '下划线', 'Underline')
  const region = button('region', 'region', '框选截图解释', 'Capture area to explain')
  const color = button('readerColor', null, '标注颜色', 'Annotation color')
  const dot = document.createElement('span')
  dot.className = 'reader-color-dot'
  color.append(dot)
  const paperChat = button(
    'readerPaperChat',
    'paperChat',
    '发送本文上下文到阅读对话（含摘要与当前页正文）',
    'Send paper context to reading chat',
  )
  const versions = button('readerVersions', 'files', '切换 PDF 附件', 'Switch PDF attachment')
  const appearance = button('readerAppearance', 'type', '显示与页面设置', 'Display and page settings')
  const findButton = button('readerFind', 'find', '查找全文', 'Find in PDF')
  const inspector = button('readerInspector', 'sidebar', '条目详情侧栏', 'Item details sidebar')
  inspector.setAttribute('aria-controls', 'inspector')
  page.type = 'text'
  page.removeAttribute('min')
  page.autocomplete = 'off'
  page.spellcheck = false
  controls.classList.add('reader-toolbar')
  controls.setAttribute('role', 'group')
  const actions = group('reader-right', paperChat, versions, appearance, findButton, close, inspector)
  controls.replaceChildren(
    group(
      'reader-left',
      rail,
      minus,
      plus,
      fit,
      full,
      spread,
      rotate,
      listenButton,
      history,
      forward,
      up,
      down,
      page,
      pages,
    ),
    group('reader-center', highlight, underline, region, color),
    actions,
  )
  const palette = popup('readerColors', color),
    files = popup('readerPDFs', versions)
  function translate() {
    controls.setAttribute('aria-label', t('PDF 阅读工具', 'PDF reader tools'))
    page.setAttribute('aria-label', t('印刷页码或物理页', 'Printed label or physical page'))
    page.title = t(
      '输入印刷页码；输入 # 加页数可跳转物理页',
      'Enter a printed label, or # followed by a physical page number',
    )
    for (const [el, zh, en] of refs) {
      el.title = t(zh, en)
      el.setAttribute('aria-label', el.title)
    }
  }
  translate()
  document.addEventListener('languagechange', translate)
  return {
    full,
    fit,
    spread,
    rotate,
    history,
    forward,
    highlight,
    underline,
    region,
    color,
    dot,
    palette,
    versions,
    paperChat,
    files,
    appearance,
    findButton,
    listenButton,
    inspector,
    actions,
  }
}
