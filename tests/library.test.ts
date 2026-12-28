import { test, assert } from 'orca/testing'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { client, markPayload, tagList } from '../src/zotero/client.mjs'
import { pdfReceiver } from '../src/zotero/stage.mjs'
import { stagedPDF } from '../src/zotero/attachments.mjs'
import { collectionTree } from '../ui/library/collections.mjs'
import { englishError } from '../ui/shared/error-en.mjs'
import { parseStyle, normalizePalette, styleSettings, saveStyleSettings } from '../src/zotero/style.mjs'

const mark = {
  op: 'mark',
  server: 'A',
  confirm: true,
  key: 'FILE1234',
  page: 3,
  top: 120,
  label: 'iv',
  rects: [[45, 51, 105, 72]],
  type: 'highlight',
  text: 'a phrase',
  comment: 'example',
  color: '#ffd400',
}
function fake(options = {}) {
  const calls = []
  const fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url),
      payload = init.body && JSON.parse(init.body)
    assert.equal(init.redirect, 'error')
    assert.equal(new URL(url).origin, 'http://127.0.0.1:23119')
    calls.push({ pathname, searchParams, init, payload })
    const ok = (data, status = 200, headers = {}) =>
      new Response(JSON.stringify(data), { status, headers: { 'Zotero-Server-ID': 'A', ...headers } })
    if (pathname === '/api/') return ok({})
    if (pathname.endsWith('/groups')) return ok([{ id: 1, data: { name: 'Team' } }])
    if (pathname.endsWith('/collections') && init.method === 'GET')
      return ok([
        {
          key: 'ABCD1234',
          data: { name: 'Category', parentCollection: 'ROOT1234' },
          meta: { numItems: 12 },
        },
      ])
    if (pathname.endsWith('/items/top'))
      return ok([{ key: 'ABCD1234', data: { title: 'Paper', itemType: 'journalArticle' } }], 200, {
        'Total-Results': '47',
      })
    if (pathname.endsWith('/items/HI123456') && init.method === 'GET')
      return ok({
        key: 'HI123456',
        version: options.version ?? 17,
        data: { ...markPayload(mark), ...options.data },
      })
    if (pathname.endsWith('/children'))
      return ok([
        {
          key: 'HI123456',
          version: 33,
          data: {
            parentItem: 'FILE1234',
            itemType: 'annotation',
            annotationPosition: JSON.stringify({ pageIndex: 3, rects: mark.rects }),
            annotationText: mark.text,
            ...options.data,
          },
        },
        { key: 'NO123456', data: { itemType: 'note' } },
      ])
    if (pathname.endsWith('/file/view/url'))
      return new Response(options.url, { headers: { 'Zotero-Server-ID': 'A' } })
    if (pathname === '/api/local/authorize')
      return options.deny ? ok({}, 403) : ok({ key: 'one-time', remember: false })
    if (init.method === 'POST')
      return options.fail
        ? ok({ failed: { 0: { message: 'not allowed' } } })
        : ok({ successful: { 0: { key: 'NEW12345' } } })
    if (init.method === 'PATCH')
      return options.conflict
        ? ok({}, 412)
        : new Response(null, { status: 204, headers: { 'Zotero-Server-ID': 'A' } })
    throw Error('unexpected request ' + pathname)
  }
  return { call: client(fetcher), calls }
}

test('Library navigation, proper escaping, item counts and child annotation positions', async () => {
  const { call, calls } = fake()
  const { groups } = await call({ op: 'connect' })
  assert.equal(groups[0].id, 'groups/1')
  const folders = await call({ op: 'collections' })
  assert.deepEqual(folders[0], { key: 'ABCD1234', name: 'Category', parent: 'ROOT1234', count: 12 })
  assert.equal(calls.at(-1).searchParams.get('sort'), 'title')
  assert.equal(calls.at(-1).searchParams.get('direction'), 'asc')
  const data = await call({
    op: 'list',
    lib: 'groups/1',
    collection: 'ABCD1234',
    search: 'a&b',
    tag: '123中文',
    start: 40,
  })
  assert.equal(data.total, 47)
  assert.equal(data.items[0].title, 'Paper')
  assert.equal(calls.at(-1).pathname, '/api/groups/1/collections/ABCD1234/items/top')
  assert.equal(calls.at(-1).searchParams.get('q'), 'a&b')
  const { marks } = await call({ op: 'annotations', key: 'FILE1234' })
  assert.equal(calls.at(-1).searchParams.get('itemType'), 'annotation')
  assert.equal(marks.length, 1)
  assert.deepEqual(marks[0].position.rects, mark.rects)
  assert.equal(
    calls.some((c) => c.init.method !== 'GET'),
    false,
  )
})

test('Zotero tree keeps parent paths, duplicate names and source order even with missing or cyclic parents', () => {
  const rows = [
    { key: 'a', parent: 'b', name: '同名' },
    { key: 'b', parent: '', name: '图像' },
    { key: 'c', parent: '', name: '资料' },
    { key: 'd', parent: 'c', name: '同名' },
    { key: 'e', parent: 'd', name: '细分' },
    { key: 'f', parent: 'missing', name: '单独' },
  ]
  const { flat, byId } = collectionTree(rows)
  assert.deepEqual(
    flat.map((x) => x.key),
    ['b', 'a', 'c', 'd', 'e', 'f'],
  )
  assert.equal(byId.get('e').path, '资料 / 同名 / 细分')
  assert.equal(byId.get('e').depth, 2)
  assert.equal(byId.get('f').parent, '')
  assert.equal(collectionTree([{ ...rows[0] }, { ...rows[1], parent: 'a' }]).flat.length, 2)
})

test('Writes are opt-in and server-bound; one-time token requested for each write', async () => {
  const { call, calls } = fake()
  await assert.rejects(call(mark))
  await call({ op: 'connect' })
  await assert.rejects(call({ ...mark, confirm: false }))
  await assert.rejects(call({ ...mark, server: 'other' }))
  assert.equal(calls.length, 2)
  assert.deepEqual(await call(mark), { key: 'NEW12345' })
  assert.equal(calls.at(-1).init.headers['Zotero-API-Key'], 'one-time')
  assert.equal(calls.at(-2).init.headers['Zotero-Server-ID'], 'A')
  assert.equal(calls.at(-1).payload[0].parentItem, 'FILE1234')
  assert.deepEqual(JSON.parse(calls.at(-1).payload[0].annotationPosition), {
    pageIndex: 3,
    rects: mark.rects,
  })
  await call({ ...mark, op: 'comment', version: 17, key: 'HI123456', file: mark.key })
  assert.equal(calls.at(-1).payload.version, 17)
  assert.equal(calls.at(-1).init.method, 'PATCH')
  assert.equal(calls.filter((c) => c.pathname.endsWith('/authorize')).length, 2)
})

test('Annotation edits keep the original version and send only the changed fields', async () => {
  const { call, calls } = fake()
  await call({ op: 'connect' })
  const q = { op: 'comment', server: 'A', confirm: true, version: 17, key: 'HI123456', file: mark.key }
  await assert.rejects(call({ ...q, color: 'red' }))
  await assert.rejects(call(q))
  assert.ok(calls.every((c) => c.init.method === 'GET'))
  await call({ ...q, color: '#12abcd' })
  assert.deepEqual(calls.at(-1).payload, { version: 17, annotationColor: '#12abcd' })
  await call({ ...q, comment: '', text: 'updated' })
  assert.deepEqual(calls.at(-1).payload, {
    version: 17,
    annotationText: 'updated',
    annotationComment: '',
  })
})

test('Refusal, version conflict and per-record API failures are surfaced; no retries', async () => {
  for (const options of [{ deny: true }, { conflict: true }, { fail: true }]) {
    const { call, calls } = fake(options)
    await call({ op: 'connect' })
    await assert.rejects(
      call(
        options.conflict
          ? { ...mark, op: 'comment', version: 17, key: 'HI123456', file: mark.key }
          : mark,
      ),
    )
    assert.equal(calls.length, options.deny ? 3 : options.conflict ? 5 : 4)
  }
})

const edit = { op: 'comment', server: 'A', confirm: true, key: 'HI123456', file: mark.key, version: 17 }
const trash = { ...edit, op: 'trashMark', confirmTrash: true }
test('Only a confirmed, current annotation can enter trash; no permanent DELETE or parent changes', async () => {
  for (const data of [
    { itemType: 'attachment' },
    { itemType: 'journalArticle' },
    { itemType: 'note' },
    { parentItem: 'OTHER001' },
    { annotationIsExternal: true },
    { deleted: 1 },
  ]) {
    const { call, calls } = fake({ data })
    await call({ op: 'connect' })
    await assert.rejects(call(trash))
    await assert.rejects(call({ ...edit, tags: 'changed' }))
    assert.ok(calls.every((c) => c.init.method === 'GET'))
  }
  const { call, calls } = fake()
  await call({ op: 'connect' })
  for (const bad of [
    { file: undefined },
    { version: 18 },
    { confirmTrash: false },
    { confirm: false },
    { server: 'B' },
    { op: 'restoreMark' },
  ])
    await assert.rejects(call({ ...trash, ...bad }))
  assert.ok(calls.every((c) => c.init.method === 'GET'))
  await call({ ...trash, tags: 'bad', comment: 'ignore' })
  assert.equal(calls.at(-1).pathname, '/api/users/0/items/HI123456')
  assert.equal(calls.at(-1).init.method, 'PATCH')
  assert.deepEqual(calls.at(-1).payload, { version: 17, deleted: 1 })
  assert.ok(!calls.some((c) => c.init.method === 'DELETE'))
})
test('Trashed annotations stay out of normal reads and can be restored with a new version', async () => {
  const { call, calls } = fake({ version: 33, data: { deleted: 1 } })
  await call({ op: 'connect' })
  const q = { op: 'annotations', key: mark.key }
  const basic = await call(q)
  assert.deepEqual(basic.marks, [])
  assert.ok(!basic.trashed)
  const result = await call({ ...q, includeTrashed: true })
  assert.equal(calls.at(-1).searchParams.get('includeTrashed'), '1')
  assert.equal(result.trashed[0].key, edit.key)
  assert.equal(result.marks.length, 0)
  await assert.rejects(call({ ...edit, op: 'restoreMark' }))
  await call({ ...edit, op: 'restoreMark', version: 33 })
  assert.deepEqual(calls.at(-1).payload, { version: 33, deleted: 0 })
  assert.equal(calls.at(-1).init.method, 'PATCH')
})
test('Edit tags, swap highlight and underline, or redraw just the area without creating a new item', async () => {
  const region = { page: 1, label: 'ii', rects: [[1, 2, 3, 4]], top: 20 }
  const { call, calls } = fake({ data: { tags: [{ tag: 'auto', type: 1 }, { tag: 'old' }] } })
  await call({ op: 'connect' })
  await call({ ...edit, tags: 'auto\nnew\nnew', markType: 'underline' })
  assert.deepEqual(calls.at(-1).payload, {
    version: 17,
    tags: [{ tag: 'auto', type: 1 }, { tag: 'new' }],
    annotationType: 'underline',
  })
  await call({ ...edit, tags: '' })
  assert.deepEqual(calls.at(-1).payload.tags, [])
  await assert.rejects(call({ ...edit, region }))
  await assert.rejects(call({ ...edit, markType: 'image' }))
  const area = fake({ data: { annotationType: 'image' } })
  await area.call({ op: 'connect' })
  await assert.rejects(area.call({ ...edit, text: 'not allowed' }))
  await assert.rejects(area.call({ ...edit, region: { ...region, rects: [[1, 2, 1, 3]] } }))
  await area.call({ ...edit, region })
  const request = area.calls.at(-1)
  assert.equal(request.init.method, 'PATCH')
  assert.deepEqual(request.payload, {
    version: 17,
    annotationPosition: JSON.stringify({ pageIndex: 1, rects: region.rects }),
    annotationSortIndex: '00001|000000|00020',
    annotationPageLabel: 'ii',
  })
})

test('Zotero Style labels and underline tags are read strictly as data', () => {
  const value = JSON.stringify(
    JSON.stringify([
      ['背景', '#FFD400'],
      ['skip', 'url(x)'],
    ]),
  )
  const style = parseStyle(
    `user_pref("extensions.zotero.zoterostyle.annotationColors", ${value});\r\nuser_pref("extensions.zotero.zoterostyle.function.addColorNameTag.enable", true);\r\nthrow Error();`,
  )
  assert.deepEqual(style, { palette: [{ name: '背景', color: '#ffd400' }], tag: true })
  const payload = markPayload({ ...mark, type: 'underline', colorName: style.palette[0].name })
  assert.equal(payload.annotationType, 'underline')
  assert.equal(payload.annotationText, mark.text)
  assert.deepEqual(payload.tags, [{ tag: '背景' }])
})

test('Sticky notes use one Zotero annotation rectangle, no quoted text and require a comment', () => {
  const q = { ...mark, type: 'note', comment: 'Reminder', rects: [[2, 3, 20, 21]] }
  const note = markPayload(q)
  assert.equal(note.annotationType, 'note')
  assert.equal(note.annotationText, undefined)
  assert.equal(note.annotationComment, 'Reminder')
  assert.deepEqual(JSON.parse(note.annotationPosition).rects, q.rects)
  assert.throws(() => markPayload({ ...q, comment: ' ' }))
  assert.throws(() => markPayload({ ...q, rects: [...q.rects, ...q.rects] }))
})

test('Child notes normalize CRLF line endings and new backend errors map to English', async () => {
  const { call, calls } = fake()
  await call({ op: 'connect' })
  await call({ op: 'note', server: 'A', confirm: true, key: 'PAPER001', text: 'line 1\r\nline 2' })
  assert.equal(calls.at(-1).payload[0].note, '<p>line 1<br>line 2</p>')
  assert.equal(englishError('不支持的标注类型'), 'Unsupported annotation type.')
  assert.equal(englishError('分类范围无效'), 'Invalid collection scope.')
  assert.equal(
    englishError('请选择本机或已在 Orca 配对的远程环境'),
    'Select this device or a paired remote Orca environment.',
  )
  assert.equal(
    englishError('请在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」'),
    'Enable “Allow other applications on this computer to communicate with Zotero” in Zotero Settings → Advanced.',
  )
  assert.equal(
    englishError('请至少保留 1 个有效颜色（最多 24 个）'),
    'Keep between 1 and 24 valid colors.',
  )
})

test('Custom annotation color palette supports arbitrary counts (1-24), persistence, validation, and reset', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-palette-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.throws(() => normalizePalette([]))
  assert.throws(() =>
    normalizePalette(Array.from({ length: 25 }, () => ({ color: '#ffd400', name: '' }))),
  )
  assert.throws(() => normalizePalette([{ color: 'red', name: 'bad' }]))

  const saved = await saveStyleSettings(
    {
      palette: [
        { color: '#FF0000', name: ' 重点 ' },
        { color: '#00cc88', name: '' },
        { color: '#3366ff', name: '方法' },
      ],
      tag: true,
    },
    dir,
  )
  assert.equal(saved.custom, true)
  assert.equal(saved.tag, true)
  assert.deepEqual(saved.palette, [
    { color: '#ff0000', name: '重点' },
    { color: '#00cc88', name: '' },
    { color: '#3366ff', name: '方法' },
  ])
  const reloaded = await styleSettings(dir)
  assert.deepEqual(reloaded, saved)

  const reset = await saveStyleSettings({ reset: true }, dir)
  assert.equal(reset.custom, false)
})

test('Reject malformed paths and annotation geometry before contacting Zotero', async () => {
  const { call, calls } = fake()
  await assert.rejects(call({ op: 'pdf', key: '../other' }))
  await assert.rejects(call({ op: 'list', lib: '../' }))
  assert.throws(() => markPayload({ ...mark, rects: [[50, 20, 40, 90]] }))
  assert.throws(() => markPayload({ ...mark, page: -1 }))
  assert.equal(markPayload({ ...mark, type: 'image' }).annotationText, undefined)
  assert.equal(calls.length, 0)
})

test('PDF transfer is chunked, bound to one caller, and rejects URLs and non-PDFs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-pdf-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '文章.pdf'),
    url = pathToFileURL(path).href
  const { call } = fake({ url }),
    req = { op: 'pdf', key: 'FILE1234' }
  await assert.rejects(fake({ url: 'https://example.org/remote.pdf' }).call(req))
  await writeFile(path, 'not a pdf')
  await assert.rejects(call(req))
  const bytes = Buffer.from('%PDF-1.4\n' + 'a'.repeat(1024 * 1024) + '\n%%EOF')
  await writeFile(path, bytes)
  const { id, size } = await call(req)
  assert.equal(size, bytes.length)
  const q = { op: 'chunk', id, offset: 0 }
  await assert.rejects(call(q, { panel: { id: 'other' } }))
  const reply = await call(q)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 1024 * 1024)
  const first = Buffer.from(reply.data, 'base64')
  assert.equal(first.length, 720 * 1024)
  const end = Buffer.from((await call({ ...q, offset: first.length })).data, 'base64')
  assert.ok(Buffer.concat([first, end]).equals(bytes))
})

test('PDF staging validates magic, chunks and SHA-256 locally; importPaper creates item with confirmation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-stage-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stage = pdfReceiver(dir)
  const pdf = Buffer.from('%PDF-1.4\nhello world\n%%EOF')
  await assert.rejects(
    stage({ size: 5, offset: 0, data: Buffer.from('plain').toString('base64') }, 'p1'),
    /有效的 PDF/,
  )
  const part1 = await stage({ size: pdf.length, offset: 0, data: pdf.subarray(0, 10).toString('base64') }, 'p1')
  assert.ok(part1.id)
  await assert.rejects(
    stage({ id: part1.id, offset: 10, data: pdf.subarray(10).toString('base64') }, 'other-panel'),
    /暂存已过期/,
  )
  const done = await stage({ id: part1.id, offset: 10, data: pdf.subarray(10).toString('base64') }, 'p1')
  assert.equal(done.size, pdf.length)
  assert.match(done.hash, /^[a-f0-9]{64}$/)
  const loaded = await stagedPDF(done, dir)
  assert.ok(loaded.bytes.equals(pdf))
  await loaded.cleanup()

  const { call, calls } = fake()
  await call({ op: 'connect' })
  await assert.rejects(
    call({ op: 'importPaper', server: 'A', confirm: false, paper: { title: 'Unconfirmed' } }),
  )
  const created = await call({
    op: 'importPaper',
    server: 'A',
    confirm: true,
    paper: { title: 'Preprint Title', arxiv: '2501.12345', authors: ['Ada Lovelace'], tags: ['ai', 'ml'] },
  })
  assert.equal(created.key, 'NEW12345')
  const post = calls.at(-1).payload[0]
  assert.equal(post.itemType, 'preprint')
  assert.equal(post.archiveID, '2501.12345')
  assert.equal(post.title, 'Preprint Title')
  assert.deepEqual(post.tags, [{ tag: 'ai' }, { tag: 'ml' }])
})

test('tagList supports arrays, newline strings, empty clearing, metadata preservation and validation', () => {
  const prev = [{ tag: 'auto', type: 1 }, { tag: 'old' }]
  assert.deepEqual(tagList(['auto', 'new', ' new ', ''], prev), [{ tag: 'auto', type: 1 }, { tag: 'new' }])
  assert.deepEqual(tagList('auto\r\nnew\nnew', prev), [{ tag: 'auto', type: 1 }, { tag: 'new' }])
  assert.deepEqual(tagList([], prev), [])
  assert.deepEqual(tagList('', prev), [])
  assert.throws(() => tagList(123, prev))
  assert.throws(() => tagList([123], prev))
  assert.throws(() => tagList(['a'.repeat(251)], prev))
  assert.throws(() => tagList(Array.from({ length: 201 }, (_, i) => `t${i}`), prev))
})

test('updateCollection, deleteCollection, notes CRUD, related links, authors update and listTrash work with Zotero 10 headers and safety checks', async () => {
  const calls = []
  const state = {
    collections: new Map([
      ['COLROOT1', { key: 'COLROOT1', version: 10, data: { key: 'COLROOT1', name: 'Root', parentCollection: false }, meta: { numItems: 0, numCollections: 1 } }],
      ['COLSUB01', { key: 'COLSUB01', version: 11, data: { key: 'COLSUB01', name: 'Sub', parentCollection: 'COLROOT1' }, meta: { numItems: 0, numCollections: 0 } }],
      ['COLFULL1', { key: 'COLFULL1', version: 12, data: { key: 'COLFULL1', name: 'FullRoot', parentCollection: false }, meta: { numItems: 0, numCollections: 1 } }],
      ['COLFULL2', { key: 'COLFULL2', version: 13, data: { key: 'COLFULL2', name: 'FullSub', parentCollection: 'COLFULL1' }, meta: { numItems: 2, numCollections: 0 } }],
      ['COLOTHR1', { key: 'COLOTHR1', version: 14, data: { key: 'COLOTHR1', name: 'Other', parentCollection: false }, meta: { numItems: 0, numCollections: 0 } }],
    ]),
    items: new Map([
      [
        'ITEMAAA1',
        {
          key: 'ITEMAAA1',
          version: 5,
          library: { type: 'user', id: 99 },
          data: {
            key: 'ITEMAAA1',
            itemType: 'journalArticle',
            title: 'Paper A',
            tags: [{ tag: 'keep', type: 1 }],
            relations: { 'owl:sameAs': 'http://example.org/x' },
          },
        },
      ],
      [
        'ITEMBBB2',
        {
          key: 'ITEMBBB2',
          version: 6,
          library: { type: 'user', id: 99 },
          data: {
            key: 'ITEMBBB2',
            itemType: 'journalArticle',
            title: 'Paper B',
            tags: [],
            relations: {},
          },
        },
      ],
      [
        'NOTEAAA1',
        {
          key: 'NOTEAAA1',
          version: 2,
          library: { type: 'user', id: 99 },
          data: {
            key: 'NOTEAAA1',
            itemType: 'note',
            parentItem: 'ITEMAAA1',
            note: '<p>Hello &amp; world<br>Line 2</p>',
            tags: [{ tag: 'memo', type: 1 }],
            deleted: 0,
          },
        },
      ],
    ]),
  }
  const ok = (data, status = 200, headers = {}) =>
    new Response(status === 204 ? null : JSON.stringify(data), {
      status,
      headers: { 'Zotero-Server-ID': 'S1', ...headers },
    })
  const fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url)
    const payload = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, pathname, searchParams, headers: init.headers, payload })
    if (pathname === '/api/') return ok({})
    if (pathname === '/api/users/0/groups') return ok([])
    if (pathname === '/api/local/authorize') return ok({ key: 'tok-1', remember: true })
    if (pathname === '/api/users/0/collections' && init.method === 'GET')
      return ok([...state.collections.values()])
    const colMatch = pathname.match(/^\/api\/users\/0\/collections\/([A-Z0-9]{8})$/)
    if (colMatch) {
      const k = colMatch[1]
      const row = state.collections.get(k)
      if (!row) return ok('Not found', 404)
      if (init.method === 'GET') return ok(row)
      if (init.method === 'PATCH') {
        row.version += 1
        if (payload.name !== undefined) row.data.name = payload.name
        if (payload.parentCollection !== undefined) row.data.parentCollection = payload.parentCollection
        return ok(null, 204)
      }
      if (init.method === 'DELETE') {
        if (init.headers['If-Unmodified-Since-Version'] !== String(row.version))
          return ok('Precondition required', 428)
        state.collections.delete(k)
        return ok(null, 204)
      }
    }
    if (pathname === '/api/users/0/items/trash' && init.method === 'GET') {
      return ok(
        [{ key: 'TRASH001', version: 9, data: { key: 'TRASH001', itemType: 'journalArticle', title: 'Old Paper', deleted: 1 } }],
        200,
        { 'Total-Results': '1' },
      )
    }
    if (pathname === '/api/users/0/items/ITEMAAA1/children' && init.method === 'GET') {
      return ok([state.items.get('NOTEAAA1')])
    }
    const itemMatch = pathname.match(/^\/api\/users\/0\/items\/([A-Z0-9]{8})$/)
    if (itemMatch) {
      const row = state.items.get(itemMatch[1])
      if (!row) return ok('Not found', 404)
      if (init.method === 'GET') return ok(row)
      if (init.method === 'PATCH') {
        row.version += 1
        if (payload.tags !== undefined) row.data.tags = payload.tags
        if (payload.creators !== undefined) row.data.creators = payload.creators
        if (payload.note !== undefined) row.data.note = payload.note
        if (payload.deleted !== undefined) row.data.deleted = payload.deleted
        if (payload.relations !== undefined) row.data.relations = payload.relations
        return ok(null, 204)
      }
    }
    if (pathname === '/api/users/0/items' && init.method === 'POST') {
      return ok({ successful: { 0: { key: 'NEWNOTE1' } } })
    }
    throw Error(`unexpected ${init.method} ${pathname}`)
  }

  const call = client(fetcher)
  await call({ op: 'connect' })

  // 1. update item with array tags, empty tags, and array authors
  await call({
    op: 'update',
    server: 'S1',
    confirm: true,
    key: 'ITEMAAA1',
    version: 5,
    tags: ['keep', 'added'],
    authors: ['Ada Lovelace', 'Grace Hopper'],
  })
  assert.deepEqual(calls.at(-1).payload.tags, [{ tag: 'keep', type: 1 }, { tag: 'added' }])
  assert.deepEqual(calls.at(-1).payload.creators, [
    { creatorType: 'author', name: 'Ada Lovelace' },
    { creatorType: 'author', name: 'Grace Hopper' },
  ])
  await call({ op: 'update', server: 'S1', confirm: true, key: 'ITEMAAA1', version: 6, tags: [] })
  assert.deepEqual(calls.at(-1).payload.tags, [])

  // 2. updateCollection rename, reparent, move to root, and cycle guards
  await assert.rejects(
    call({ op: 'updateCollection', server: 'S1', confirm: true, key: 'COLROOT1', parent: 'COLROOT1' }),
    /自己的子分类/,
  )
  await assert.rejects(
    call({ op: 'updateCollection', server: 'S1', confirm: true, key: 'COLROOT1', parent: 'COLSUB01' }),
    /移动到其子分类下/,
  )
  await assert.rejects(
    call({ op: 'updateCollection', server: 'S1', confirm: true, key: 'COLROOT1', parent: 'MISSING1' }),
    /目标父分类不存在/,
  )
  await call({
    op: 'updateCollection',
    server: 'S1',
    confirm: true,
    key: 'COLSUB01',
    name: 'Renamed Sub',
    parent: false,
  })
  assert.deepEqual(calls.at(-1).payload, { version: 11, name: 'Renamed Sub', parentCollection: false })
  await call({
    op: 'updateCollection',
    server: 'S1',
    confirm: true,
    key: 'COLSUB01',
    parent: 'COLROOT1',
  })
  assert.equal(calls.at(-1).payload.parentCollection, 'COLROOT1')

  // 3. deleteCollection: non-empty descendant refused without force, succeeds with force; empty subtree succeeds
  await assert.rejects(
    call({ op: 'deleteCollection', server: 'S1', confirm: true, confirmDelete: true, key: 'COLFULL1' }),
    /--force/,
  )
  const forced = await call({
    op: 'deleteCollection',
    server: 'S1',
    confirm: true,
    confirmDelete: true,
    key: 'COLFULL1',
    force: true,
  })
  assert.equal(forced.ok, true)
  assert.equal(forced.deletedSubcollections, 1)
  assert.equal(calls.at(-1).method, 'DELETE')
  assert.equal(calls.at(-1).headers['If-Unmodified-Since-Version'], '12')

  const emptySubtree = await call({
    op: 'deleteCollection',
    server: 'S1',
    confirm: true,
    confirmDelete: true,
    key: 'COLROOT1',
  })
  assert.equal(emptySubtree.ok, true)
  assert.equal(emptySubtree.deletedSubcollections, 1)

  // 4. notes list, add with tags, update, trash, restore
  const listed = await call({ op: 'notes', key: 'ITEMAAA1' })
  assert.equal(listed.notes.length, 1)
  assert.equal(listed.notes[0].text, 'Hello & world\nLine 2')
  const addedNote = await call({
    op: 'note',
    server: 'S1',
    confirm: true,
    key: 'ITEMAAA1',
    text: 'New note',
    tags: ['reading'],
  })
  assert.equal(addedNote.key, 'NEWNOTE1')
  assert.deepEqual(calls.at(-1).payload[0].tags, [{ tag: 'reading' }])
  await call({
    op: 'updateNote',
    server: 'S1',
    confirm: true,
    key: 'NOTEAAA1',
    text: 'Edited',
    tags: ['memo', 'extra'],
  })
  assert.equal(calls.at(-1).payload.note, '<p>Edited</p>')
  assert.deepEqual(calls.at(-1).payload.tags, [{ tag: 'memo', type: 1 }, { tag: 'extra' }])
  await assert.rejects(
    call({ op: 'updateNote', server: 'S1', confirm: true, key: 'ITEMAAA1', text: 'Not a note' }),
    /笔记条目/,
  )
  await call({ op: 'trashNote', server: 'S1', confirm: true, confirmTrash: true, key: 'NOTEAAA1' })
  assert.equal(calls.at(-1).payload.deleted, 1)
  await call({ op: 'restoreNote', server: 'S1', confirm: true, key: 'NOTEAAA1' })
  assert.equal(calls.at(-1).payload.deleted, 0)

  // 5. addRelated & removeRelated bidirectional updates
  await assert.rejects(
    call({ op: 'addRelated', server: 'S1', confirm: true, keyA: 'ITEMAAA1', keyB: 'ITEMAAA1' }),
    /自身/,
  )
  const relAdd = await call({
    op: 'addRelated',
    server: 'S1',
    confirm: true,
    keyA: 'ITEMAAA1',
    keyB: 'ITEMBBB2',
  })
  assert.equal(relAdd.changed, true)
  assert.deepEqual(state.items.get('ITEMAAA1').data.relations, {
    'owl:sameAs': 'http://example.org/x',
    'dc:relation': 'http://zotero.org/users/99/items/ITEMBBB2',
  })
  assert.deepEqual(state.items.get('ITEMBBB2').data.relations, {
    'dc:relation': 'http://zotero.org/users/99/items/ITEMAAA1',
  })
  // Idempotent second add
  const relDup = await call({
    op: 'addRelated',
    server: 'S1',
    confirm: true,
    keyA: 'ITEMAAA1',
    keyB: 'ITEMBBB2',
  })
  assert.equal(relDup.changed, false)
  // Remove clears dc:relation while preserving other RDF keys
  const relRem = await call({
    op: 'removeRelated',
    server: 'S1',
    confirm: true,
    keyA: 'ITEMAAA1',
    keyB: 'ITEMBBB2',
  })
  assert.equal(relRem.changed, true)
  assert.deepEqual(state.items.get('ITEMAAA1').data.relations, { 'owl:sameAs': 'http://example.org/x' })
  assert.deepEqual(state.items.get('ITEMBBB2').data.relations, {})

  // 6. listTrash
  const trashed = await call({ op: 'listTrash', start: 0 })
  assert.equal(trashed.total, 1)
  assert.equal(trashed.items[0].key, 'TRASH001')
})
