import { styleColumns } from './style-columns.mjs'
const pageSize = 40
const sortLimit = 2000
const validKey = (key) => typeof key === 'string' && /^[A-Z0-9]{8}$/.test(key)
const data = (row) => row.data || row
const rowKey = (row) => row.key || data(row).key
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const styleKeys = [
  'tagCount',
  'impactFactor',
  'status',
  'rating',
  'brief',
  'readingTime',
  'journalTags',
  'titleTranslation',
]
const nativeSort = new Map([
  ['title', 'title'],
  ['creator', 'creator'],
  ['type', 'itemType'],
  ['date', 'date'],
  ['dateAdded', 'dateAdded'],
  ['dateModified', 'dateModified'],
  ['publisher', 'publisher'],
  ['publication', 'publicationTitle'],
])
const columns = new Set([
  ...nativeSort.keys(),
  'year',
  'lastRead',
  'extra',
  'pdf',
  'noteCount',
  'feed',
  'tags',
  'annotationCount',
  ...styleKeys,
])
const text = (value, length = 500) => (typeof value === 'string' ? value.slice(0, length) || null : null)

function iso(value) {
  // attachmentLastRead is rounded Unix seconds in Zotero 10, unlike the ISO bibliographic timestamps.
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    value *= value < 1e12 ? 1000 : 1
  } else if (typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:[T ]|$)/.test(value)) {
    value = value.replace(' ', 'T')
    if (value.includes('T') && !/(Z|[+-]\d\d:?\d\d)$/i.test(value)) value += 'Z'
  } else return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

const latest = (a, b) => (!a || (b && b > a) ? b : a)
// Zotero schema base-field aliases, also used by the Local API's native sort.
const date = (d) => d.date || d.dateDecided || d.dateEnacted || d.issueDate
const year = (d, meta) => String(meta?.parsedDate || date(d) || '').match(/\b[1-9]\d{3}\b/)?.[0] || null
const publication = (d) =>
  d.publicationTitle ||
  d.bookTitle ||
  d.proceedingsTitle ||
  d.websiteTitle ||
  d.blogTitle ||
  d.forumTitle ||
  d.encyclopediaTitle ||
  d.dictionaryTitle ||
  d.programTitle ||
  d.sessionTitle
const publisher = (d) =>
  d.publisher ||
  d.university ||
  d.institution ||
  d.company ||
  d.distributor ||
  d.network ||
  d.label ||
  d.studio ||
  d.repository

async function page(request, path, params) {
  const response = await request(path + '?' + params)
  const rows = await response.json()
  const header = response.headers.get('Total-Results')
  return { rows, total: header == null ? null : Number(header) }
}

async function scan(request, path, filters, max = Infinity, project = (row) => row) {
  const rows = []
  const params = new URLSearchParams(filters)
  params.set('limit', '100')
  for (let start = 0; ; ) {
    params.set('start', start)
    const batch = await page(request, path, params)
    start += batch.rows.length
    if (start > max || batch.total > max) throw Error(`当前筛选结果超过 ${max} 条，请缩小范围再排序`)
    for (const row of batch.rows) rows.push(project(row))
    if (!batch.rows.length || (batch.total !== null ? start >= batch.total : batch.rows.length < 100))
      return rows
  }
}

// Zotero 10's itemKey scope expands to child rows on /items (not /items/top).
// First gather direct notes and attachments, then use attachment keys to gather annotations.
async function byKeys(request, items, keys, filters = {}, project) {
  const unique = [...new Set(keys.filter(validKey))]
  const out = []
  for (let offset = 0; offset < unique.length; offset += 50) {
    const batch = await scan(
      request,
      items,
      {
        ...filters,
        itemKey: unique.slice(offset, offset + 50).join(','),
      },
      Infinity,
      project,
    )
    for (const row of batch) out.push(row)
  }
  return out
}

const lastRead = (row) => iso(data(row).lastRead ?? row.meta?.lastRead)
async function childStats(request, items, rows, wanted, isPDF) {
  const notes = wanted.has('noteCount'),
    reads = wanted.has('lastRead')
  const pdf = wanted.has('pdf'),
    marks = wanted.has('annotationCount')
  if (!notes && !reads && !pdf && !marks) return new Map()
  const byParent = new Map(
    rows.map((row) => [
      rowKey(row),
      {
        noteCount: 0,
        annotationCount: 0,
        lastRead: lastRead(row),
        pdf: isPDF(data(row)) || row.links?.attachment?.attachmentType === 'application/pdf',
      },
    ]),
  )
  const parents = rows
    .filter(
      (row) =>
        data(row).itemType !== 'attachment' &&
        data(row).itemType !== 'note' &&
        data(row).itemType !== 'annotation' &&
        row.meta?.numChildren !== 0 &&
        (notes || reads || marks || !byParent.get(rowKey(row)).pdf),
    )
    .map(rowKey)
  const attachmentParent = new Map(
    rows.filter((row) => data(row).itemType === 'attachment').map((row) => [rowKey(row), rowKey(row)]),
  )
  const attachments = reads || pdf || marks
  const children = await byKeys(
    request,
    items,
    parents,
    { itemType: notes && attachments ? 'attachment || note' : notes ? 'note' : 'attachment' },
    (row) => {
      const d = data(row)
      return {
        key: rowKey(row),
        parent: d.parentItem,
        type: d.itemType,
        pdf: isPDF(d),
        lastRead: lastRead(row),
      }
    },
  )
  for (const child of children) {
    const stats = byParent.get(child.parent)
    if (!stats) continue
    if (child.type === 'note') stats.noteCount++
    if (child.type === 'attachment') {
      stats.pdf ||= child.pdf
      stats.lastRead = latest(stats.lastRead, child.lastRead)
      attachmentParent.set(child.key, child.parent)
    }
  }
  if (marks) {
    const annotationParents = await byKeys(
      request,
      items,
      [...attachmentParent.keys()],
      { itemType: 'annotation' },
      (row) => (data(row).itemType === 'annotation' ? data(row).parentItem : null),
    )
    for (const parent of annotationParents) {
      const stats = byParent.get(attachmentParent.get(parent))
      if (stats) stats.annotationCount++
    }
  }
  return byParent
}

function styleValue(value) {
  if (typeof value === 'string') return text(value)
  if (Array.isArray(value))
    return value
      .slice(0, 20)
      .map((part) => text(part, 100))
      .filter(Boolean)
  if (typeof value === 'boolean' || Number.isFinite(value)) return value
  return null
}

async function enrich(request, items, rows, wanted, legacyListRow, isPDF, readStats) {
  const style = styleKeys.some((k) => wanted.has(k)) ? styleColumns : null
  const stats =
    readStats && !wanted.has('noteCount') && !wanted.has('annotationCount')
      ? readStats
      : await childStats(request, items, rows, wanted, isPDF)
  return rows.map((row) => {
    const d = data(row),
      base = legacyListRow(row),
      child = stats.get(rowKey(row))
    const tags = (d.tags || []).map((t) => t.tag).filter((tag) => typeof tag === 'string' && tag)
    const extra = {
      publisher: text(publisher(d)),
      publication: text(publication(d)),
      extra: text(d.extra, 2000),
      lastRead: child?.lastRead ?? null,
      noteCount: child?.noteCount ?? null,
      annotationCount: child?.annotationCount ?? null,
      feed: text(d.feed || (row.library?.type === 'feed' && row.library.name)),
    }
    const styleData = style?.(d)
    for (const k of styleKeys) if (wanted.has(k)) extra[k] = styleValue(styleData?.[k])
    const visible = Object.fromEntries(Object.entries(extra).filter(([k]) => wanted.has(k)))
    // Use the full untruncated values for local ordering, even though the panel preview is bounded.
    const values = {
      ...base,
      ...visible,
      extra: d.extra,
      tags,
      year: year(d, row.meta),
      pdf: child?.pdf ?? base.pdf,
      ...(wanted.has('tagCount') ? { tagCount: styleData?.hashTags } : {}),
    }
    return {
      values,
      item: {
        ...base,
        ...visible,
        creator: text(base.creator),
        date: text(date(d)),
        year: values.year,
        dateAdded: iso(base.dateAdded),
        dateModified: iso(base.dateModified),
        pdf: values.pdf,
        tags: base.tags.map((tag) => text(tag, 80)).filter(Boolean),
        ...(wanted.has('tagCount') ? { hashTags: styleValue(styleData?.hashTags) } : {}),
      },
    }
  })
}

function compare(a, b, direction, key) {
  let x = a.values[key],
    y = b.values[key]
  if (Array.isArray(x)) x = x.join('\u0001')
  if (Array.isArray(y)) y = y.join('\u0001')
  const xMissing = x == null || x === '',
    yMissing = y == null || y === ''
  if (xMissing !== yMissing) return xMissing ? 1 : -1
  const order = xMissing
    ? 0
    : typeof x === 'number' && typeof y === 'number'
      ? x - y
      : collator.compare(String(x), String(y))
  return order * (direction === 'asc' ? 1 : -1) || collator.compare(a.item.key, b.item.key)
}

function withinPanelLimit(result) {
  if (Buffer.byteLength(JSON.stringify(result)) > 1000 * 1024) {
    throw Error('Zotero 数据超出面板响应大小限制')
  }
  return result
}

export async function enrichedList({ request, path, items, params, q, legacyListRow, isPDF }) {
  const sort = columns.has(q.sort) ? q.sort : 'dateModified'
  const requested = new Set(Array.isArray(q.columns) ? q.columns.filter((k) => columns.has(k)) : columns)
  const start = Number(params.get('start'))
  const direction = ['asc', 'desc'].includes(q.direction)
    ? q.direction
    : ['date', 'dateAdded', 'dateModified', 'lastRead', 'year'].includes(sort)
      ? 'desc'
      : 'asc'
  const native = nativeSort.get(sort)
  params.set('direction', direction)
  params.set('sort', native || 'dateModified')
  let filtered, readStats
  if (q.collection && q.descendants?.length) {
    if (!Array.isArray(q.descendants) || ![q.collection, ...q.descendants].every(validKey))
      throw Error('分类范围无效')
    const scope = new Set([q.collection, ...q.descendants])
    filtered = (await scan(request, path, params, sortLimit)).filter((row) =>
      row.data.collections?.some((id) => scope.has(id)),
    )
  }
  if (q.recent === true) {
    const candidates = filtered || (await scan(request, path, params, sortLimit))
    readStats = await childStats(request, items, candidates, new Set(['lastRead']), isPDF)
    filtered = candidates.filter((row) => readStats.get(rowKey(row))?.lastRead)
  }
  function limited(result) {
    if (filtered) {
      const tags = new Set()
      let bytes = 0,
        truncated = false
      outer: for (const row of filtered)
        for (const { tag } of row.data.tags || []) {
          if (!tag || tags.has(tag)) continue
          bytes += Buffer.byteLength(JSON.stringify(tag)) + 1
          if (tags.size >= 2000 || bytes > 128 * 1024) {
            truncated = true
            break outer
          }
          tags.add(tag)
        }
      result.scopedTags = { tags: [...tags], truncated }
    }
    return withinPanelLimit(result)
  }
  if (native) {
    const result = filtered
      ? { rows: filtered.slice(start, start + pageSize), total: filtered.length }
      : await page(request, path, params)
    const enriched = await enrich(
      request,
      items,
      result.rows,
      requested,
      legacyListRow,
      isPDF,
      readStats,
    )
    return limited({
      items: enriched.map((row) => row.item),
      total: result.total ?? result.rows.length,
    })
  }

  const rows = filtered || (await scan(request, path, params, sortLimit))
  // Only compute expensive child-derived sort values across the whole result set; fill
  // other requested columns on the visible page, reusing the sort column below.
  const sorted = await enrich(request, items, rows, new Set([sort]), legacyListRow, isPDF, readStats)
  const order = sorted.sort((a, b) => compare(a, b, direction, sort))
  const originals = new Map(rows.map((row) => [rowKey(row), row]))
  const window = order.slice(start, start + pageSize)
  const showSort = requested.delete(sort) || sort === 'pdf'
  // Sorting on attachment data has already resolved PDF availability.
  const reusePDF = ['lastRead', 'annotationCount', 'pdf'].includes(sort)
  if (reusePDF) requested.delete('pdf')
  const visible = await enrich(
    request,
    items,
    window.map((r) => originals.get(r.item.key)),
    requested,
    legacyListRow,
    isPDF,
    readStats,
  )
  return limited({
    items: visible.map((r, i) => {
      if (showSort) {
        r.item[sort] = window[i].item[sort]
        if (sort === 'tagCount') r.item.hashTags = window[i].item.hashTags
      }
      if (reusePDF) r.item.pdf = window[i].item.pdf
      return r.item
    }),
    total: rows.length,
  })
}

const fieldNames = {
  title: '题名',
  shortTitle: '短标题',
  abstractNote: '摘要',
  date: '日期',
  publicationTitle: '期刊',
  bookTitle: '书名',
  proceedingsTitle: '会议论文集标题',
  conferenceName: '会议名称',
  series: '系列',
  seriesTitle: '系列标题',
  seriesNumber: '系列编号',
  seriesText: '系列文本',
  publisher: '出版社',
  place: '出版地',
  volume: '卷',
  issue: '期',
  edition: '版次',
  pages: '页码',
  numPages: '总页数',
  numberOfVolumes: '卷数',
  language: '语言',
  DOI: 'DOI',
  ISBN: 'ISBN',
  ISSN: 'ISSN',
  journalAbbreviation: '期刊简称',
  url: '网址',
  accessDate: '访问日期',
  archive: '档案',
  archiveLocation: '档案位置',
  libraryCatalog: '文库编目',
  callNumber: '索书号',
  rights: '版权',
  extra: '其他',
  dateAdded: '添加日期',
  dateModified: '修改日期',
  university: '大学',
  institution: '机构',
  department: '院系',
  thesisType: '学位论文类型',
  reportType: '报告类型',
  reportNumber: '报告编号',
  encyclopediaTitle: '百科全书名称',
  dictionaryTitle: '词典名称',
  websiteTitle: '网站标题',
  websiteType: '网站类型',
  blogTitle: '博客标题',
  forumTitle: '论坛标题',
  postType: '帖子类型',
  repository: '存储库',
  repositoryLocation: '存储库位置',
  versionNumber: '版本号',
  programmingLanguage: '编程语言',
  citationKey: '引用键',
  originalDate: '原始日期',
  originalPublisher: '原出版者',
  originalPublisherPlace: '原出版地',
  dateDecided: '判决日期',
  dateEnacted: '颁布日期',
  issueDate: '发行日期',
  sessionTitle: '会议届次',
  programTitle: '节目标题',
  company: '公司',
  distributor: '发行商',
  network: '广播网络',
  label: '厂牌',
  studio: '制作公司',
  medium: '媒介',
  runningTime: '时长',
  genre: '类型',
  format: '格式',
  country: '国家',
  court: '法院',
  docketNumber: '案卷号',
  patentNumber: '专利号',
  legalStatus: '法律状态',
  authority: '主管机关',
  applicationNumber: '申请号',
  filingDate: '申请日期',
  priorityNumbers: '优先权号',
  assignee: '受让人',
  references: '参考文献',
  history: '历史',
  section: '章节',
  artworkSize: '作品尺寸',
  artworkMedium: '作品媒介',
  mapType: '地图类型',
  scale: '比例尺',
  presentationType: '演讲类型',
  meetingName: '会议名称',
  manuscriptType: '手稿类型',
  number: '编号',
  system: '系统',
}

function relatedKeys(row) {
  const links = data(row).relations?.['dc:relation']
  const lib = row.library
  const roots = new Set()
  if (lib?.type === 'group' && Number.isSafeInteger(lib.id) && lib.id > 0) roots.add(`/groups/${lib.id}`)
  if (lib?.type === 'user' && Number.isSafeInteger(lib.id) && lib.id > 0) roots.add(`/users/${lib.id}`)
  // A canonical local user ID can only be inferred from the API's library identity,
  // not from the URL of a relation (which may be cross-library or untrusted).
  try {
    const alternate = new URL(lib?.links?.alternate?.href)
    if (
      alternate.hostname === 'www.zotero.org' &&
      lib.type === 'user' &&
      /^\/users\/local\/[a-z0-9]+$/i.test(alternate.pathname)
    )
      roots.add(alternate.pathname)
  } catch {}
  const keys = []
  for (const link of Array.isArray(links) ? links : typeof links === 'string' ? [links] : []) {
    const uri =
      typeof link === 'string' &&
      link.match(/^https?:\/\/(?:www\.)?zotero\.org(\/[^?#]+)\/items\/([A-Z0-9]{8})$/)
    if (uri && roots.has(uri[1]) && uri[2] !== rowKey(row)) keys.push(uri[2])
  }
  return [...new Set(keys)]
}

function noteTitle(d) {
  if (d.title) return text(d.title)
  if (!d.note) return ''
  const first =
    d.note
      .slice(0, 8000)
      .replace(/<\/(?:h[1-6]|p|li)>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .split('\n')
      .find((line) => line.trim()) || ''
  return first
    .replace(
      /&(amp|lt|gt|quot|apos|nbsp|#39);/g,
      (_, entity) =>
        ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" })[entity],
    )
    .trim()
    .slice(0, 500)
}

export async function enrichedDetail({ row, children, original, request, items, compact, isPDF }) {
  const d = data(row),
    parent = rowKey(row)
  const childrenOfItem = children.filter((child) => data(child).parentItem === parent)
  const attachments = childrenOfItem.filter((child) => data(child).itemType === 'attachment')
  const notes = childrenOfItem.filter((child) => data(child).itemType === 'note')
  const keys = relatedKeys(row)
  const matched = new Map((await byKeys(request, items, keys)).map((x) => [rowKey(x), x]))
  return withinPanelLimit({
    ...original,
    item: {
      ...original.item,
      creator: row.meta?.creatorSummary || original.item.authors || null,
      year: year(d, row.meta),
      dateAdded: iso(d.dateAdded),
      dateModified: iso(d.dateModified),
      fields: Object.entries(fieldNames).flatMap(([k, label]) => {
        const value = ['dateAdded', 'dateModified', 'accessDate'].includes(k)
          ? iso(d[k])
          : text(d[k], 12000)
        return value ? [{ label, value }] : []
      }),
    },
    attachments: (d.itemType === 'attachment' ? [row] : attachments).map((attachment) => {
      const { key, title, type, version } = compact(attachment)
      return {
        key,
        title: title.slice(0, 500),
        type,
        version,
        pdf: isPDF(data(attachment)),
        lastRead: lastRead(attachment),
        contentType: text(data(attachment).contentType, 120),
      }
    }),
    noteItems: notes.map((note) => ({
      key: rowKey(note),
      title: noteTitle(data(note)),
      note: compact(note).note,
    })),
    related: keys
      .filter((key) => matched.has(key))
      .map((key) => ({ key, title: compact(matched.get(key)).title.slice(0, 500) })),
  })
}
