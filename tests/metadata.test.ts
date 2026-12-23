import assert from 'node:assert/strict'
import { test } from 'node:test'
import { client } from '../src/zotero/client.mjs'

const id = (n) => String(n).padStart(8, 'A')
const library = { type: 'user', id: 42 }
function item(n, itemType = 'journalArticle', fields = {}, meta = {}) {
  const key = id(n)
  return { key, version: 1, library, data: { key, itemType, title: `Title ${n}`, ...fields }, meta }
}
const parent = item(
  1,
  'journalArticle',
  {
    publicationTitle: 'Journal',
    publisher: 'Press',
    date: '2024',
    dateAdded: '2024-03-02T00:00:00Z',
    tags: [{ tag: 'test' }, { tag: '#one' }],
    collections: [id(70)],
    extra: 'titleTranslation: Translated title\nrate: 4',
    relations: {
      'dc:relation': [
        `http://zotero.org/users/42/items/${id(2)}`,
        `http://zotero.org/users/43/items/${id(3)}`,
        `http://zotero.org/groups/42/items/${id(3)}`,
        `https://other.invalid/users/42/items/${id(3)}`,
        `http://zotero.org/users/42/items/${id(99)}`,
      ],
    },
  },
  { numChildren: 3, creatorSummary: 'Li et al.', parsedDate: '2024-04' },
)
const pdf = item(11, 'attachment', {
  parentItem: id(1),
  contentType: 'application/pdf',
  lastRead: 1700000000,
  path: '/hidden/storage/test.pdf',
})
const epub = item(12, 'attachment', {
  parentItem: id(1),
  contentType: 'application/epub+zip',
  lastRead: 1710000000,
})
const note = item(13, 'note', {
  parentItem: id(1),
  title: undefined,
  note: '<div><p>Read &amp; review</p><p>Other line</p></div>',
})
const mark = item(14, 'annotation', { parentItem: id(12), annotationText: 'not emitted' })
const unrelatedMark = item(15, 'annotation', { parentItem: id(20) })
const sibling = item(2)

function fixture(records, reportedTotal?) {
  const calls = []
  const call = client(async (input, opts) => {
    assert.equal(opts.method, 'GET')
    const { pathname, searchParams: q } = new URL(input)
    calls.push([pathname, Object.fromEntries(q)])
    const direct = pathname.match(/\/items\/([A-Z0-9]{8})(\/children)?$/)
    let rows = records
    if (direct) {
      if (!direct[2]) return Response.json(rows.find((r) => r.key === direct[1]))
      rows = rows.filter((r) => r.data.parentItem === direct[1])
    } else if (pathname.endsWith('/top')) {
      rows = rows.filter((r) => !r.data.parentItem)
    }
    if (q.has('itemKey')) {
      const keys = q.get('itemKey').split(',')
      rows = rows.filter((r) => keys.includes(r.key) || keys.includes(r.data.parentItem))
    }
    if (q.has('itemType'))
      rows = rows.filter((r) => q.get('itemType').split(' || ').includes(r.data.itemType))
    if (q.has('q')) rows = rows.filter((r) => r.data.title?.includes(q.get('q')))
    if (q.has('tag')) rows = rows.filter((r) => r.data.tags?.some((t) => t.tag === q.get('tag')))
    const start = Number(q.get('start') || 0)
    return Response.json(rows.slice(start, start + Number(q.get('limit') || 100)), {
      headers: { 'Total-Results': String(reportedTotal ?? rows.length) },
    })
  })
  return { call, calls }
}

test('recent reading filters missing timestamps before pagination and reuses attachment metadata', async () => {
  const { call, calls } = fixture([parent, sibling, pdf, epub])
  const q = { op: 'list', enriched: true, columns: ['lastRead', 'pdf'], sort: 'lastRead', recent: true }
  const recent = await call(q)
  assert.equal(recent.total, 1)
  assert.equal(recent.items[0].key, parent.key)
  assert.equal(recent.items[0].pdf, true)
  assert.equal(calls.length, 2)
  assert.deepEqual((await call({ ...q, start: 40 })).items, [])
})

test('subcollection membership is exact, deduplicated before sorting, tags and pagination', async () => {
  const records = [
    parent,
    sibling,
    ...Array.from({ length: 50 }, (_, i) => item(100 + i, 'book', { collections: [id(70), id(71)] })),
  ]
  const { call } = fixture(records)
  for (const sort of ['title', 'tagCount']) {
    const result = await call({
      op: 'list',
      enriched: true,
      columns: ['title'],
      collection: id(70),
      descendants: [id(71)],
      sort,
      start: 40,
    })
    assert.equal(result.total, 51)
    assert.equal(result.items.length, 11)
    assert.deepEqual(result.scopedTags.tags, ['test', '#one'])
  }
  await assert.rejects(
    call({ op: 'list', enriched: true, collection: id(70), descendants: ['../bad'] }),
    /分类范围无效/,
  )
})

test('enriched metadata batches Zotero child items and annotation parents, normalizes last read', async () => {
  const { call, calls } = fixture([parent, sibling, pdf, epub, note, mark, unrelatedMark])
  const { items } = await call({
    op: 'list',
    enriched: true,
    columns: [
      'lastRead',
      'pdf',
      'noteCount',
      'annotationCount',
      'tagCount',
      'type',
      'publication',
      'publisher',
      'rating',
      'titleTranslation',
    ],
  })
  assert.equal(items[0].lastRead, new Date(1710000000000).toISOString())
  assert.equal(items[0].dateAdded, '2024-03-02T00:00:00.000Z')
  assert.equal(items[0].pdf, true)
  assert.equal(items[0].annotationCount, 1)
  assert.equal(items[0].noteCount, 1)
  assert.equal(items[0].tagCount, 1)
  assert.deepEqual(items[0].hashTags, ['one'])
  assert.equal(items[0].rating, 4)
  assert.equal(items[0].titleTranslation, 'Translated title')
  assert.equal(items[0].publication, 'Journal')
  assert.equal(items[0].publisher, 'Press')
  assert.equal(items[0].type, 'journalArticle')
  assert.equal(items[1].lastRead, null)
  assert.equal(items[1].pdf, false)
  assert.equal(items[1].noteCount, 0)
  assert.equal(calls.length, 3)
  assert.equal(calls[1][1].itemKey, `${parent.key},${sibling.key}`)
  assert.equal(calls[2][1].itemKey, `${pdf.key},${epub.key}`)
  assert.doesNotMatch(JSON.stringify(items), /hidden|not emitted/)
})

test('derived sort scans filtered results before paging, honors direction and uses stable key ties', async () => {
  const records = Array.from({ length: 125 }, (_, i) =>
    item(i + 1000, 'journalArticle', {
      tags: [{ tag: 'filter' }],
      date: String(2020 + (i % 3)),
    }),
  )
  records.push(item(10, 'journalArticle', { title: 'Filtered out', tags: [{ tag: 'filter' }] }))
  const { call, calls } = fixture(records.reverse())
  for (const direction of ['asc', 'desc']) {
    const q = {
      op: 'list',
      enriched: true,
      columns: ['year'],
      sort: 'year',
      search: 'Title',
      collection: id(85),
      tag: 'filter',
      direction,
    }
    const result = await call({ ...q, start: 40 })
    const keys = records
      .filter((r) => r.data.title !== 'Filtered out')
      .sort(
        (a, b) =>
          (Number(a.data.date) - Number(b.data.date)) * (direction === 'asc' ? 1 : -1) ||
          a.key.localeCompare(b.key),
      )
      .slice(40, 80)
      .map((r) => r.key)
    assert.equal(result.total, 125)
    assert.deepEqual(
      result.items.map((row) => row.key),
      keys,
    )
  }
  assert.deepEqual(
    calls.map(([path, { start, q, tag }]) => [path, start, q, tag]),
    ['0', '100', '0', '100'].map((start) => [
      `/api/users/0/collections/${id(85)}/items/top`,
      start,
      'Title',
      'filter',
    ]),
  )
  await assert.rejects(
    fixture(records, 2001).call({ op: 'list', enriched: true, sort: 'tagCount' }),
    /2000/,
  )
})

test('# tag column sorts by Style captions rather than count or full path', async () => {
  const { call } = fixture([
    item(1, 'journalArticle', { tags: [{ tag: '#a/zebra' }] }),
    item(2, 'journalArticle', { tags: [{ tag: '#z/apple' }, { tag: '#z/orange' }] }),
    item(3, 'journalArticle', { tags: [{ tag: 'ordinary' }] }),
  ])
  const q = { op: 'list', enriched: true, columns: ['tagCount'], sort: 'tagCount' }
  const asc = await call({ ...q, direction: 'asc' })
  assert.deepEqual(
    asc.items.map((row) => row.hashTags),
    [['apple', 'orange'], ['zebra'], []],
  )
  const desc = await call({ ...q, direction: 'desc' })
  assert.deepEqual(
    desc.items.map((row) => row.tagCount),
    [1, 2, 0],
  )
})

test('legacy shape remains and native sorts/page filters delegate without unnecessary child fetches', async () => {
  const { call, calls } = fixture([parent])
  const legacy = await call({ op: 'list', enriched: 'true' })
  assert.deepEqual(Object.keys(legacy.items[0]), [
    'key',
    'title',
    'type',
    'authors',
    'date',
    'pdf',
    'dateAdded',
    'dateModified',
    'tags',
    'creator',
    'year',
  ])
  await call({
    op: 'list',
    enriched: true,
    columns: ['title', 'type'],
    sort: 'type',
    direction: 'desc',
    start: 80,
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1][1], { start: '80', limit: '40', sort: 'itemType', direction: 'desc' })
})

test('detail preserves old payload, resolves only canonical same-library related keys and projects compact media', async () => {
  const { call, calls } = fixture([parent, sibling, pdf, epub, note, mark])
  const old = await call({ op: 'detail', key: parent.key })
  const detail = await call({ op: 'detail', enriched: true, key: parent.key })
  assert.deepEqual(Object.keys(old), ['item', 'files', 'notes'])
  assert.deepEqual(detail.files, old.files)
  assert.equal(detail.notes, old.notes)
  assert.deepEqual(
    detail.attachments.map((a) => [a.key, a.pdf]),
    [
      [pdf.key, true],
      [epub.key, false],
    ],
  )
  assert.deepEqual(detail.noteItems, [{ key: note.key, title: 'Read & review', note: note.data.note }])
  assert.deepEqual(detail.related, [{ key: sibling.key, title: sibling.data.title }])
  assert.deepEqual(detail.item.collections, [id(70)])
  assert.deepEqual(detail.item.tags, ['test', '#one'])
  assert.equal(detail.item.creator, 'Li et al.')
  assert.equal(detail.item.year, '2024')
  assert.ok(detail.item.fields.some((field) => field.label === '期刊' && field.value === 'Journal'))
  assert.equal(calls.at(-1)[1].itemKey, `${sibling.key},${id(99)}`)
  assert.doesNotMatch(JSON.stringify(detail), /hidden|other\.invalid|not emitted/)
})

test('a derived sort computes child values across pages even if that column is hidden', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => item(i + 1000))
  const last = rows.at(-1)
  const attachment = item(10, 'attachment', { parentItem: last.key, lastRead: 1710000000 })
  const { call, calls } = fixture([...rows, attachment])
  const result = await call({
    op: 'list',
    enriched: true,
    sort: 'lastRead',
    direction: 'desc',
    columns: ['title'],
  })
  assert.equal(result.items[0].key, last.key)
  assert.ok(!Object.hasOwn(result.items[0], 'lastRead'))
  assert.equal(calls.filter((c) => c[1].itemType === 'attachment').length, 3)
})
