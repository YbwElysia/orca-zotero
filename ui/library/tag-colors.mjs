// Deterministic harmonious category colors for # tags, tag tree, and inspector chips.
// Tags in the same hierarchical category (e.g. #方向/A and #方向/B) always share one color;
// different categories receive distinct colors.
export const TAG_PALETTE = Object.freeze([
  '#9333ea', // purple
  '#2563eb', // blue
  '#059669', // emerald
  '#d97706', // amber
  '#db2777', // pink
  '#0891b2', // cyan
  '#ea580c', // orange
  '#4f46e5', // indigo
  '#65a30d', // lime
  '#dc2626', // red
  '#0d9488', // teal
  '#7c3aed', // violet
])

function hashString(input) {
  let hash = 2166136261
  for (const ch of input) {
    const cp = ch.codePointAt(0)
    hash ^= cp & 0xff
    hash = Math.imul(hash, 16777619)
    if (cp > 0xff) {
      hash ^= (cp >>> 8) & 0xff
      hash = Math.imul(hash, 16777619)
    }
    if (cp > 0xffff) {
      hash ^= (cp >>> 16) & 0xff
      hash = Math.imul(hash, 16777619)
    }
  }
  return hash >>> 0
}

export function tagGroup(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^#+/, '')
    .trim()
  if (!cleaned) return ''
  const parts = cleaned.split('/').filter(Boolean)
  if (parts.length >= 2) return parts.slice(0, -1).join('/').toLowerCase()
  return cleaned.toLowerCase()
}

export function branchColor(path) {
  const key = String(path || '')
    .trim()
    .replace(/^#+/, '')
    .trim()
    .toLowerCase()
  if (!key) return TAG_PALETTE[0]
  return TAG_PALETTE[hashString(key) % TAG_PALETTE.length]
}

export function tagColor(raw) {
  const group = tagGroup(raw)
  if (!group) return TAG_PALETTE[0]
  return TAG_PALETTE[hashString(group) % TAG_PALETTE.length]
}

export function hashTagEntries(item) {
  const seen = new Set()
  const out = []
  if (Array.isArray(item?.tags)) {
    for (const raw of item.tags) {
      if (typeof raw !== 'string' || seen.has(raw)) continue
      const match = /^#(?:.+\/)*(.+)/.exec(raw)
      if (!match) continue
      seen.add(raw)
      out.push({ raw, label: match[1], color: tagColor(raw) })
    }
  }
  if (!out.length && Array.isArray(item?.hashTags)) {
    for (const caption of item.hashTags) {
      if (typeof caption !== 'string' || !caption) continue
      const raw = '#' + caption
      out.push({ raw, label: caption, color: tagColor(raw) })
    }
  }
  return out
}

export function plainTagEntries(item) {
  if (!Array.isArray(item?.tags)) return []
  const seen = new Set()
  const out = []
  for (const raw of item.tags) {
    if (typeof raw !== 'string' || !raw || seen.has(raw)) continue
    seen.add(raw)
    out.push({ raw, label: raw, color: tagColor(raw) })
  }
  return out
}
