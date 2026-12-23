import { open, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { listSshHosts, readingBridge } from './reading.mjs'
import { createBridgeController } from './bridge/control.mjs'
import { uploadCaptureOverSsh } from './bridge/ssh.mjs'
import { styleSettings, saveStyleSettings } from './style.mjs'
import { createHeadlessManager, createAuthStore } from './zotero-headless.mjs'
import { viewSettings } from './view-settings.mjs'
import { access } from './permissions.mjs'
import { importChat } from './import-chat.mjs'
import { libraryTags } from './tag-api.mjs'
import { pdfReceiver } from './manage/stage.mjs'
import { stagedPDF, uploadPDF } from './manage/attachments.mjs'
import { enrichedList, enrichedDetail } from './metadata.mjs'

const endpoint = 'http://127.0.0.1:23119/api/'
const maxPdf = 100 * 1024 * 1024
// 720 KiB encodes to 960 KiB, leaving room under Orca's 1 MiB JSON reply cap.
const pdfChunk = 720 * 1024
function check(value, msg) {
  if (!value) throw new Error(msg)
}
function key(s) {
  check(typeof s === 'string' && /^[A-Z0-9]{8}$/.test(s), '无效的 Zotero key')
  return s
}
function library(id) {
  check(id === 'users/0' || /^groups\/[1-9]\d*$/.test(id), '无效文库')
  return id
}
function field(s, n = 10000) {
  check(typeof s === 'string' && s.length <= n, '字段过长或格式错误')
  return s
}
function index(x) {
  check(Number.isSafeInteger(x) && x >= 0, '无效索引')
  return x
}
function isPDF(d) {
  return (
    d.itemType === 'attachment' &&
    (d.contentType === 'application/pdf' || /\.pdf$/i.test(d.filename || ''))
  )
}
function compact(item) {
  const d = item.data || item
  return {
    key: item.key || d.key,
    version: item.version ?? d.version,
    type: d.itemType,
    title: d.title || d.filename || d.note?.slice(0, 500) || '',
    collections: d.collections || [],
    authors: (d.creators || [])
      .map((a) => a.name || [a.firstName, a.lastName].filter(Boolean).join(' '))
      .join(', ')
      .slice(0, 2000),
    date: d.date || '',
    publication: d.publicationTitle || d.bookTitle || d.conferenceName || '',
    doi: d.DOI || '',
    url: d.url || '',
    abstract: d.abstractNote || '',
    tags: (d.tags || []).map((t) => t.tag),
    pdf: isPDF(d),
    note: d.note?.slice(0, 45000) || '',
  }
}
function legacyListRow(row) {
  const { key, title, type, authors, date, pdf } = compact(row)
  return {
    key,
    title: (title || '无标题').slice(0, 500),
    type,
    authors,
    date,
    pdf: pdf || row.links?.attachment?.attachmentType === 'application/pdf',
    dateAdded: row.data?.dateAdded || '',
    dateModified: row.data?.dateModified || '',
    tags: (row.data?.tags || [])
      .slice(0, 80)
      .map((t) => t.tag)
      .filter(Boolean),
    creator: row.meta?.creatorSummary || authors,
    year: (row.meta?.parsedDate || date).match(/\d{4}/)?.[0] || '',
  }
}
function annotation(item) {
  const d = item.data || item
  let position = {}
  try {
    position =
      typeof d.annotationPosition === 'string'
        ? JSON.parse(d.annotationPosition)
        : d.annotationPosition || {}
  } catch {}
  return {
    key: item.key,
    version: item.version,
    type: d.annotationType,
    text: d.annotationText || '',
    comment: d.annotationComment || '',
    color: d.annotationColor,
    label: d.annotationPageLabel || '',
    order: d.annotationSortIndex || '',
    external: !!d.annotationIsExternal,
    position: { pageIndex: position.pageIndex, rects: position.rects || [] },
    tags: (d.tags || []).map((t) => t.tag),
  }
}
function tagList(value, previous = []) {
  const existing = new Map(previous.map((t) => [t.tag, t]))
  const names = new Set(
    field(value)
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean),
  )
  return Array.from(names, (tag) => existing.get(tag) || { tag })
}
export function markPayload(q) {
  const page = index(q.page),
    type = q.type
  check(page < 100000 && ['highlight', 'underline', 'image', 'note'].includes(type), '不支持的标注类型')
  check(/^#[0-9a-f]{6}$/i.test(q.color), '无效颜色')
  check(
    Array.isArray(q.rects) &&
      q.rects.length > 0 &&
      q.rects.length <= 200 &&
      q.rects.every(
        (r) =>
          Array.isArray(r) &&
          r.length === 4 &&
          r.every((x) => Number.isFinite(x) && Math.abs(x) < 1e6) &&
          r[0] < r[2] &&
          r[1] < r[3],
      ),
    '请选择页面内的区域',
  )
  const position = JSON.stringify({ pageIndex: page, rects: q.rects })
  const order =
    String(page).padStart(5, '0') + '|000000|' + String(Math.min(99999, index(q.top))).padStart(5, '0')
  const data = {
    itemType: 'annotation',
    parentItem: key(q.key),
    annotationType: type,
    annotationColor: q.color.toLowerCase(),
    annotationComment: field(q.comment),
    annotationPageLabel: field(q.label, 64),
    annotationSortIndex: order,
    annotationPosition: position,
    tags: q.tags !== undefined ? tagList(q.tags) : q.colorName ? [{ tag: field(q.colorName, 60) }] : [],
  }
  if (type === 'highlight' || type === 'underline') data.annotationText = field(q.text, 20000)
  if (type === 'note') check(data.annotationComment.trim() && q.rects.length === 1, '请输入笔记')
  return data
}

// Only paths and verbs assembled here can reach the loopback API. Tokens never cross into the frame.
export function client(fetcher = fetch, { authStore, isHeadless = () => false, onWriteChange } = {}) {
  let server = '',
    remembered = ''
  const pdfFiles = new Map()
  async function request(path, opts = {}) {
    const headers = { 'Zotero-API-Version': '3' }
    if (server) headers['Zotero-Server-ID'] = server
    if (opts.token) headers['Zotero-API-Key'] = opts.token
    const form = opts.body instanceof URLSearchParams,
      binary = Buffer.isBuffer(opts.body)
    if (opts.body)
      headers['Content-Type'] = form
        ? 'application/x-www-form-urlencoded'
        : binary
          ? 'application/octet-stream'
          : 'application/json'
    if (form) headers['If-None-Match'] = '*'
    const res = await fetcher(endpoint + path, {
      method: opts.method || 'GET',
      headers,
      redirect: 'error',
      signal: opts.signal || AbortSignal.timeout(15000),
      body: binary
        ? opts.body
        : form
          ? opts.body.toString()
          : opts.body
            ? JSON.stringify(opts.body)
            : undefined,
    })
    const sid = res.headers.get('Zotero-Server-ID')
    if (server && sid && server !== sid) throw Error('Zotero 实例已切换，请重启插件后重试')
    if (!res.ok) {
      if (res.status === 401) {
        remembered = ''
        if (server && authStore) await authStore.clear(server).catch(() => {})
      }
      const messages = {
        401: '需要重新授权',
        403: opts.method
          ? '授权被拒绝或库只读'
          : '请在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」',
        412: '数据或实例已变更，请刷新后再试',
        429: '请求过于频繁，稍后再试',
      }
      throw Error(messages[res.status] || `Zotero ${res.status}: ${(await res.text()).slice(0, 180)}`)
    }
    if (sid) server = sid
    return res
  }
  async function get(path) {
    return (await request(path)).json()
  }
  async function all(path, limit = 2000) {
    const out = []
    while (out.length < limit) {
      const res = await request(
        path + (path.includes('?') ? '&' : '?') + 'limit=100&start=' + out.length,
      )
      const data = await res.json()
      out.push(...data)
      if (data.length < 100 || out.length >= Number(res.headers.get('Total-Results') || Infinity)) break
    }
    return out
  }
  async function write(path, method, body, q, signal) {
    check(
      server && q.server === server && q.confirm === true,
      '请刷新文库，确认在同一 Zotero 10 实例中写入',
    )
    const timeout = AbortSignal.timeout(100000)
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
    onWriteChange?.(1)
    try {
      let token = remembered || (authStore ? await authStore.get(server) : '')
      const sendWrite = async (keyToken) => {
        const res = await request(path, { method, token: keyToken, body, signal: stop })
        if (method === 'PATCH' || res.status === 204) return { ok: true }
        const result = await res.json()
        if (body instanceof URLSearchParams) return result
        if (result.failed?.[0]) throw Error(result.failed[0].message || 'Zotero 拒绝了写入')
        const id = result.successful?.[0]?.key || result.success?.[0]
        check(id, '无法确认写入结果，请刷新，不要重复提交')
        return { key: id }
      }
      if (token) {
        try {
          const done = await sendWrite(token)
          remembered = token
          return done
        } catch (e) {
          if (e.message !== '需要重新授权') throw e
          token = ''
        }
      }
      if (isHeadless()) {
        throw Error(
          '后台无界面模式无法弹出 Zotero 写入授权窗。请先点「切换到桌面界面」并选择「始终允许」，之后无界面模式下也能直接写入。',
        )
      }
      const auth = await (
        await request('local/authorize', {
          method: 'POST',
          signal: stop,
          body: { appName: 'Orca · Zotero 文献库' },
        })
      ).json()
      check(typeof auth.key === 'string' && auth.key, '未获得本地写入授权')
      token = auth.key
      if (auth.remember) {
        remembered = token
        if (authStore) await authStore.set(server, token).catch(() => {})
      }
      return await sendWrite(token)
    } finally {
      onWriteChange?.(-1)
    }
  }
  const stage = pdfReceiver()
  async function dispatch(q, caller = {}) {
    const owner = caller.panel?.id || 'test'
    const lib = library(q.lib || 'users/0')
    const items = lib + '/items'
    switch (q.op) {
      case 'stagePDF': {
        check(lib === 'users/0', '仅支持个人文库导入')
        return stage(q, owner)
      }
      case 'attachPDF': {
        check(lib === 'users/0', '仅支持个人文库导入')
        const parent = key(q.key)
        const { bytes, cleanup } = await stagedPDF(q.pdf)
        try {
          const attachmentKey = await uploadPDF(parent, bytes, { write, request }, q, caller.signal)
          await cleanup()
          return { key: attachmentKey }
        } catch (e) {
          throw e
        }
      }
      case 'importPaper': {
        check(lib === 'users/0', '仅支持个人文库导入')
        const p = q.paper
        check(p && typeof p === 'object' && !Array.isArray(p), '字段过长或格式错误')
        const title = field(p.title || '', 500).trim()
        check(title, '标题不能为空')
        const staged = q.pdf ? await stagedPDF(q.pdf) : null
        const authors = Array.isArray(p.authors)
          ? p.authors.slice(0, 60).map((name) => field(String(name), 200).trim()).filter(Boolean)
          : field(p.authors || '', 5000)
              .split('\n')
              .map((x) => x.trim())
              .filter(Boolean)
        const arxiv = p.arxiv ? field(String(p.arxiv), 64).trim() : ''
        const data = {
          itemType: arxiv ? 'preprint' : 'journalArticle',
          title,
          creators: authors.map((name) => ({ creatorType: 'author', name })),
          collections: p.collection ? [key(p.collection)] : [],
        }
        if (arxiv) Object.assign(data, { repository: 'arXiv', archiveID: arxiv, extra: 'arXiv: ' + arxiv })
        else if (p.publication) data.publicationTitle = field(String(p.publication), 300)
        if (p.date) data.date = field(String(p.date), 100)
        if (p.doi) data.DOI = field(String(p.doi), 512)
        if (p.abstract) data.abstractNote = field(String(p.abstract), 100000)
        if (Array.isArray(p.tags) && p.tags.length) data.tags = tagList(p.tags)
        if (p.url) {
          const u = new URL(field(String(p.url), 1000))
          check(u.protocol === 'http:' || u.protocol === 'https:', '字段过长或格式错误')
          data.url = u.href
        }
        const created = await write('users/0/items', 'POST', [data], q, caller.signal)
        if (staged) {
          const attachmentKey = await uploadPDF(created.key, staged.bytes, { write, request }, q, caller.signal)
          await staged.cleanup()
          return { key: created.key, attachmentKey }
        }
        return created
      }
      case 'connect': {
        await request('')
        const groups = await get('users/0/groups')
        return {
          server,
          groups: groups.map((g) => ({ id: 'groups/' + g.id, name: g.data?.name || String(g.id) })),
        }
      }
      case 'libraryTags':
        return libraryTags({ request, lib, q })
      case 'collections': {
        const rows = await all(lib + '/collections?sort=title&direction=asc')
        return rows.map((c) => ({
          key: c.key,
          name: c.data.name,
          parent: c.data.parentCollection || '',
          count: c.meta?.numItems ?? null,
        }))
      }
      case 'list': {
        const path =
          q.collection && !(q.enriched === true && q.descendants?.length)
            ? lib + '/collections/' + key(q.collection) + '/items/top'
            : items + '/top'
        const params = new URLSearchParams({
          start: index(q.start || 0),
          limit: 40,
          sort: ['title', 'date', 'creator', 'dateAdded'].includes(q.sort) ? q.sort : 'dateModified',
          direction: ['asc', 'desc'].includes(q.direction)
            ? q.direction
            : ['title', 'creator'].includes(q.sort)
              ? 'asc'
              : 'desc',
        })
        if (q.search) params.set('q', field(q.search, 500))
        if (q.tag) params.set('tag', field(q.tag, 250))
        // Only the panel opts in.
        if (q.enriched === true)
          return enrichedList({ request, path, items, params, q, legacyListRow, isPDF })
        const res = await request(path + '?' + params),
          rows = await res.json()
        return {
          items: rows.map(legacyListRow),
          total: Number(res.headers.get('Total-Results') || rows.length),
        }
      }
      case 'detail': {
        const path = items + '/' + key(q.key),
          row = await get(path),
          item = compact(row)
        const children = ['note', 'attachment'].includes(item.type)
          ? []
          : await all(path + '/children', q.enriched === true ? Infinity : 2000)
        const files = children.filter((x) => x.data.parentItem === q.key && isPDF(x.data)).map(compact)
        if (item.pdf) files.unshift(item)
        const original = {
          item,
          files,
          notes: children
            .filter((x) => x.data.itemType === 'note' && x.data.parentItem === q.key)
            .map((x) => compact(x).note)
            .join('\n')
            .slice(0, 80000),
        }
        return q.enriched === true
          ? enrichedDetail({ row, children, original, request, items, compact, isPDF })
          : original
      }
      case 'annotations': {
        const res = await request(
          // Zotero 10 omits annotations from unfiltered attachment children.
          items +
            '/' +
            key(q.key) +
            '/children?itemType=annotation&limit=50&start=' +
            index(q.start || 0) +
            (q.includeTrashed === true ? '&includeTrashed=1' : ''),
        )
        const rows = await res.json()
        const children = rows.filter(
          (x) => x.data.itemType === 'annotation' && x.data.parentItem === q.key,
        )
        return {
          marks: children.filter((x) => !x.data.deleted).map(annotation),
          ...(q.includeTrashed === true
            ? { trashed: children.filter((x) => x.data.deleted).map(annotation) }
            : {}),
          more:
            rows.length === 50 &&
            (q.start || 0) + 50 < Number(res.headers.get('Total-Results') || Infinity),
        }
      }
      case 'export': {
        check(['bibtex', 'ris'].includes(q.format), '格式不支持')
        return {
          text: await (await request(items + '?itemKey=' + key(q.key) + '&format=' + q.format)).text(),
        }
      }
      case 'pdf': {
        const path = items + '/' + key(q.key)
        const url = new URL((await (await request(path + '/file/view/url')).text()).trim())
        check(url.protocol === 'file:' && !url.host && !url.search && !url.hash, '只支持本机附件')
        const local = fileURLToPath(url)
        check(!local.startsWith('\\\\') && /\.pdf$/i.test(local), '只允许读取 Zotero 返回的本地 PDF')
        const target = await realpath(local)
        check(/\.pdf$/i.test(target), '无效 PDF 文件')
        const handle = await open(target, 'r')
        try {
          const stat = await handle.stat()
          check(stat.isFile() && stat.size <= maxPdf, '仅支持 100 MiB 以内的普通 PDF 文件')
          const header = Buffer.alloc(1024)
          await handle.read(header, 0, 1024, 0)
          check(header.includes('%PDF-'), '文件不是 PDF')
          const id = crypto.randomUUID()
          pdfFiles.set(owner, {
            id,
            target,
            size: stat.size,
            mtime: stat.mtimeMs,
            until: Date.now() + 120000,
          })
          return { id, size: stat.size }
        } finally {
          await handle.close()
        }
      }
      case 'chunk': {
        const pdf = pdfFiles.get(owner)
        check(
          pdf && pdf.id === q.id && pdf.until > Date.now() && index(q.offset) < pdf.size,
          '阅读会话失效，请重新打开',
        )
        const fd = await open(pdf.target, 'r')
        try {
          const stat = await fd.stat()
          check(stat.size === pdf.size && stat.mtimeMs === pdf.mtime, 'PDF 已变更，请重新打开')
          const data = Buffer.alloc(Math.min(pdfChunk, pdf.size - q.offset))
          const { bytesRead } = await fd.read(data, 0, data.length, q.offset)
          check(bytesRead > 0, 'PDF 已被截断')
          return { data: data.subarray(0, bytesRead).toString('base64') }
        } finally {
          await fd.close()
        }
      }
      case 'mark':
        return write(items, 'POST', [markPayload(q)], q, caller.signal)
      case 'trashMark':
      case 'restoreMark':
      case 'comment': {
        check(
          server && q.server === server && q.confirm === true,
          '请刷新文库，确认在同一 Zotero 10 实例中写入',
        )
        const path = items + '/' + key(q.key),
          parent = key(q.file),
          version = index(q.version)
        const trash = q.op === 'trashMark',
          restore = q.op === 'restoreMark'
        if (trash) check(q.confirmTrash === true, '请确认删除这条标注')
        // PATCH only a verified annotation, never its parent, even with a forged/stale key.
        const row = await get(path),
          d = row.data
        check(
          row.key === q.key &&
            d?.itemType === 'annotation' &&
            d.parentItem === parent &&
            !d.annotationIsExternal,
          '标注只读或不属于此附件',
        )
        check(row.version === version && !!d.deleted === restore, '标注已变更，请刷新后再试')
        if (trash || restore)
          return write(path, 'PATCH', { version, deleted: trash ? 1 : 0 }, q, caller.signal)
        const patch = { version }
        if (q.comment !== undefined) patch.annotationComment = field(q.comment)
        if (q.color !== undefined) {
          check(typeof q.color === 'string' && /^#[0-9a-f]{6}$/i.test(q.color), '无效颜色')
          patch.annotationColor = q.color.toLowerCase()
        }
        if (q.tags !== undefined) patch.tags = tagList(q.tags, d.tags)
        if (q.text !== undefined || q.markType !== undefined) {
          const types = ['highlight', 'underline']
          check(
            types.includes(d.annotationType) && (q.markType === undefined || types.includes(q.markType)),
            '仅高亮和下划线可互换',
          )
          if (q.markType !== undefined) patch.annotationType = q.markType
          if (q.text !== undefined) patch.annotationText = field(q.text, 20000)
        }
        if (q.region !== undefined) {
          check(d.annotationType === 'image' && q.region?.rects?.length === 1, '仅区域标注可以重新框选')
          const { page, rects, top, label } = q.region
          const region = markPayload({
            key: parent,
            type: 'image',
            page,
            rects,
            top,
            label,
            color: d.annotationColor,
            comment: '',
          })
          patch.annotationPosition = region.annotationPosition
          patch.annotationSortIndex = region.annotationSortIndex
          patch.annotationPageLabel = region.annotationPageLabel
        }
        check(Object.keys(patch).length > 1, '没有更改')
        return write(path, 'PATCH', patch, q, caller.signal)
      }
      case 'createCollection': {
        const name = field(q.name, 255).trim()
        check(name, '请输入分类名')
        return write(
          lib + '/collections',
          'POST',
          [{ name, parentCollection: q.parent ? key(q.parent) : false }],
          q,
          caller.signal,
        )
      }
      case 'note': {
        const text = field(q.text, 30000).trim()
        check(text, '请输入笔记')
        const note =
          '<p>' +
          text
            .replaceAll('\r\n', '\n')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('\n', '<br>') +
          '</p>'
        return write(
          items,
          'POST',
          [{ itemType: 'note', parentItem: key(q.key), note }],
          q,
          caller.signal,
        )
      }
      case 'article': {
        const title = field(q.title).trim()
        check(title, '标题不能为空')
        const creators = field(q.authors)
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean)
          .map((name) => ({ creatorType: 'author', name }))
        const data = {
          itemType: 'journalArticle',
          title,
          creators,
          publicationTitle: field(q.publication),
          date: field(q.date, 100),
          DOI: field(q.doi, 512),
          collections: q.parent ? [key(q.parent)] : [],
        }
        return write(items, 'POST', [data], q, caller.signal)
      }
      case 'update': {
        const patch = { version: index(q.version) }
        if (q.title !== undefined) {
          patch.title = field(q.title).trim()
          check(patch.title, '标题不能为空')
        }
        if (q.abstract !== undefined) patch.abstractNote = field(q.abstract, 100000)
        if (q.doi !== undefined) patch.DOI = field(q.doi, 512).trim()
        if (q.date !== undefined) patch.date = field(q.date, 100).trim()
        if (q.publication !== undefined) patch.publicationTitle = field(q.publication, 300).trim()
        if (q.url !== undefined) {
          const rawUrl = field(q.url, 1000).trim()
          if (rawUrl) {
            const u = new URL(rawUrl)
            check(u.protocol === 'http:' || u.protocol === 'https:', '字段过长或格式错误')
            patch.url = u.href
          } else patch.url = ''
        }
        if (q.tags !== undefined) {
          const current = await get(items + '/' + key(q.key))
          check(current.version === q.version, '条目已更新，请刷新后重试')
          patch.tags = tagList(q.tags, current.data.tags)
        }
        if (q.collections !== undefined) {
          check(Array.isArray(q.collections), '需要分类列表')
          patch.collections = q.collections.map(key)
        }
        check(Object.keys(patch).length > 1, '没有更改')
        return write(items + '/' + key(q.key), 'PATCH', patch, q, caller.signal)
      }
      case 'trashItem':
      case 'restoreItem': {
        const trash = q.op === 'trashItem'
        if (trash) check(q.confirmTrash === true, '请确认将条目移入回收站')
        const path = items + '/' + key(q.key),
          version = index(q.version)
        const row = await get(path)
        check(row.key === q.key && row.version === version, '条目已更新，请刷新后重试')
        return write(path, 'PATCH', { version, deleted: trash ? 1 : 0 }, q, caller.signal)
      }
      default:
        throw Error('未知操作')
    }
  }
  return dispatch
}
export default function activate(orca) {
  let activeWrites = 0
  const authStore = createAuthStore()
  const headless = createHeadlessManager({
    authStore,
    activeWrites: () => activeWrites,
  })
  const cleanupHeadless = () => headless.disposeSync()
  process.once('exit', cleanupHeadless)
  process.once('SIGTERM', cleanupHeadless)
  process.once('SIGINT', cleanupHeadless)

  const bridge = createBridgeController({ listHosts: listSshHosts })
  bridge.ensureLocalEntry()

  const dispatch = client(fetch, {
      authStore,
      isHeadless: () => headless.isManagedRunning(),
      onWriteChange: (delta) => {
        activeWrites = Math.max(0, activeWrites + delta)
      },
    }),
    reading = readingBridge(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (envId, base64Png, signal) => {
        const alias = await bridge.resolveSshAliasForEnvironment(envId, signal)
        if (!alias)
          throw Error('未找到与该远程环境匹配的 SSH 主机，请在「设置 → 远程 SSH」选择对应 SSH 主机。')
        return uploadCaptureOverSsh(alias, base64Png, { signal })
      },
    )
  orca.panels.handle('zotero', async (q, caller) => {
    try {
      const permission = await access(q, caller)
      if (permission !== undefined) return permission
      if (q.op === 'importChat') return await importChat(q, caller)
      if (q.op === 'styleSettings') return await styleSettings()
      if (q.op === 'saveStyleSettings') return await saveStyleSettings(q)
      if (q.op?.startsWith('bridge')) return await bridge.handle(q, caller)
      if (q.op === 'headlessStatus') return await headless.status()
      if (q.op === 'headlessSave') {
        await headless.saveSettings(q.settings)
        return await headless.status()
      }
      if (q.op === 'headlessStart') return await headless.startHeadless()
      if (q.op === 'headlessStop') return await headless.stopHeadless()
      if (q.op === 'headlessSwitchDesktop') return await headless.switchToDesktop()
      if (q.op === 'headlessClearAuth') {
        await authStore.clear(q.server || undefined)
        return await headless.status()
      }
      if (q.op === 'columns' || q.op === 'saveColumns') return await viewSettings(q)
      if (q.op === 'mark') {
        const { palette, tag } = await styleSettings()
        q = {
          ...q,
          colorName: tag ? palette.find((c) => c.color === q.color?.toLowerCase())?.name : undefined,
        }
      }
      if (q.op === 'connect') {
        const connected = await dispatch(q, caller)
        void bridge.maybeAutoConnect()
        return connected
      }
      return q.op?.startsWith('reading') ? await reading(q, caller) : await dispatch(q, caller)
    } catch (e) {
      return {
        error:
          e.message === 'fetch failed'
            ? '未连接 Zotero。请启动桌面端，在设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」，然后点击刷新。'
            : e.message,
      }
    }
  })
  return () => cleanupHeadless()
}
