const PAGE_SIZE = 100
const MAX_ROWS = 2000
const MAX_BYTES = 750 * 1024

export async function libraryTags({ request, lib, q }) {
  if (!/^(?:users\/0|groups\/[1-9]\d*)$/.test(lib)) throw new Error('Invalid Zotero library')
  const collection = q?.collection
  if (collection && !/^[A-Z0-9]{8}$/.test(collection)) throw new Error('Invalid Zotero collection')
  // Zotero 10 serves tags for collection items here, not at /collections/:key/tags.
  const path = lib + (collection ? `/collections/${collection}` : '') + '/items/top/tags'
  const tags = new Set()
  let bytes = 0
  for (let start = 0; start < MAX_ROWS; ) {
    const params = new URLSearchParams({ start, limit: PAGE_SIZE })
    const res = await request(`${path}?${params}`)
    const rows = await res.json()
    if (!Array.isArray(rows)) throw new Error('Invalid Zotero tags response')
    for (const { tag } of rows) {
      if (typeof tag !== 'string' || !tag || tags.has(tag)) continue
      bytes += Buffer.byteLength(JSON.stringify(tag)) + 1
      if (bytes > MAX_BYTES) return { tags: [...tags], truncated: true }
      tags.add(tag)
    }
    start += rows.length
    const total = res.headers.get('Total-Results')
    if (!rows.length || (total !== null ? start >= Number(total) : rows.length < PAGE_SIZE))
      return { tags: [...tags], truncated: false }
  }
  return { tags: [...tags], truncated: true }
}
