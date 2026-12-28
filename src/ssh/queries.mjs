// Read-write Zotero query engine for local and remote SSH agent skills.
// The SSH peer never receives Zotero API URLs, write tokens, attachment disk paths, or generic RPC.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { client } from '../zotero/client.mjs'
import { createAuthStore } from '../zotero/headless.mjs'
import { graphScopeKey, loadAiGraph, saveAiGraph } from '../zotero/graph.mjs'
import { requireAllowed } from '../config/permissions.mjs'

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
function strList(value, maxItems = 60, maxLen = 200) {
  requireInput(Array.isArray(value) && value.length <= maxItems)
  return value.map((x) => field(String(x), maxLen).trim()).filter(Boolean)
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
      globalThis.pdfjsWorker = await import('../../vendor/pdf.worker.min.mjs')
      return import('../../vendor/pdf.min.mjs')
    })()
  }
  return pdfjsPromise
}

async function readPdfBytes(call, lib, file, caller) {
  const { id, size } = await call({ op: 'pdf', lib, key: file }, caller)
  requireInput(Number.isSafeInteger(size) && size > 0, 'Invalid PDF size')
  const buffers = []
  for (let offset = 0; offset < size; ) {
    const chunk = Buffer.from((await call({ op: 'chunk', lib, id, offset }, caller)).data, 'base64')
    if (!chunk.length) break
    buffers.push(chunk)
    offset += chunk.length
  }
  return new Uint8Array(Buffer.concat(buffers))
}

async function extractWithPdfJs(call, lib, file, first, count, caller) {
  const bytes = await readPdfBytes(call, lib, file, caller)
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

async function extractWithPdftotext(call, lib, file, first, count, caller) {
  const { id, size } = await call({ op: 'pdf', lib, key: file }, caller)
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
      const chunk = Buffer.from((await call({ op: 'chunk', lib, id, offset }, caller)).data, 'base64')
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

export async function extractPdfPages(call, lib, file, first, count, caller) {
  try {
    return await extractWithPdfJs(call, lib, file, first, count, caller)
  } catch {
    return extractWithPdftotext(call, lib, file, first, count, caller)
  }
}

export function queries(
  call = client(fetch, { authStore: createAuthStore() }),
  fetcher = fetch,
  fallback = extractPdfPages,
  source = 'remote',
  allowed = requireAllowed,
) {
  const caller = { panel: { id: 'bridge:' + source } }
  let cachedServer = ''

  async function ensureServer(lib) {
    if (cachedServer) return cachedServer
    const conn = await call({ op: 'connect', lib }, caller)
    requireInput(typeof conn?.server === 'string' && conn.server, 'Zotero server unavailable')
    cachedServer = conn.server
    return cachedServer
  }

  async function requireWrite(extra = []) {
    const gates = source === 'local' ? ['writeLibrary', ...extra] : ['remoteBridge', 'remoteWrite', 'writeLibrary', ...extra]
    await allowed(gates, 'en')
  }

  async function canWrite() {
    try {
      await requireWrite()
      return true
    } catch {
      return false
    }
  }

  async function resolveDescendants(lib, collection) {
    if (!collection) return []
    const allCols = await call({ op: 'collections', lib }, caller)
    const list = Array.isArray(allCols) ? allCols : Array.isArray(allCols?.collections) ? allCols.collections : []
    const byParent = new Map()
    for (const c of list) {
      if (!byParent.has(c.parent)) byParent.set(c.parent, [])
      byParent.get(c.parent).push(c.key)
    }
    const descendants = []
    const seen = new Set([collection])
    const stack = [...(byParent.get(collection) || [])]
    while (stack.length && descendants.length < 200) {
      const next = stack.pop()
      if (seen.has(next)) continue
      seen.add(next)
      descendants.push(next)
      for (const kid of byParent.get(next) || []) stack.push(kid)
    }
    return descendants
  }

  async function findAnnotation(lib, fileKey, markKey, includeTrashed = false) {
    let start = 0
    for (let i = 0; i < 40; i++) {
      const page = await call({ op: 'annotations', lib, key: fileKey, start, includeTrashed }, caller)
      const pool = includeTrashed ? [...(page.marks || []), ...(page.trashed || [])] : page.marks || []
      const hit = pool.find((m) => m.key === markKey)
      if (hit) return hit
      if (!page.more) break
      start += 50
    }
    throw Error('Annotation not found')
  }

  return async (q) => {
    requireInput(q && typeof q === 'object' && !Array.isArray(q))
    if (source !== 'local') await allowed(['remoteBridge'], 'en')
    const lib = libOf(q.lib)
    switch (q.op) {
      case 'status': {
        fields(q, ['lib'])
        const [conn, result, writable] = await Promise.all([
          call({ op: 'connect', lib }, caller).catch(() => ({ groups: [] })),
          call({ op: 'list', lib }, caller),
          canWrite(),
        ])
        if (conn?.server) cachedServer = conn.server
        return {
          library: lib,
          readOnly: !writable,
          writable,
          total: result.total,
          groups: Array.isArray(conn?.groups) ? conn.groups : [],
        }
      }
      case 'collections': {
        fields(q, ['lib'])
        return call({ op: 'collections', lib }, caller)
      }
      case 'tags': {
        fields(q, ['lib', 'collection', 'descendants'])
        return call({
          op: 'libraryTags',
          lib,
          collection: q.collection === undefined ? '' : key(q.collection),
          descendants: q.descendants === true,
        }, caller)
      }
      case 'recent': {
        fields(q, ['lib', 'start'])
        return call({
          op: 'list',
          lib,
          enriched: true,
          recent: true,
          sort: 'lastRead',
          columns: ['lastRead', 'pdf'],
          start: number(q.start ?? 0),
        }, caller)
      }
      case 'search': {
        fields(q, ['lib', 'query', 'collection', 'descendants', 'tag', 'sort', 'direction', 'start'])
        const sort = q.sort === undefined ? 'dateModified' : field(q.sort, 40)
        const direction = q.direction === undefined ? 'desc' : field(q.direction, 8)
        requireInput(['dateModified', 'dateAdded', 'title', 'creator', 'date', 'year'].includes(sort))
        requireInput(['asc', 'desc'].includes(direction))
        const collection = q.collection === undefined ? '' : key(q.collection)
        const descendants = collection && q.descendants === true ? await resolveDescendants(lib, collection) : []
        const useEnriched = descendants.length > 0 || sort === 'year'
        return call({
          op: 'list',
          lib,
          ...(useEnriched ? { enriched: true, columns: ['title', 'creator', 'date', 'year', 'pdf', 'tags'] } : {}),
          search: field(q.query ?? ''),
          tag: field(q.tag ?? ''),
          start: number(q.start ?? 0),
          collection,
          ...(descendants.length ? { descendants } : {}),
          sort,
          direction,
        }, caller)
      }
      case 'item': {
        fields(q, ['lib', 'key'])
        const { item, files, related } = await call(
          { op: 'detail', lib, key: key(q.key), enriched: true },
          caller,
        )
        // Only bibliographic fields; no child notes or local filesystem URLs.
        const {
          key: id,
          version,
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
          version,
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
      case 'export': {
        fields(q, ['lib', 'key', 'format'])
        const itemKey = key(q.key)
        const format = q.format === undefined ? 'bibtex' : field(q.format, 16)
        requireInput(['bibtex', 'ris'].includes(format), 'Unsupported export format')
        const res = await call({ op: 'export', lib, key: itemKey, format }, caller)
        return { library: lib, key: itemKey, format, text: res.text }
      }
      case 'notes': {
        fields(q, ['lib', 'key', 'includeTrashed'])
        const itemKey = key(q.key)
        const res = await call(
          { op: 'notes', lib, key: itemKey, includeTrashed: q.includeTrashed === true },
          caller,
        )
        return { library: lib, key: itemKey, ...res }
      }
      case 'listTrash': {
        fields(q, ['lib', 'start'])
        return call({ op: 'listTrash', lib, start: number(q.start ?? 0) }, caller)
      }
      case 'annotations': {
        fields(q, ['lib', 'key', 'start', 'includeTrashed'])
        return call(
          {
            op: 'annotations',
            lib,
            key: key(q.key),
            start: number(q.start ?? 0),
            includeTrashed: q.includeTrashed === true,
          },
          caller,
        )
      }
      case 'text': {
        fields(q, ['lib', 'key', 'page', 'count'])
        const file = key(q.key),
          first = number(q.page ?? 1, 100000),
          count = number(q.count ?? 5, 12)
        requireInput(first > 0 && count > 0)
        const { item } = await call({ op: 'detail', lib, key: file }, caller)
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
          const extracted = await fallback(call, lib, file, first, count, caller)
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

      // ---- Write operations (gated by writeLibrary + remoteWrite) ----
      case 'createCollection': {
        await requireWrite()
        fields(q, ['lib', 'name', 'parent'])
        const name = field(q.name, 255).trim()
        requireInput(name, 'Collection name is required')
        const parent = q.parent ? key(q.parent) : ''
        const server = await ensureServer(lib)
        const created = await call(
          { op: 'createCollection', lib, name, parent, server, confirm: true },
          caller,
        )
        return { library: lib, key: created.key, name, parent }
      }
      case 'updateCollection': {
        await requireWrite()
        fields(q, ['lib', 'key', 'name', 'parent'])
        const colKey = key(q.key)
        const name = q.name !== undefined ? field(q.name, 255).trim() : undefined
        if (name !== undefined) requireInput(name, 'Collection name is required')
        let parent
        if (q.parent !== undefined) {
          if (q.parent === false || q.parent === null || q.parent === '' || q.parent === 'none') {
            parent = false
          } else {
            parent = key(q.parent)
          }
        }
        requireInput(name !== undefined || parent !== undefined, 'Specify name and/or parent to update')
        const server = await ensureServer(lib)
        await call(
          {
            op: 'updateCollection',
            lib,
            key: colKey,
            ...(name !== undefined ? { name } : {}),
            ...(parent !== undefined ? { parent } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return {
          ok: true,
          library: lib,
          key: colKey,
          ...(name !== undefined ? { name } : {}),
          ...(parent !== undefined ? { parent: parent || '' } : {}),
        }
      }
      case 'deleteCollection': {
        await requireWrite()
        fields(q, ['lib', 'key', 'force'])
        const colKey = key(q.key)
        const force = q.force === true
        const server = await ensureServer(lib)
        const res = await call(
          {
            op: 'deleteCollection',
            lib,
            key: colKey,
            force,
            confirmDelete: true,
            server,
            confirm: true,
          },
          caller,
        )
        return {
          ok: true,
          library: lib,
          key: colKey,
          deletedSubcollections: res?.deletedSubcollections ?? 0,
        }
      }
      case 'addItem': {
        await requireWrite()
        fields(q, [
          'lib',
          'title',
          'authors',
          'publication',
          'date',
          'doi',
          'arxiv',
          'url',
          'abstract',
          'collection',
          'tags',
        ])
        const title = field(q.title, 500).trim()
        requireInput(title, 'Title is required')
        const authors = q.authors === undefined ? [] : strList(q.authors, 60, 200)
        const tags = q.tags === undefined ? [] : strList(q.tags, 60, 120)
        const collection = q.collection ? key(q.collection) : ''
        const server = await ensureServer(lib)
        if (lib === 'users/0') {
          const paper = {
            title,
            authors,
            ...(q.publication !== undefined ? { publication: field(q.publication, 300) } : {}),
            ...(q.date !== undefined ? { date: field(q.date, 100) } : {}),
            ...(q.doi !== undefined ? { doi: field(q.doi, 512) } : {}),
            ...(q.arxiv !== undefined ? { arxiv: field(q.arxiv, 64) } : {}),
            ...(q.url !== undefined ? { url: field(q.url, 1000) } : {}),
            ...(q.abstract !== undefined ? { abstract: field(q.abstract, 100000) } : {}),
            ...(collection ? { collection } : {}),
            ...(tags.length ? { tags } : {}),
          }
          const created = await call({ op: 'importPaper', lib, paper, server, confirm: true }, caller)
          return { library: lib, key: created.key, title }
        }
        const created = await call(
          {
            op: 'article',
            lib,
            title,
            authors: authors.join('\n'),
            publication: q.publication === undefined ? '' : field(q.publication, 300),
            date: q.date === undefined ? '' : field(q.date, 100),
            doi: q.doi === undefined ? '' : field(q.doi, 512),
            parent: collection,
            server,
            confirm: true,
          },
          caller,
        )
        if (q.abstract !== undefined || q.url !== undefined || tags.length) {
          const { item } = await call({ op: 'detail', lib, key: created.key }, caller)
          await call(
            {
              op: 'update',
              lib,
              key: created.key,
              version: item.version,
              ...(q.abstract !== undefined ? { abstract: field(q.abstract, 100000) } : {}),
              ...(q.url !== undefined ? { url: field(q.url, 1000) } : {}),
              ...(tags.length ? { tags } : {}),
              server,
              confirm: true,
            },
            caller,
          )
        }
        return { library: lib, key: created.key, title }
      }
      case 'updateItem': {
        await requireWrite()
        fields(q, [
          'lib',
          'key',
          'title',
          'authors',
          'abstract',
          'doi',
          'date',
          'publication',
          'url',
          'tags',
          'addTags',
          'removeTags',
          'collections',
          'addCollections',
          'removeCollections',
        ])
        const itemKey = key(q.key)
        const { item } = await call({ op: 'detail', lib, key: itemKey }, caller)
        requireInput(item.type !== 'note', 'Cannot edit notes with updateItem')
        const patch = { op: 'update', lib, key: itemKey, version: item.version }
        if (q.title !== undefined) patch.title = field(q.title, 500)
        if (q.authors !== undefined) patch.authors = strList(q.authors, 60, 200)
        if (q.abstract !== undefined) patch.abstract = field(q.abstract, 100000)
        if (q.doi !== undefined) patch.doi = field(q.doi, 512)
        if (q.date !== undefined) patch.date = field(q.date, 100)
        if (q.publication !== undefined) patch.publication = field(q.publication, 300)
        if (q.url !== undefined) patch.url = field(q.url, 1000)
        if (q.tags !== undefined || q.addTags !== undefined || q.removeTags !== undefined) {
          let nextTags = q.tags !== undefined ? strList(q.tags, 60, 120) : [...(item.tags || [])]
          if (q.addTags !== undefined) {
            for (const t of strList(q.addTags, 60, 120)) if (!nextTags.includes(t)) nextTags.push(t)
          }
          if (q.removeTags !== undefined) {
            const drop = new Set(strList(q.removeTags, 60, 120))
            nextTags = nextTags.filter((t) => !drop.has(t))
          }
          patch.tags = nextTags
        }
        if (
          q.collections !== undefined ||
          q.addCollections !== undefined ||
          q.removeCollections !== undefined
        ) {
          let nextCols =
            q.collections !== undefined
              ? strList(q.collections, 60, 8).map(key)
              : [...(item.collections || [])]
          if (q.addCollections !== undefined) {
            for (const c of strList(q.addCollections, 60, 8).map(key))
              if (!nextCols.includes(c)) nextCols.push(c)
          }
          if (q.removeCollections !== undefined) {
            const drop = new Set(strList(q.removeCollections, 60, 8).map(key))
            nextCols = nextCols.filter((c) => !drop.has(c))
          }
          patch.collections = nextCols
        }
        const server = await ensureServer(lib)
        await call({ ...patch, server, confirm: true }, caller)
        return { ok: true, library: lib, key: itemKey }
      }
      case 'trashItem':
      case 'restoreItem': {
        await requireWrite()
        fields(q, ['lib', 'key'])
        const itemKey = key(q.key)
        const trash = q.op === 'trashItem'
        const { item } = await call({ op: 'detail', lib, key: itemKey }, caller)
        const server = await ensureServer(lib)
        await call(
          {
            op: q.op,
            lib,
            key: itemKey,
            version: item.version,
            ...(trash ? { confirmTrash: true } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { ok: true, library: lib, key: itemKey, trashed: trash }
      }
      case 'addNote': {
        await requireWrite()
        fields(q, ['lib', 'key', 'text', 'tags'])
        const itemKey = key(q.key)
        const text = field(q.text, 30000)
        requireInput(text.trim(), 'Note text is required')
        const server = await ensureServer(lib)
        const created = await call(
          {
            op: 'note',
            lib,
            key: itemKey,
            text,
            ...(q.tags !== undefined ? { tags: strList(q.tags, 40, 120) } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { library: lib, key: created.key, parentItem: itemKey }
      }
      case 'updateNote': {
        await requireWrite()
        fields(q, ['lib', 'key', 'text', 'tags'])
        const noteKey = key(q.key)
        const text = q.text !== undefined ? field(q.text, 30000) : undefined
        const tags = q.tags !== undefined ? strList(q.tags, 40, 120) : undefined
        requireInput(text !== undefined || tags !== undefined, 'Specify text and/or tags to update')
        const server = await ensureServer(lib)
        await call(
          {
            op: 'updateNote',
            lib,
            key: noteKey,
            ...(text !== undefined ? { text } : {}),
            ...(tags !== undefined ? { tags } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { ok: true, library: lib, key: noteKey }
      }
      case 'trashNote':
      case 'restoreNote': {
        await requireWrite()
        fields(q, ['lib', 'key'])
        const noteKey = key(q.key)
        const trash = q.op === 'trashNote'
        const server = await ensureServer(lib)
        await call(
          {
            op: q.op,
            lib,
            key: noteKey,
            ...(trash ? { confirmTrash: true } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { ok: true, library: lib, key: noteKey, trashed: trash }
      }
      case 'addRelated':
      case 'removeRelated': {
        await requireWrite()
        fields(q, ['lib', 'keyA', 'keyB'])
        const keyA = key(q.keyA),
          keyB = key(q.keyB)
        requireInput(keyA !== keyB, 'Cannot relate an item to itself')
        const server = await ensureServer(lib)
        const res = await call(
          { op: q.op, lib, keyA, keyB, server, confirm: true },
          caller,
        )
        return { ok: true, library: lib, keyA, keyB, changed: res?.changed !== false }
      }
      case 'addAnnotation': {
        await requireWrite()
        fields(q, ['lib', 'file', 'type', 'page', 'rects', 'color', 'text', 'comment', 'label', 'tags', 'top'])
        const fileKey = key(q.file)
        const type = field(q.type || 'highlight', 20)
        requireInput(['highlight', 'underline', 'image', 'note'].includes(type))
        const pageNum = number(q.page ?? 1, 100000)
        requireInput(pageNum > 0)
        requireInput(Array.isArray(q.rects) && q.rects.length >= 1 && q.rects.length <= 200)
        const color = field(q.color || '#ffd400', 16)
        const top =
          q.top !== undefined
            ? number(q.top, 99999)
            : Math.max(0, Math.min(99999, Math.round(Number(q.rects[0]?.[1]) || 0)))
        const server = await ensureServer(lib)
        const created = await call(
          {
            op: 'mark',
            lib,
            key: fileKey,
            type,
            page: pageNum - 1,
            rects: q.rects,
            top,
            color,
            label: q.label !== undefined ? field(q.label, 64) : String(pageNum),
            text: q.text !== undefined ? field(q.text, 20000) : '',
            comment: q.comment !== undefined ? field(q.comment, 20000) : '',
            ...(q.tags !== undefined ? { tags: strList(q.tags, 40, 120) } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { library: lib, key: created.key, file: fileKey }
      }
      case 'updateAnnotation': {
        await requireWrite()
        fields(q, ['lib', 'file', 'key', 'comment', 'color', 'tags', 'text', 'markType'])
        const fileKey = key(q.file),
          markKey = key(q.key)
        const existing = await findAnnotation(lib, fileKey, markKey, false)
        const server = await ensureServer(lib)
        await call(
          {
            op: 'comment',
            lib,
            file: fileKey,
            key: markKey,
            version: existing.version,
            ...(q.comment !== undefined ? { comment: field(q.comment, 20000) } : {}),
            ...(q.color !== undefined ? { color: field(q.color, 16) } : {}),
            ...(q.tags !== undefined ? { tags: strList(q.tags, 40, 120) } : {}),
            ...(q.text !== undefined ? { text: field(q.text, 20000) } : {}),
            ...(q.markType !== undefined ? { markType: field(q.markType, 20) } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { ok: true, library: lib, file: fileKey, key: markKey }
      }
      case 'trashAnnotation':
      case 'restoreAnnotation': {
        await requireWrite()
        fields(q, ['lib', 'file', 'key'])
        const fileKey = key(q.file),
          markKey = key(q.key)
        const trash = q.op === 'trashAnnotation'
        const existing = await findAnnotation(lib, fileKey, markKey, !trash)
        const server = await ensureServer(lib)
        await call(
          {
            op: trash ? 'trashMark' : 'restoreMark',
            lib,
            file: fileKey,
            key: markKey,
            version: existing.version,
            ...(trash ? { confirmTrash: true } : {}),
            server,
            confirm: true,
          },
          caller,
        )
        return { ok: true, library: lib, file: fileKey, key: markKey, trashed: trash }
      }
      case 'stagePdf': {
        await requireWrite(['uploadAttachments'])
        fields(q, ['lib', 'id', 'size', 'offset', 'data', 'final', 'cancel'])
        requireInput(lib === 'users/0', 'PDF upload is supported for personal library (users/0) only')
        return call(
          {
            op: 'stagePDF',
            lib,
            ...(q.id !== undefined ? { id: field(q.id, 128) } : {}),
            ...(q.size !== undefined ? { size: number(q.size, Number.MAX_SAFE_INTEGER) } : {}),
            offset: number(q.offset ?? 0, Number.MAX_SAFE_INTEGER),
            ...(typeof q.final === 'boolean' ? { final: q.final } : {}),
            ...(q.cancel === true ? { cancel: true } : { data: field(q.data || '', 360000) }),
          },
          caller,
        )
      }
      case 'attachPdf': {
        await requireWrite(['uploadAttachments'])
        fields(q, ['lib', 'key', 'pdf'])
        requireInput(lib === 'users/0', 'PDF upload is supported for personal library (users/0) only')
        const itemKey = key(q.key)
        requireInput(q.pdf && typeof q.pdf === 'object' && !Array.isArray(q.pdf))
        const server = await ensureServer(lib)
        const attached = await call(
          { op: 'attachPDF', lib, key: itemKey, pdf: q.pdf, server, confirm: true },
          caller,
        )
        return { library: lib, key: itemKey, attachmentKey: attached.key }
      }
      case 'graphDump': {
        fields(q, ['lib', 'collection', 'descendants', 'limit'])
        const collection = q.collection !== undefined ? key(q.collection) : ''
        const descendants =
          collection && q.descendants === true ? await resolveDescendants(lib, collection) : []
        const limit = q.limit !== undefined ? Math.max(1, Math.min(160, number(q.limit, 160))) : 80
        const [{ items }, cols] = await Promise.all([
          call({ op: 'graphItems', lib, collection, descendants, limit }, caller),
          call({ op: 'collections', lib }, caller).catch(() => []),
        ])
        const scope = graphScopeKey(lib, collection)
        const existingAi = await loadAiGraph(scope)
        const scopeName = collection ? cols.find((c) => c.key === collection)?.name || collection : 'My Library'
        return {
          library: lib,
          scope,
          scopeName,
          count: items.length,
          nodes: items,
          existingAi,
        }
      }
      case 'graphSave': {
        await requireWrite()
        fields(q, ['lib', 'collection', 'graph'])
        const collection = q.collection !== undefined ? key(q.collection) : ''
        const scope = graphScopeKey(lib, collection)
        const saved = await saveAiGraph(scope, q.graph)
        return {
          ok: true,
          library: lib,
          scope,
          clusters: saved.clusters.length,
          edges: saved.edges.length,
          gaps: saved.gaps.length,
        }
      }
      default:
        throw Error('Unsupported operation')
    }
  }
}
