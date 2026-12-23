// Item-level fields shared with Ethereal Style 6.1.11. This deliberately does
// not infer plugin-private data from unrelated Extra lines or uncolored tags.
export function styleColumns(data) {
  const columns = {}
  if (!data || typeof data !== 'object') return columns

  if (typeof data.extra === 'string') {
    const fields = new Map()
    for (const line of data.extra.split('\n')) {
      const separator = line.indexOf(': ')
      if (separator < 0) continue
      const key = line.slice(0, separator)
      // Style's Extra lookup is case-sensitive and reads the first entry.
      if ((key === 'rate' || key === 'remark' || key === 'titleTranslation') && !fields.has(key)) {
        fields.set(key, line.slice(separator + 2).trim())
      }
    }
    const rate = fields.get('rate')
    if (rate && /^0*[1-5]$/.test(rate)) columns.rating = Number(rate)
    const remark = fields.get('remark')
    if (remark) columns.brief = remark
    const translation = fields.get('titleTranslation')
    if (translation) columns.titleTranslation = translation
  }

  if (Array.isArray(data.tags)) {
    // Style 6.1.11 default textTagsColumn.match. Preserve one caption per
    // distinct real tag; two paths may legitimately have the same leaf.
    const matches = new Map()
    for (const entry of data.tags) {
      if (typeof entry?.tag !== 'string' || matches.has(entry.tag)) continue
      const caption = /^#(?:.+\/)*(.+)/.exec(entry.tag)?.[1]
      if (caption) matches.set(entry.tag, caption)
    }
    columns.tagCount = matches.size
    columns.hashTags = [...matches.values()]
  }

  // Status/legacy star tags need library-level color settings; annotations need
  // attachment children. Reading time, IF and journal badges are plugin data.
  return columns
}
