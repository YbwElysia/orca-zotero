// Read-only Zotero query engine for local and remote SSH agent skills.
// The SSH peer never receives Zotero API URLs, write tokens, attachment disk paths, or generic RPC.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { client } from '../library.mjs'
import { requireAllowed } from '../permissions.mjs'

const validLib = (value) => value === 'users/0' || /^groups\/[1-9]\d*$/.test(value)
function requireInput(ok, msg = 'Invalid request') {
  if (!ok) throw Error(msg)
}
function key(value) {
  requireInput(typeof value === 'string' && /^[A-Z0-9]{8}$/.test(value))
  return value
}
function number(value, max = 1e6) {
  requireInput(Number.isSafeInteger(value) && value >= 0 && value <= max)
  return value
}
function field(value, max = 250) {
  requireInput(typeof value === 'string' && !value.includes('\0') && value.length <= max)
  return value
}
function libOf(value) {
  const lib = value === undefined ? 'users/0' : value
  requireInput(typeof lib === 'string' && validLib(lib), 'Invalid library')
  return lib
}
function fields(q, names) {
  requireInput(Object.keys(q).every((k) => k === 'op' || names.includes(k)))
}

let pdfjsPromise = null
async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      if (!Promise.try) Promise.try = (fn, ...a) => new Promise((resolve) => resolve(fn(...a)))
      if (!Uint8Array.prototype.toHex)
        Uint8Array.prototype.toHex = function () {
          return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('hex')
        }
      globalThis.DOMMatrix ??= class DOMMatrix {
        constructor(a = [1, 0, 0, 1, 0, 0]) {
          ;[this.a, this.b, this.c, this.d, this.e, this.f] = a
        }
      }
      globalThis.ImageData ??= class ImageData {}
      globalThis.Path2D ??= class Path2D {}
      globalThis.pdfjsWorker = await import('../vendor/pdf.worker.min.mjs')
      return import('../vendor/pdf.min.mjs')
    })()
  }
  return pdfjsPromise
}

async function readPdfBytes(call, lib, file) {
  const { id, size } = await call({ op: 'pdf', lib, key: file })
  requireInput(Number.isSafeInteger(size) && size > 0 && size <= 100 * 1024 * 1024, 'PDF too large')
  const buffers = []
  for (let offset = 0; offset < size; ) {
    const chunk = Buffer.from((await call({ op: 'chunk', lib, id, offset })).data, 'base64')
    if (!chunk.length) break
    buffers.push(chunk)
    offset += chunk.length
  }
  return new Uint8Array(Buffer.concat(buffers))
}

async function extractWithPdfJs(call, lib, file, first, count) {
  const bytes = await readPdfBytes(call, lib, file)
  const { getDocument, VerbosityLevel } = await loadPdfJs()
  const doc = await getDocument({
    data: bytes,
    verbosity: VerbosityLevel.ERRORS,
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise
  try {
    const totalPages = doc.numPages
    const last = Math.min(totalPages, first + count - 1)
    const pages = []
    for (let n = first; n <= last; n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      let out = ''
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue
        out += item.str + (item.hasEOL ? '\n' : ' ')
      }
      pages.push(out.replace(/[ \t]+\n/g, '\n').trim())
      page.cleanup()
    }
    return { pages, totalPages, source: 'pdfjs' }
  } finally {
    await doc.destroy().catch(() => {})
  }
}

async function extractWithPdftotext(call, lib, file, first, count) {
  const { id, size } = await call({ op: 'pdf', lib, key: file })
  const proc = spawn(
    'pdftotext',
    ['-f', String(first), '-l', String(first + count - 1), '-enc', 'UTF-8', '-', '-'],
    { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 25000 },
  )
  const chunks = []
  let length = 0
  const done = once(proc, 'close').catch(() => [-1])
  proc.stdout.on('data', (data) => {
    length += data.length
    if (length > 4 * 1024 * 1024) proc.kill()
    else chunks.push(data)
  })
  proc.stdin.on('error', () => {})
  try {
    for (let offset = 0; offset < size; ) {
      const chunk = Buffer.from((await call({ op: 'chunk', lib, id, offset })).data, 'base64')
      if (!chunk.length || !proc.stdin.writable) break
      offset += chunk.length
      if (!proc.stdin.write(chunk)) await Promise.race([once(proc.stdin, 'drain'), done])
    }
    proc.stdin.end()
    if ((await done)[0] !== 0 || length > 4 * 1024 * 1024) throw Error('PDF text unavailable')
    const pages = Buffer.concat(chunks).toString('utf8').split('\f')
    if (pages.at(-1) === '') pages.pop()
    return { pages, totalPages: null, source: 'pdftotext' }
  } finally {
    if (proc.exitCode === null) proc.kill()
  }
}

export async function extractPdfPages(call, lib, file, first, count) {
  try {
    return await extractWithPdfJs(call, lib, file, first, count)
  } catch {
    return extractWithPdftotext(call, lib, file, first, count)
  }
}

export function queries(
  call = client(),
  fetcher = fetch,
  fallback = extractPdfPages,
  source = 'remote',
  allowed = requireAllowed,
) {
  return async (q) => {
    requireInput(q && typeof q === 'object' && !Array.isArray(q))
    if (source !== 'local') await allowed(['remoteBridge'], 'en')
    const lib = libOf(q.lib)
    switch (q.op) {
      case 'status': {
        fields(q, ['lib'])
        const [conn, result] = await Promise.all([
          call({ op: 'connect', lib }).catch(() => ({ groups: [] })),
          call({ op: 'list', lib }),
        ])
        return {
          library: lib,
          readOnly: true,
          total: result.total,
          groups: Array.isArray(conn?.groups) ? conn.groups : [],
        }
      }
      case 'collections': {
        fields(q, ['lib'])
        return call({ op: 'collections', lib })
      }
      case 'tags': {
        fields(q, ['lib', 'collection', 'descendants'])
        return call({
          op: 'libraryTags',
          lib,
          collection: q.collection === undefined ? '' : key(q.collection),
          descendants: q.descendants === true,
        })
      }
      case 'recent': {
        fields(q, ['lib', 'start'])
        return call({
          op: 'list',
          lib,
          recent: true,
          start: number(q.start ?? 0),
        })
      }
      case 'search': {
        fields(q, ['lib', 'query', 'collection', 'descendants', 'tag', 'sort', 'direction', 'start'])
        const sort = q.sort === undefined ? 'dateModified' : field(q.sort, 40)
        const direction = q.direction === undefined ? 'desc' : field(q.direction, 8)
        requireInput(['dateModified', 'dateAdded', 'title', 'creator', 'date', 'year'].includes(sort))
        requireInput(['asc', 'desc'].includes(direction))
        return call({
          op: 'list',
          lib,
          search: field(q.query ?? ''),
          tag: field(q.tag ?? ''),
          start: number(q.start ?? 0),
          collection: q.collection === undefined ? '' : key(q.collection),
          descendants: q.descendants === true,
          sort,
          direction,
        })
      }
      case 'item': {
        fields(q, ['lib', 'key'])
        const { item, files, related } = await call({ op: 'detail', lib, key: key(q.key) })
        // Only bibliographic fields; no child notes or local filesystem URLs.
        const {
          key: id,
          title,
          type,
          authors,
          date,
          publication,
          doi,
          url,
          abstract,
          tags,
          collections,
        } = item
        requireInput(type !== 'note')
        return {
          library: lib,
          key: id,
          title,
          type,
          authors,
          date,
          publication,
          doi,
          url,
          abstract,
          tags,
          collections,
          files: (files || []).map(({ key: fkey, title: ftitle }) => ({ key: fkey, title: ftitle })),
          related: (related || []).map(({ key: rkey, title: rtitle }) => ({ key: rkey, title: rtitle })),
        }
      }
      case 'annotations': {
        fields(q, ['lib', 'key', 'start'])
        return call({ op: 'annotations', lib, key: key(q.key), start: number(q.start ?? 0) })
      }
      case 'text': {
        fields(q, ['lib', 'key', 'page', 'count'])
        const file = key(q.key),
          first = number(q.page ?? 1, 100000),
          count = number(q.count ?? 5, 12)
        requireInput(first > 0 && count > 0)
        const { item } = await call({ op: 'detail', lib, key: file })
        requireInput(item.type === 'attachment' && item.pdf)
        const response = await fetcher(`http://127.0.0.1:23119/api/${lib}/items/${file}/fulltext`, {
          method: 'GET',
          headers: { 'Zotero-API-Version': '3' },
          redirect: 'error',
          signal: AbortSignal.timeout(12000),
        })
        if (!response.ok && response.status !== 404) throw Error('Full text unavailable')
        const index = response.ok ? await response.json() : {}
        const total =
          Number.isSafeInteger(index.totalPages) && index.totalPages > 0 ? index.totalPages : null
        const parts = index.content?.split('\f') || []
        if (parts.at(-1) === '') parts.pop()
        const usable = total !== null && total === index.indexedPages && total === parts.length
        let pages, totalPages, sourceName
        if (usable) {
          pages = parts.slice(first - 1, first - 1 + count)
          totalPages = total
          sourceName = 'zotero'
        } else {
          const extracted = await fallback(call, lib, file, first, count)
          pages = Array.isArray(extracted) ? extracted : extracted.pages
          totalPages = Array.isArray(extracted) ? null : extracted.totalPages
          sourceName = Array.isArray(extracted) ? 'fallback' : extracted.source
        }
        return {
          library: lib,
          key: file,
          source: sourceName,
          totalPages,
          pages: pages.map((text, i) => ({ page: first + i, text })),
          more: totalPages !== null ? first + pages.length <= totalPages : pages.length === count,
        }
      }
      default:
        throw Error('Unsupported operation')
    }
  }
}
