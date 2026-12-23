// Extract destination snippets and bibliography entries for PDF link & citation hover previews.

export function parseCitationNumbers(text) {
  const nums = []
  const seen = new Set()
  for (const match of String(text || '').matchAll(/\[\s*([0-9][0-9,\s–-]*)\s*\]/g)) {
    for (const part of match[1].split(',')) {
      const range = part.trim().match(/^(\d{1,4})\s*[-–]\s*(\d{1,4})$/)
      if (range) {
        const a = Number(range[1]),
          b = Number(range[2])
        if (a >= 1 && b >= a && b - a <= 12) {
          for (let n = a; n <= b; n++)
            if (!seen.has(n)) {
              seen.add(n)
              nums.push(n)
            }
        }
        continue
      }
      const single = part.trim().match(/^(\d{1,4})$/)
      if (single) {
        const n = Number(single[1])
        if (n >= 1 && !seen.has(n)) {
          seen.add(n)
          nums.push(n)
        }
      }
    }
  }
  return nums.slice(0, 12)
}

export function groupPageLines(items, pageWidth = 600) {
  const raw = []
  for (const item of items || []) {
    const str = typeof item?.str === 'string' ? item.str : ''
    if (!str.trim() && !item?.hasEOL) continue
    const tr = item.transform || [1, 0, 0, 10, 0, 0]
    const x = Number.isFinite(tr[4]) ? tr[4] : 0
    const y = Number.isFinite(tr[5]) ? tr[5] : 0
    const h = Math.max(6, Math.hypot(tr[2] || 0, tr[3] || 0) || item.height || 10)
    const w = Math.max(0, Number.isFinite(item.width) ? item.width : str.length * h * 0.45)
    raw.push({ str, x, x2: x + w, y, h })
  }
  if (!raw.length) return []
  const midX = pageWidth / 2
  // Detect two-column layout: substantial text starts strictly left of mid and strictly right of mid.
  let leftStarts = 0,
    rightStarts = 0,
    crossMid = 0
  for (const r of raw) {
    if (r.x2 < midX - 8) leftStarts++
    else if (r.x > midX + 8) rightStarts++
    else if (r.x < midX - 24 && r.x2 > midX + 24) crossMid++
  }
  const twoCol = leftStarts >= 12 && rightStarts >= 12 && crossMid < Math.min(leftStarts, rightStarts) * 0.35
  const colOf = (r) => {
    if (!twoCol) return 0
    if (r.x < midX - 24 && r.x2 > midX + 24) return -1
    return (r.x + r.x2) / 2 < midX ? 0 : 1
  }
  const lines = []
  for (const r of raw) {
    const col = colOf(r)
    const tol = Math.max(3, r.h * 0.45)
    let line = lines.find(
      (l) =>
        l.col === col &&
        Math.abs(l.y - r.y) <= tol &&
        r.x <= l.x2 + Math.max(40, r.h * 4) &&
        r.x2 >= l.x - Math.max(40, r.h * 4),
    )
    if (!line) {
      line = { col, y: r.y, h: r.h, x: r.x, x2: r.x2, parts: [r] }
      lines.push(line)
    } else {
      line.parts.push(r)
      line.x = Math.min(line.x, r.x)
      line.x2 = Math.max(line.x2, r.x2)
      line.h = Math.max(line.h, r.h)
    }
  }
  for (const line of lines) {
    line.parts.sort((a, b) => a.x - b.x)
    let text = ''
    for (let i = 0; i < line.parts.length; i++) {
      const part = line.parts[i]
      if (i > 0) {
        const prev = line.parts[i - 1]
        const gap = part.x - prev.x2
        if (gap > Math.max(1.5, part.h * 0.14) && !text.endsWith(' ') && !part.str.startsWith(' '))
          text += ' '
      }
      text += part.str
    }
    line.text = text.replace(/\s+/g, ' ').trim()
    delete line.parts
  }
  return lines
    .filter((l) => l.text)
    .sort((a, b) => a.col - b.col || b.y - a.y || a.x - b.x)
}

function joinWrapped(texts) {
  let out = ''
  for (const raw of texts) {
    const t = raw.trim()
    if (!t) continue
    if (!out) out = t
    else if (/[a-zA-Z]-$/.test(out) && /^[a-z]/.test(t)) out = out.slice(0, -1) + t
    else out += ' ' + t
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function extractEntryFromLines(lines, startIndex, { maxLines = 7, maxChars = 420 } = {}) {
  const first = lines[startIndex]
  if (!first) return ''
  const collected = [first.text]
  const refStart = /^\[\s*\d{1,4}\s*\]/
  const isRef = refStart.test(first.text)
  for (let i = startIndex + 1; i < lines.length && collected.length < maxLines; i++) {
    const prev = lines[i - 1],
      cur = lines[i]
    if (cur.col !== first.col) break
    const dy = prev.y - cur.y
    if (dy < -2 || dy > Math.max(22, prev.h * 2.15)) break
    if (refStart.test(cur.text)) break
    if (!isRef && /^(?:[1-9]\d*(?:\.\d+)*\.?\s+[A-Z]|Figure\s+\d|Table\s+\d|Algorithm\s+\d)/i.test(cur.text))
      break
    if (joinWrapped(collected).length >= maxChars) break
    collected.push(cur.text)
  }
  const text = joinWrapped(collected)
  return text.length > maxChars ? text.slice(0, maxChars).trimEnd() + '…' : text
}

export function createCitationResolver(pdf) {
  const lineCache = new Map() // pageNum -> Promise<Line[]>
  let refIndexPromise = null

  async function getLines(pageNumber) {
    if (!pdf || pageNumber < 1 || pageNumber > pdf.numPages) return []
    if (!lineCache.has(pageNumber)) {
      lineCache.set(
        pageNumber,
        (async () => {
          try {
            const p = await pdf.getPage(pageNumber)
            const vp = p.getViewport({ scale: 1 })
            const { items } = await p.getTextContent()
            return groupPageLines(items, vp.width)
          } catch {
            return []
          }
        })(),
      )
    }
    return lineCache.get(pageNumber)
  }

  async function buildRefIndex() {
    const map = new Map()
    if (!pdf) return map
    const startPage = Math.max(1, pdf.numPages - 14)
    let inRefs = pdf.numPages <= 4
    for (let n = startPage; n <= pdf.numPages; n++) {
      const lines = await getLines(n)
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!inRefs && /^(?:\d+\.?\s*)?(?:references|bibliography|参考文献)\b/i.test(line.text)) {
          inRefs = true
          continue
        }
        const m = line.text.match(/^\[\s*(\d{1,4})\s*\]\s*(.+)/)
        if (!m) continue
        // Accept numbered entries once inside References, or in the last 5 pages if heading wasn't plain text.
        if (!inRefs && n < pdf.numPages - 4) continue
        const num = Number(m[1])
        if (map.has(num)) continue
        const text = extractEntryFromLines(lines, i)
        if (text.length >= 16) {
          map.set(num, {
            num,
            text,
            target: { pageNumber: n, topPdfY: line.y + line.h, leftPdfX: line.x },
          })
        }
      }
    }
    return map
  }

  async function lookupRefs(nums) {
    if (!nums.length) return []
    refIndexPromise ??= buildRefIndex()
    const index = await refIndexPromise
    return nums
      .map((n) => index.get(n))
      .filter(Boolean)
      .sort((a, b) => a.num - b.num)
  }

  async function previewTarget(target) {
    if (!target?.pageNumber) return null
    const lines = await getLines(target.pageNumber)
    if (!lines.length) return null
    let bestIdx = 0
    if (Number.isFinite(target.topPdfY)) {
      let bestScore = Infinity
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const dy = Math.abs(line.y + line.h * 0.7 - target.topPdfY)
        const dx =
          Number.isFinite(target.leftPdfX) && target.leftPdfX > 0
            ? Math.abs(line.x - target.leftPdfX) * 0.25
            : 0
        // Slight preference for lines at or just below topPdfY (where PDF XYZ destinations anchor).
        const abovePenalty = line.y > target.topPdfY + line.h * 1.1 ? 35 : 0
        const score = dy + dx + abovePenalty
        if (score < bestScore) {
          bestScore = score
          bestIdx = i
        }
      }
    }
    const text = extractEntryFromLines(lines, bestIdx)
    if (!text) return null
    const numMatch = text.match(/^\[\s*(\d{1,4})\s*\]/)
    return {
      num: numMatch ? Number(numMatch[1]) : null,
      text,
      target,
    }
  }

  return { previewTarget, lookupRefs }
}
