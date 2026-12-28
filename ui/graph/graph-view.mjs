// Experimental interactive Knowledge Graph view (zero external dependencies, pure SVG + force layout).
import { t } from '../shared/locale.mjs'

const palette = [
  '#4f8ff7',
  '#38b88a',
  '#f09a3e',
  '#c678dd',
  '#e06c75',
  '#56b6c2',
  '#e5c07b',
  '#98c379',
  '#61afef',
  '#d19a66',
  '#e86671',
  '#4ec9b0',
]

const edgeMeta = {
  ai: { zh: 'AI 脉络', en: 'AI Lineage', color: '#4f8ff7' },
  related: { zh: 'Zotero Related', en: 'Related', color: '#38b88a' },
  tag: { zh: '共同标签', en: 'Shared Tags', color: '#c678dd' },
  author: { zh: '共同作者', en: 'Co-authors', color: '#f09a3e' },
  collection: { zh: '同分类', en: 'Shared Folder', color: '#56b6c2' },
}

const aiTypeColor = {
  extends: '#4f8ff7',
  complements: '#38b88a',
  contrasts: '#e06c75',
  survey: '#c678dd',
  cites: '#e5c07b',
  related: '#56b6c2',
}

function el(parent, tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  parent?.append(node)
  return node
}

function svgEl(parent, tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v))
  }
  parent?.append(node)
  return node
}

function hashSeed(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

function computeGroupAnchors(groupNames, cx, cy, width, height) {
  const anchors = new Map()
  const count = groupNames.length
  if (!count) return anchors
  if (count === 1) {
    anchors.set(groupNames[0], { x: cx, y: cy })
    return anchors
  }
  const rx = Math.max(220, Math.min(width * 0.42, 165 + count * 38))
  const ry = Math.max(175, Math.min(height * 0.4, 130 + count * 30))
  groupNames.forEach((name, idx) => {
    const angle = -Math.PI / 2 + (idx / count) * Math.PI * 2
    anchors.set(name, {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry,
    })
  })
  return anchors
}

function runForceLayout(nodes, edges, width, height, groupMap = null) {
  const cx = width / 2
  const cy = height / 2
  const pos = new Map()
  const vel = new Map()
  const degree = new Map()
  for (const n of nodes) degree.set(n.id, 0)
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) || 0) + 1)
    degree.set(e.target, (degree.get(e.target) || 0) + 1)
  }

  const groupNames = []
  if (groupMap) {
    const counts = new Map()
    for (const n of nodes) {
      const g = groupMap.get(n.id)?.label
      if (g) counts.set(g, (counts.get(g) || 0) + 1)
    }
    for (const [name] of [...counts.entries()].sort((a, b) => b[1] - a[1])) groupNames.push(name)
  }
  const clustered = groupNames.length > 1
  const anchors = clustered ? computeGroupAnchors(groupNames, cx, cy, width, height) : null
  const radius = Math.min(width, height) * 0.34

  nodes.forEach((n, i) => {
    const gName = groupMap?.get(n.id)?.label
    const anchor = clustered && gName ? anchors.get(gName) : null
    if (anchor) {
      const angle = hashSeed(n.id + ':a') * Math.PI * 2
      const r = 34 + 62 * hashSeed(n.id + ':r')
      pos.set(n.id, { x: anchor.x + Math.cos(angle) * r, y: anchor.y + Math.sin(angle) * r })
    } else {
      const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2 + (hashSeed(n.id) - 0.5) * 0.35
      const r = radius * (0.45 + 0.55 * hashSeed(n.id + ':r'))
      pos.set(n.id, { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r })
    }
    vel.set(n.id, { vx: 0, vy: 0 })
  })

  const nCount = nodes.length
  if (nCount <= 1) return { pos, degree }

  const repulsion = Math.min(20000, Math.max(4800, 340000 / Math.sqrt(nCount)))
  const idealDist = Math.min(220, Math.max(110, 740 / Math.sqrt(nCount)))
  const ticks = nCount > 80 ? 120 : 180

  for (let iter = 0; iter < ticks; iter++) {
    const alpha = 1 - iter / ticks
    for (let i = 0; i < nCount; i++) {
      const a = nodes[i]
      const pa = pos.get(a.id)
      const va = vel.get(a.id)
      const ga = clustered ? groupMap?.get(a.id)?.label : ''
      for (let j = i + 1; j < nCount; j++) {
        const b = nodes[j]
        const pb = pos.get(b.id)
        const vb = vel.get(b.id)
        let dx = pa.x - pb.x
        let dy = pa.y - pb.y
        const d2 = dx * dx + dy * dy + 25
        const d = Math.sqrt(d2)
        const gb = clustered ? groupMap?.get(b.id)?.label : ''
        const rep = clustered && ga && gb && ga !== gb ? repulsion * 1.25 : repulsion * (clustered ? 0.72 : 1)
        const f = (rep / d2) * alpha
        dx = (dx / d) * f
        dy = (dy / d) * f
        va.vx += dx
        va.vy += dy
        vb.vx -= dx
        vb.vy -= dy
      }
    }
    for (const e of edges) {
      const pa = pos.get(e.source)
      const pb = pos.get(e.target)
      if (!pa || !pb) continue
      const dx = pb.x - pa.x
      const dy = pb.y - pa.y
      const d = Math.sqrt(dx * dx + dy * dy) || 1
      const sameGroup = clustered && groupMap?.get(e.source)?.label === groupMap?.get(e.target)?.label
      const targetLen = e.kind === 'ai' ? idealDist * 0.95 : idealDist * 1.15
      const baseStrength = e.kind === 'ai' ? 0.055 : e.kind === 'related' ? 0.045 : 0.02
      const strength = baseStrength * (clustered && !sameGroup ? 0.35 : 1) * alpha
      const f = (d - targetLen) * strength
      const fx = (dx / d) * f
      const fy = (dy / d) * f
      const va = vel.get(e.source)
      const vb = vel.get(e.target)
      va.vx += fx
      va.vy += fy
      vb.vx -= fx
      vb.vy -= fy
    }
    for (const n of nodes) {
      const p = pos.get(n.id)
      const v = vel.get(n.id)
      const gName = clustered ? groupMap?.get(n.id)?.label : ''
      const anchor = gName ? anchors?.get(gName) : null
      if (anchor) {
        v.vx += (anchor.x - p.x) * 0.068 * alpha
        v.vy += (anchor.y - p.y) * 0.068 * alpha
      } else {
        v.vx += (cx - p.x) * 0.014 * alpha
        v.vy += (cy - p.y) * 0.014 * alpha
      }
      v.vx *= 0.82
      v.vy *= 0.82
      p.x += Math.max(-24, Math.min(24, v.vx))
      p.y += Math.max(-24, Math.min(24, v.vy))
    }
  }
  return { pos, degree }
}

export function createGraphView({ container, call, report, onClose, onOpenItem, onOpenPdf }) {
  let state = null
  let selectedId = ''
  let hoveredId = ''
  let groupMode = 'auto' // 'auto' | 'folder' | 'tag' | 'year' | 'cluster'
  let activeGroup = ''
  let searchTerm = ''
  let busy = false
  let noticeText = ''
  const enabledKinds = new Set(['ai', 'related', 'tag', 'author', 'collection'])
  let transform = { x: 0, y: 0, k: 1 }
  let positions = new Map()
  let degrees = new Map()
  let scopeArgs = null

  function allEdges() {
    if (!state) return []
    const base = state.edges || []
    const aiEdges = state.ai?.edges || []
    return [...aiEdges, ...base]
  }

  function visibleEdges() {
    return allEdges().filter((e) => enabledKinds.has(e.kind))
  }

  function effectiveMode(nodes = []) {
    if (groupMode !== 'auto') {
      if (groupMode === 'cluster' && !state?.ai?.clusters?.length) return 'folder'
      return groupMode
    }
    if (state?.ai?.clusters?.length) return 'cluster'
    const distinctFolders = new Set(nodes.flatMap((n) => n.collectionNames || []))
    return distinctFolders.size > 1 ? 'folder' : 'tag'
  }

  function nodeColorMap(nodes) {
    const map = new Map()
    const countByGroup = new Map()
    const colorByGroup = new Map()
    const mode = effectiveMode(nodes)

    if (mode === 'cluster' && state?.ai?.clusters?.length) {
      const clusterByNode = new Map()
      state.ai.clusters.forEach((c, idx) => {
        const color = c.color || palette[idx % palette.length]
        colorByGroup.set(c.label, color)
        for (const id of c.items || []) clusterByNode.set(id, { label: c.label, color })
      })
      const unclustered = t('未归类', 'Unclustered')
      for (const n of nodes) {
        const hit = clusterByNode.get(n.id)
        const label = hit?.label || unclustered
        const color = hit?.color || '#8c92a4'
        colorByGroup.set(label, color)
        map.set(n.id, { color, label, members: [label] })
        countByGroup.set(label, (countByGroup.get(label) || 0) + 1)
      }
    } else if (mode === 'folder') {
      const unfiled = t('未归入文件夹', 'Unfiled')
      // Rank folders by frequency so multi-folder papers color cleanly and legend lists largest first.
      const freq = new Map()
      for (const n of nodes) {
        const folders = n.collectionNames?.length ? [...new Set(n.collectionNames)] : [unfiled]
        for (const f of folders) freq.set(f, (freq.get(f) || 0) + 1)
      }
      const ordered = [...freq.keys()].sort((a, b) => {
        if (a === unfiled) return 1
        if (b === unfiled) return -1
        return (freq.get(b) || 0) - (freq.get(a) || 0) || a.localeCompare(b)
      })
      ordered.forEach((f, idx) => colorByGroup.set(f, f === unfiled ? '#8c92a4' : palette[idx % palette.length]))
      for (const n of nodes) {
        const folders = n.collectionNames?.length ? [...new Set(n.collectionNames)] : [unfiled]
        const primary = folders[0]
        map.set(n.id, { color: colorByGroup.get(primary) || '#8c92a4', label: primary, members: folders })
        for (const f of folders) countByGroup.set(f, (countByGroup.get(f) || 0) + 1)
      }
    } else if (mode === 'tag') {
      const untagged = t('无标签', 'Untagged')
      const freq = new Map()
      for (const n of nodes) {
        const tags = n.tags?.length ? [...new Set(n.tags.map((x) => x.trim()).filter(Boolean))] : [untagged]
        for (const tg of tags) freq.set(tg, (freq.get(tg) || 0) + 1)
      }
      const ordered = [...freq.keys()].sort((a, b) => {
        if (a === untagged) return 1
        if (b === untagged) return -1
        return (freq.get(b) || 0) - (freq.get(a) || 0) || a.localeCompare(b)
      })
      ordered.forEach((tg, idx) => colorByGroup.set(tg, tg === untagged ? '#8c92a4' : palette[idx % palette.length]))
      for (const n of nodes) {
        const tags = n.tags?.length ? [...new Set(n.tags.map((x) => x.trim()).filter(Boolean))] : [untagged]
        const primary = tags[0]
        map.set(n.id, { color: colorByGroup.get(primary) || '#8c92a4', label: primary, members: tags })
        for (const tg of tags) countByGroup.set(tg, (countByGroup.get(tg) || 0) + 1)
      }
    } else {
      // By publication year
      const noYear = t('未知年份', 'No year')
      const years = [...new Set(nodes.map((n) => n.year).filter(Boolean))].sort()
      years.forEach((y, i) => {
        const hue = Math.round(215 - (i / Math.max(1, years.length - 1)) * 165)
        colorByGroup.set(y, `hsl(${hue}, 68%, 58%)`)
      })
      colorByGroup.set(noYear, '#8c92a4')
      for (const n of nodes) {
        const label = n.year || noYear
        map.set(n.id, { color: colorByGroup.get(label) || '#8c92a4', label, members: [label] })
        countByGroup.set(label, (countByGroup.get(label) || 0) + 1)
      }
    }

    const legend = [...countByGroup.entries()]
      .sort((a, b) => (mode === 'year' ? b[0].localeCompare(a[0]) : b[1] - a[1] || a[0].localeCompare(b[0])))
      .slice(0, 14)
      .map(([label, count]) => ({ label, count, color: colorByGroup.get(label) || '#8c92a4' }))

    return { map, legend, mode }
  }

  function layoutGraph() {
    if (!state) return
    const width = Math.max(680, container.clientWidth - 320)
    const height = Math.max(480, container.clientHeight - 114)
    const edges = visibleEdges()
    const { map, mode } = nodeColorMap(state.nodes)
    const clusterMap = mode === 'year' ? null : map
    const { pos, degree } = runForceLayout(state.nodes, edges, width, height, clusterMap)
    positions = pos
    degrees = degree
    fitView(width, height)
  }

  function fitView(width, height) {
    if (!state?.nodes?.length) {
      transform = { x: 0, y: 0, k: 1 }
      return
    }
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity
    for (const p of positions.values()) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
    const pad = 120
    const spanX = Math.max(220, maxX - minX + pad * 2)
    const spanY = Math.max(200, maxY - minY + pad * 2)
    const k = Math.max(0.32, Math.min(1.18, Math.min(width / spanX, height / spanY)))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    transform = { x: width / 2 - cx * k, y: height / 2 - cy * k, k }
  }

  function render() {
    container.replaceChildren()
    if (!state) {
      const loading = el(container, 'div', 'kg-empty', t('正在构建论文知识图谱…', 'Building paper knowledge graph…'))
      loading.setAttribute('role', 'status')
      return
    }

    const { map: colorMap, legend, mode: activeMode } = nodeColorMap(state.nodes)
    if (activeGroup && !legend.some((g) => g.label === activeGroup)) activeGroup = ''

    // 1. Header toolbar
    const head = el(container, 'div', 'kg-head')
    const left = el(head, 'div', 'kg-head-left')
    const backBtn = el(left, 'button', 'kg-btn', t('← 返回文库', '← Library'))
    backBtn.type = 'button'
    backBtn.onclick = () => onClose?.()

    const titleWrap = el(left, 'div', 'kg-title-wrap')
    el(titleWrap, 'strong', 'kg-title', state.scopeName || t('我的文库', 'My Library'))
    el(
      titleWrap,
      'span',
      'kg-badge',
      t(`${state.nodes.length} 篇论文 · 实验功能`, `${state.nodes.length} papers · Experimental`),
    )

    const right = el(head, 'div', 'kg-head-right')
    const searchInput = el(right, 'input', 'kg-search')
    searchInput.type = 'search'
    searchInput.placeholder = t('筛选节点…', 'Filter nodes…')
    searchInput.value = searchTerm
    searchInput.oninput = () => {
      searchTerm = searchInput.value.trim().toLowerCase()
      paintCanvas()
    }

    const modeTabs = el(right, 'div', 'kg-segmented')
    modeTabs.setAttribute('role', 'group')
    modeTabs.setAttribute('aria-label', t('分类维度', 'Group papers by'))
    const modes = [
      ['folder', t('按文件夹', 'By Folder')],
      ['tag', t('按标签', 'By Tag')],
      ['year', t('按年份', 'By Year')],
    ]
    if (state.ai?.clusters?.length) modes.unshift(['cluster', t('AI 聚类', 'AI Clusters')])
    for (const [id, label] of modes) {
      const btn = el(modeTabs, 'button', `kg-seg-btn${activeMode === id ? ' is-active' : ''}`, label)
      btn.type = 'button'
      btn.dataset.groupMode = id
      btn.setAttribute('aria-pressed', String(activeMode === id))
      btn.onclick = () => {
        if (activeMode === id) return
        groupMode = id
        activeGroup = ''
        layoutGraph()
        render()
      }
    }

    const aiBtn = el(
      right,
      'button',
      'kg-btn is-accent',
      busy ? t('AI 分析中…', 'Analyzing…') : t('AI 分析脉络', 'Analyze with AI'),
    )
    aiBtn.type = 'button'
    aiBtn.disabled = busy || state.nodes.length < 2
    aiBtn.title = state.hasApi
      ? t(`使用直连 API (${state.apiModel || '已配置'}) 分析论文关系`, `Analyze via Direct API (${state.apiModel || 'configured'})`)
      : t('需先在「设置 → 对话与模型」配置直连 API，或点右侧「交给 GPT 分析」', 'Configure Direct API in Chat settings, or use “Ask GPT / Chat”')
    aiBtn.onclick = () => runAiAnalysis()

    const chatBtn = el(right, 'button', 'kg-btn', t('交给 GPT / 对话分析', 'Ask GPT / Chat'))
    chatBtn.type = 'button'
    chatBtn.disabled = busy || state.nodes.length < 2
    chatBtn.title = t(
      '把当前范围发给 Orca 阅读对话（GPT / Codex / Claude），通过 zotero-local 技能深度分析并写回图谱',
      'Send this scope to your Orca reading chat so GPT/agent analyzes with zotero-local and saves back here',
    )
    chatBtn.onclick = () => sendToChat()

    const refreshBtn = el(right, 'button', 'kg-btn', t('刷新', 'Refresh'))
    refreshBtn.type = 'button'
    refreshBtn.disabled = busy
    refreshBtn.onclick = () => load(scopeArgs, { keepLayout: false })

    // 2. Filter bar
    const subbar = el(container, 'div', 'kg-subbar')
    if (noticeText) {
      const bar = el(container, 'div', 'kg-notice', noticeText)
      bar.setAttribute('role', 'status')
    }
    const filterGroup = el(subbar, 'div', 'kg-filters')
    const counts = { ai: 0, related: 0, tag: 0, author: 0, collection: 0 }
    for (const e of allEdges()) if (Object.hasOwn(counts, e.kind)) counts[e.kind]++

    for (const kind of ['ai', 'related', 'tag', 'author', 'collection']) {
      if (kind === 'ai' && !counts.ai) continue
      const pill = el(filterGroup, 'button', `kg-filter${enabledKinds.has(kind) ? ' is-on' : ''}`)
      pill.type = 'button'
      const dot = el(pill, 'span', 'kg-dot')
      dot.style.background = edgeMeta[kind].color
      el(pill, 'span', '', `${t(edgeMeta[kind].zh, edgeMeta[kind].en)} (${counts[kind]})`)
      pill.onclick = () => {
        if (enabledKinds.has(kind)) enabledKinds.delete(kind)
        else enabledKinds.add(kind)
        render()
      }
    }

    const metaRight = el(subbar, 'div', 'kg-subbar-right')
    if (state.ai) {
      el(
        metaRight,
        'span',
        'kg-ai-tag',
        t(
          `AI 图谱已载入 · ${state.ai.generatedBy || 'AI'}`,
          `AI graph loaded · ${state.ai.generatedBy || 'AI'}`,
        ),
      )
      const clearAiBtn = el(metaRight, 'button', 'kg-link-btn', t('清除 AI 层', 'Clear AI'))
      clearAiBtn.type = 'button'
      clearAiBtn.onclick = () => clearAi()
    }
    const zoomIn = el(metaRight, 'button', 'kg-mini-btn', '+')
    zoomIn.type = 'button'
    zoomIn.title = t('放大', 'Zoom in')
    zoomIn.onclick = () => zoomBy(1.22)
    const zoomOut = el(metaRight, 'button', 'kg-mini-btn', '−')
    zoomOut.type = 'button'
    zoomOut.title = t('缩小', 'Zoom out')
    zoomOut.onclick = () => zoomBy(1 / 1.22)
    const resetZoom = el(metaRight, 'button', 'kg-mini-btn', t('适配', 'Fit'))
    resetZoom.type = 'button'
    resetZoom.onclick = () => {
      const box = stage.getBoundingClientRect()
      fitView(box.width || 680, box.height || 480)
      applyTransform()
    }

    // 3. Body: SVG canvas + inspector sidebar
    const body = el(container, 'div', 'kg-body')
    const stage = el(body, 'div', 'kg-stage')
    const side = el(body, 'aside', 'kg-side')

    if (!state.nodes.length) {
      el(stage, 'div', 'kg-empty', t('当前分类暂无文献，请切换到包含论文的分类或文库。', 'No papers in this scope yet.'))
      renderSide(side)
      return
    }

    const svg = svgEl(stage, 'svg', { class: 'kg-svg', width: '100%', height: '100%' })
    const defs = svgEl(svg, 'defs')
    for (const [type, color] of Object.entries(aiTypeColor)) {
      const marker = svgEl(defs, 'marker', {
        id: `kg-arrow-${type}`,
        viewBox: '0 0 10 10',
        refX: '9',
        refY: '5',
        markerWidth: '6',
        markerHeight: '6',
        orient: 'auto-start-reverse',
      })
      svgEl(marker, 'path', { d: 'M 1 2 L 9 5 L 1 8 z', fill: color })
    }
    const viewport = svgEl(svg, 'g', { class: 'kg-viewport' })
    const groupLayer = svgEl(viewport, 'g', { class: 'kg-groups' })
    const edgeLayer = svgEl(viewport, 'g', { class: 'kg-edges' })
    const labelLayer = svgEl(viewport, 'g', { class: 'kg-edge-labels' })
    const nodeLayer = svgEl(viewport, 'g', { class: 'kg-nodes' })

    // Interactive group filter legend at bottom-left
    if (legend.length) {
      const leg = el(stage, 'div', 'kg-legend')
      if (activeGroup) {
        const allChip = el(leg, 'button', 'kg-legend-btn', t(`全部 (${state.nodes.length})`, `All (${state.nodes.length})`))
        allChip.type = 'button'
        allChip.onclick = () => {
          activeGroup = ''
          render()
        }
      }
      for (const item of legend) {
        const chip = el(leg, 'button', `kg-legend-btn${activeGroup === item.label ? ' is-active' : ''}`)
        chip.type = 'button'
        chip.dataset.group = item.label
        const dot = el(chip, 'i', 'kg-dot')
        dot.style.background = item.color
        el(chip, 'span', '', `${item.label} (${item.count})`)
        chip.onclick = () => {
          activeGroup = activeGroup === item.label ? '' : item.label
          render()
        }
      }
    }

    function applyTransform() {
      viewport.setAttribute('transform', `translate(${transform.x},${transform.y}) scale(${transform.k})`)
    }

    function zoomBy(factor) {
      const rect = stage.getBoundingClientRect()
      const cx = (rect.width || 680) / 2
      const cy = (rect.height || 480) / 2
      const nextK = Math.max(0.22, Math.min(3, transform.k * factor))
      const ratio = nextK / transform.k
      transform = {
        x: cx - (cx - transform.x) * ratio,
        y: cy - (cy - transform.y) * ratio,
        k: nextK,
      }
      applyTransform()
    }

    let panning = null
    svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.kg-node')) return
      panning = { x: e.clientX - transform.x, y: e.clientY - transform.y }
      svg.setPointerCapture?.(e.pointerId)
    })
    svg.addEventListener('pointermove', (e) => {
      if (!panning) return
      transform.x = e.clientX - panning.x
      transform.y = e.clientY - panning.y
      applyTransform()
    })
    const endPan = () => {
      panning = null
    }
    svg.addEventListener('pointerup', endPan)
    svg.addEventListener('pointercancel', endPan)
    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const rect = svg.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
        const nextK = Math.max(0.22, Math.min(3, transform.k * factor))
        const ratio = nextK / transform.k
        transform = {
          x: mx - (mx - transform.x) * ratio,
          y: my - (my - transform.y) * ratio,
          k: nextK,
        }
        applyTransform()
      },
      { passive: false },
    )

    function nodeInActiveGroup(n) {
      if (!activeGroup) return true
      const info = colorMap.get(n.id)
      return info?.label === activeGroup || Boolean(info?.members?.includes(activeGroup))
    }

    function paintCanvas() {
      groupLayer.replaceChildren()
      edgeLayer.replaceChildren()
      labelLayer.replaceChildren()
      nodeLayer.replaceChildren()

      const edges = visibleEdges()
      const focusId = hoveredId || selectedId
      const neighbors = new Set()
      if (focusId) {
        neighbors.add(focusId)
        for (const e of edges) {
          if (e.source === focusId) neighbors.add(e.target)
          if (e.target === focusId) neighbors.add(e.source)
        }
      }
      const matchesSearch = (n) =>
        !searchTerm ||
        n.title.toLowerCase().includes(searchTerm) ||
        n.authors.toLowerCase().includes(searchTerm) ||
        n.year.includes(searchTerm) ||
        n.tags.some((tg) => tg.toLowerCase().includes(searchTerm)) ||
        (n.collectionNames || []).some((c) => c.toLowerCase().includes(searchTerm))

      // Subtle cluster halos & headers for folder / tag / AI cluster modes when >= 2 groups exist
      if (activeMode !== 'year' && legend.length > 1) {
        const groupedCoords = new Map()
        for (const n of state.nodes) {
          const p = positions.get(n.id)
          const g = colorMap.get(n.id)
          if (!p || !g) continue
          if (!groupedCoords.has(g.label)) groupedCoords.set(g.label, { color: g.color, pts: [] })
          groupedCoords.get(g.label).pts.push(p)
        }
        for (const [label, info] of groupedCoords) {
          if (!info.pts.length) continue
          let sumX = 0,
            sumY = 0
          for (const pt of info.pts) {
            sumX += pt.x
            sumY += pt.y
          }
          const gx = sumX / info.pts.length
          const gy = sumY / info.pts.length
          let maxDist = 42
          for (const pt of info.pts) {
            const d = Math.hypot(pt.x - gx, pt.y - gy) + 34
            if (d > maxDist) maxDist = d
          }
          const dimmed = Boolean(activeGroup && activeGroup !== label)
          const grp = svgEl(groupLayer, 'g', { class: `kg-cluster${dimmed ? ' is-dim' : ''}` })
          svgEl(grp, 'circle', {
            cx: gx,
            cy: gy,
            r: Math.min(260, maxDist),
            fill: info.color,
            'fill-opacity': activeGroup === label ? 0.1 : 0.055,
            stroke: info.color,
            'stroke-opacity': activeGroup === label ? 0.45 : 0.2,
            'stroke-dasharray': '5 4',
            'stroke-width': 1.2,
          })
          const cap = svgEl(grp, 'text', {
            x: gx,
            y: gy - Math.min(260, maxDist) - 8,
            'text-anchor': 'middle',
            class: 'kg-cluster-label',
            fill: info.color,
          })
          cap.textContent = `${label} (${info.pts.length})`
        }
      }

      const byId = new Map(state.nodes.map((x) => [x.id, x]))
      for (const e of edges) {
        const pa = positions.get(e.source)
        const pb = positions.get(e.target)
        const na = byId.get(e.source)
        const nb = byId.get(e.target)
        if (!pa || !pb || !na || !nb) continue
        const groupMatch = !activeGroup || (nodeInActiveGroup(na) && nodeInActiveGroup(nb))
        const active = (!focusId || e.source === focusId || e.target === focusId) && groupMatch
        const dx = pb.x - pa.x
        const dy = pb.y - pa.y
        const d = Math.sqrt(dx * dx + dy * dy) || 1
        const rB = nodeRadius(e.target) + (e.directed ? 7 : 2)
        const rA = nodeRadius(e.source) + 2
        const x1 = pa.x + (dx / d) * rA
        const y1 = pa.y + (dy / d) * rA
        const x2 = pb.x - (dx / d) * rB
        const y2 = pb.y - (dy / d) * rB
        const color = e.kind === 'ai' ? aiTypeColor[e.type] || '#4f8ff7' : edgeMeta[e.kind]?.color || '#888'
        const line = svgEl(edgeLayer, 'line', {
          x1,
          y1,
          x2,
          y2,
          stroke: color,
          'stroke-width': e.kind === 'ai' ? 2 : e.kind === 'related' ? 1.8 : 1.15,
          'stroke-dasharray': e.kind === 'ai' && e.type === 'contrasts' ? '5 3' : e.kind === 'collection' ? '3 3' : null,
          'stroke-opacity': active ? (e.kind === 'ai' || e.kind === 'related' ? 0.85 : 0.45) : 0.08,
          'marker-end': e.kind === 'ai' && e.directed ? `url(#kg-arrow-${e.type || 'related'})` : null,
        })
        if (e.label || e.reason) {
          const ttl = svgEl(line, 'title')
          ttl.textContent = e.reason ? `${e.label}: ${e.reason}` : e.label
        }
        if (e.kind === 'ai' && active && (focusId || edges.length <= 45)) {
          const lbl = svgEl(labelLayer, 'text', {
            x: (x1 + x2) / 2,
            y: (y1 + y2) / 2 - 4,
            class: 'kg-edge-label',
            'text-anchor': 'middle',
          })
          lbl.textContent = e.label
        }
      }

      for (const n of state.nodes) {
        const p = positions.get(n.id)
        if (!p) continue
        const r = nodeRadius(n.id)
        const cInfo = colorMap.get(n.id) || { color: '#4f8ff7', label: '' }
        const matched = matchesSearch(n) && nodeInActiveGroup(n)
        const active = (!focusId || neighbors.has(n.id)) && matched
        const g = svgEl(nodeLayer, 'g', {
          class: `kg-node${n.id === selectedId ? ' is-selected' : ''}${active ? '' : ' is-dim'}`,
          transform: `translate(${p.x},${p.y})`,
        })
        svgEl(g, 'circle', {
          r,
          fill: cInfo.color,
          stroke: n.id === selectedId ? 'var(--ink)' : 'var(--bg)',
          'stroke-width': n.id === selectedId ? 2.8 : 1.8,
        })
        const shortTitle = n.title.length > 26 ? n.title.slice(0, 25) + '…' : n.title
        const txt = svgEl(g, 'text', {
          y: r + 13,
          'text-anchor': 'middle',
          class: 'kg-node-label',
        })
        txt.textContent = n.year ? `${shortTitle} (${n.year})` : shortTitle
        const ttl = svgEl(g, 'title')
        const folderNote = n.collectionNames?.length ? `\n[${n.collectionNames.join(', ')}]` : ''
        ttl.textContent = `${n.title}${n.year ? ` (${n.year})` : ''}\n${n.authors}${folderNote}`

        let dragging = null
        let moved = false
        g.addEventListener('pointerdown', (e) => {
          e.stopPropagation()
          dragging = { startX: e.clientX, startY: e.clientY, origX: p.x, origY: p.y }
          moved = false
          g.setPointerCapture?.(e.pointerId)
        })
        g.addEventListener('pointermove', (e) => {
          if (!dragging) return
          const dx = (e.clientX - dragging.startX) / transform.k
          const dy = (e.clientY - dragging.startY) / transform.k
          if (Math.abs(dx) + Math.abs(dy) > 3) moved = true
          if (!moved) return
          p.x = dragging.origX + dx
          p.y = dragging.origY + dy
          paintCanvas()
        })
        g.addEventListener('pointerup', (e) => {
          if (!dragging) return
          dragging = null
          if (!moved) {
            selectedId = n.id
            paintCanvas()
            renderSide(side)
          }
          e.stopPropagation()
        })
        g.addEventListener('mouseenter', () => {
          if (hoveredId !== n.id) {
            hoveredId = n.id
            paintCanvas()
          }
        })
        g.addEventListener('mouseleave', () => {
          if (hoveredId === n.id) {
            hoveredId = ''
            paintCanvas()
          }
        })
      }
      applyTransform()
    }

    function nodeRadius(id) {
      const deg = degrees.get(id) || 0
      return Math.min(18, 7 + Math.sqrt(deg) * 2.4)
    }

    paintCanvas()
    renderSide(side)
  }

  function renderSide(side) {
    side.replaceChildren()
    const node = state?.nodes?.find((n) => n.id === selectedId) || null
    if (node) {
      const card = el(side, 'div', 'kg-card')
      el(card, 'h4', 'kg-card-title', node.title)
      const sub = [node.authors, node.year, node.publication].filter(Boolean).join(' · ')
      if (sub) el(card, 'div', 'kg-card-meta', sub)

      const acts = el(card, 'div', 'kg-card-actions')
      const openItemBtn = el(acts, 'button', 'kg-btn is-accent', t('查看详情', 'Open Item'))
      openItemBtn.type = 'button'
      openItemBtn.onclick = () => onOpenItem?.(node.id)
      if (node.hasPdf) {
        const openPdfBtn = el(acts, 'button', 'kg-btn', t('阅读 PDF', 'Read PDF'))
        openPdfBtn.type = 'button'
        openPdfBtn.onclick = () => onOpenPdf?.(node.id)
      }

      if (node.collectionNames?.length) {
        const fWrap = el(card, 'div', 'kg-tags')
        for (const fn of node.collectionNames.slice(0, 6)) {
          const chip = el(fWrap, 'button', 'kg-tag is-folder', `📁 ${fn}`)
          chip.type = 'button'
          chip.onclick = () => {
            groupMode = 'folder'
            activeGroup = fn
            layoutGraph()
            render()
          }
        }
      }

      if (node.tags.length) {
        const tagsWrap = el(card, 'div', 'kg-tags')
        for (const tg of node.tags.slice(0, 10)) {
          const chip = el(tagsWrap, 'button', 'kg-tag', tg)
          chip.type = 'button'
          chip.onclick = () => {
            groupMode = 'tag'
            activeGroup = tg
            layoutGraph()
            render()
          }
        }
      }

      const relEdges = visibleEdges().filter((e) => e.source === node.id || e.target === node.id)
      if (relEdges.length) {
        el(card, 'h5', 'kg-card-sub', t(`关联关系 (${relEdges.length})`, `Connections (${relEdges.length})`))
        const relList = el(card, 'div', 'kg-rel-list')
        const byId = new Map(state.nodes.map((x) => [x.id, x]))
        for (const e of relEdges.slice(0, 18)) {
          const otherId = e.source === node.id ? e.target : e.source
          const other = byId.get(otherId)
          if (!other) continue
          const dir = e.kind === 'ai' && e.directed ? (e.source === node.id ? '→' : '←') : '↔'
          const item = el(relList, 'button', 'kg-rel-item')
          item.type = 'button'
          el(item, 'span', 'kg-rel-badge', `${dir} ${e.label}`)
          el(item, 'span', 'kg-rel-title', other.title)
          if (e.reason) el(item, 'small', 'kg-rel-reason', e.reason)
          item.onclick = () => {
            selectedId = otherId
            render()
          }
        }
      }

      if (node.abstract) {
        el(card, 'h5', 'kg-card-sub', t('摘要', 'Abstract'))
        el(card, 'p', 'kg-card-abstract', node.abstract.slice(0, 600) + (node.abstract.length > 600 ? '…' : ''))
      }
    } else {
      const hint = el(side, 'div', 'kg-card')
      el(hint, 'h4', 'kg-card-title', t('点击节点查看论文脉络', 'Select a node to inspect'))
      el(
        hint,
        'p',
        'kg-card-abstract',
        t(
          '可在顶栏一键切换「按文件夹 / 按标签 / 按年份 / AI 聚类」自动分簇排布，点击左下角图例芯片即可聚焦单个文件夹或标签；也可拖拽画布/节点、滚轮缩放。',
          'Switch between By Folder, By Tag, By Year, or AI Clusters in the top bar to cluster papers visually, and click any bottom legend chip to isolate a folder or tag.',
        ),
      )
    }

    if (state?.ai?.summary) {
      const sum = el(side, 'div', 'kg-card')
      el(sum, 'h5', 'kg-card-sub', t('AI 研究脉络总览', 'AI Landscape Overview'))
      el(sum, 'p', 'kg-card-abstract', state.ai.summary)
    }

    if (state?.ai?.gaps?.length) {
      const gapsCard = el(side, 'div', 'kg-card')
      el(
        gapsCard,
        'h5',
        'kg-card-sub',
        t(`推荐补读的关键缺失论文 (${state.ai.gaps.length})`, `Recommended Missing Papers (${state.ai.gaps.length})`),
      )
      for (const g of state.ai.gaps) {
        const row = el(gapsCard, 'div', 'kg-gap-item')
        el(row, 'strong', '', g.title + (g.year ? ` (${g.year})` : ''))
        if (g.authors) el(row, 'small', 'kg-gap-meta', g.authors)
        if (g.reason) el(row, 'small', 'kg-rel-reason', g.reason)
      }
    }
  }

  async function load(args, { keepLayout = false } = {}) {
    scopeArgs = args
    busy = true
    if (!state) render()
    try {
      const next = await call('graphData', args)
      state = next
      if (selectedId && !state.nodes.some((n) => n.id === selectedId)) selectedId = ''
      if (state.ai?.edges?.length) enabledKinds.add('ai')
      if (!keepLayout) layoutGraph()
      render()
    } catch (e) {
      report?.(e.message)
    } finally {
      busy = false
      render()
    }
  }

  async function runAiAnalysis() {
    if (busy || !scopeArgs) return
    busy = true
    noticeText = t('正在调用直连 API 分析论文脉络…', 'Analyzing research lineage via Direct API…')
    render()
    try {
      const next = await call('graphAnalyze', { ...scopeArgs, confirm: true })
      state = next
      enabledKinds.add('ai')
      groupMode = 'cluster'
      activeGroup = ''
      layoutGraph()
      noticeText = t(
        `已完成 AI 脉络分析（${next.ai?.clusters?.length || 0} 个主题聚类，${next.ai?.edges?.length || 0} 条关系边）。`,
        `AI analysis complete (${next.ai?.clusters?.length || 0} clusters, ${next.ai?.edges?.length || 0} edges).`,
      )
    } catch (e) {
      noticeText = ''
      report?.(e.message)
    } finally {
      busy = false
      render()
    }
  }

  async function sendToChat() {
    if (busy || !scopeArgs) return
    busy = true
    noticeText = t('正在把图谱分析任务发送到 Orca 对话…', 'Sending graph task to Orca chat…')
    render()
    try {
      const res = await call('graphSendToChat', { ...scopeArgs, confirm: true })
      noticeText = t(
        `已发送图谱分析任务到「${res.target}」，待 GPT / Agent 运行 zotero.py graph-save 写回后点「刷新」即可查看。`,
        `Sent graph task to “${res.target}”. Click Refresh after GPT/agent saves via zotero.py graph-save.`,
      )
    } catch (e) {
      noticeText = ''
      report?.(e.message)
    } finally {
      busy = false
      render()
    }
  }

  async function clearAi() {
    if (busy || !scopeArgs) return
    busy = true
    render()
    try {
      await call('graphClearAi', scopeArgs)
      if (state) state.ai = null
      if (groupMode === 'cluster') groupMode = 'auto'
      activeGroup = ''
      layoutGraph()
    } catch (e) {
      report?.(e.message)
    } finally {
      busy = false
      render()
    }
  }

  return {
    open(args) {
      selectedId = ''
      hoveredId = ''
      activeGroup = ''
      return load(args, { keepLayout: false })
    },
    refresh() {
      if (scopeArgs) return load(scopeArgs, { keepLayout: false })
    },
    isOpen: () => !container.hidden,
  }
}
