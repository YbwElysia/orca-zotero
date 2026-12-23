import { test, assert } from 'orca/testing'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { queries, extractPdfPages } from '../src/ssh/queries.mjs'
import { pdfReceiver } from '../src/zotero/stage.mjs'
import { stagedPDF } from '../src/zotero/attachments.mjs'

function makeSamplePdf(pageText) {
  const body = `BT /F1 12 Tf 40 500 Td (${pageText}) Tj ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n'
  objs.forEach((o, i) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  pdf += `${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}

test('bridge queries support read & write ops, enforce remoteWrite/remoteBridge gates, and protect private fields', async () => {
  const perms = { remoteBridge: true, remoteWrite: true, writeLibrary: true, uploadAttachments: true }
  const seen = []
  const pdfBuf = makeSamplePdf('Transformer Self Attention')
  const call = async (q) => {
    seen.push(q)
    switch (q.op) {
      case 'connect':
        return { server: 'srv-1', groups: [{ id: 'groups/42', name: 'Lab' }] }
      case 'list':
        return { total: 12, items: [{ key: 'ITEM1234', title: 'Attention' }] }
      case 'collections':
        return { collections: [{ key: 'COLL1234', name: 'NLP', parent: '', count: 5 }] }
      case 'libraryTags':
        return { tags: ['#topic/NLP', 'survey'] }
      case 'detail':
        if (q.key === 'NOTE1234') return { item: { key: 'NOTE1234', type: 'note', title: 'Secret' }, files: [] }
        if (q.key === 'FILE1234') return { item: { key: 'FILE1234', type: 'attachment', pdf: true }, files: [] }
        return {
          item: {
            key: 'ITEM1234',
            version: 7,
            title: 'Attention Is All You Need',
            type: 'conferencePaper',
            authors: 'Vaswani et al.',
            date: '2017',
            publication: 'NeurIPS',
            doi: '10.48550/arXiv.1706.03762',
            url: 'https://arxiv.org/abs/1706.03762',
            abstract: 'Dominant sequence transduction models…',
            tags: ['#topic/NLP', 'old-tag'],
            collections: ['COLL1234'],
            localPath: 'C:/private/should-not-leak.pdf',
          },
          files: [{ key: 'FILE1234', title: 'paper.pdf', path: 'C:/private/should-not-leak.pdf' }],
          related: [{ key: 'ITEM5678', title: 'BERT' }],
          notes: 'private child note',
        }
      case 'annotations':
        return {
          marks: [{ key: 'MARK1234', version: 3, type: 'highlight', text: 'quote', comment: 'note' }],
          trashed: [{ key: 'MARK9999', version: 4, type: 'highlight', text: 'old', comment: '' }],
          more: false,
        }
      case 'pdf':
        return { id: 'sess-1', size: pdfBuf.length }
      case 'chunk':
        return { data: pdfBuf.subarray(q.offset).toString('base64') }
      case 'createCollection':
        return { key: 'NEWCOL01' }
      case 'importPaper':
      case 'article':
        return { key: 'NEWITM01' }
      case 'update':
      case 'trashItem':
      case 'restoreItem':
      case 'comment':
      case 'trashMark':
      case 'restoreMark':
        return { ok: true }
      case 'mark':
        return { key: 'NEWMRK01' }
      case 'stagePDF':
        return { id: 'stg-1', hash: 'a'.repeat(64), size: pdfBuf.length }
      case 'attachPDF':
        return { key: 'NEWATT01' }
      default:
        throw Error('unexpected ' + q.op)
    }
  }
  const allowed = async (keys) => {
    for (const k of keys) if (!perms[k]) throw Error(`Permission ${k} disabled`)
  }
  const query = queries(
    call,
    async () => ({ ok: false, status: 404 }),
    extractPdfPages,
    'remote-ssh',
    allowed,
  )

  const st = await query({ op: 'status' })
  assert.equal(st.readOnly, false)
  assert.equal(st.writable, true)
  assert.equal(st.total, 12)
  assert.deepEqual(st.groups, [{ id: 'groups/42', name: 'Lab' }])

  assert.deepEqual(await query({ op: 'collections', lib: 'groups/42' }), {
    collections: [{ key: 'COLL1234', name: 'NLP', parent: '', count: 5 }],
  })
  assert.deepEqual(await query({ op: 'tags', collection: 'COLL1234', descendants: true }), {
    tags: ['#topic/NLP', 'survey'],
  })
  await query({ op: 'recent', start: 0 })
  assert.equal(seen.at(-1).recent, true)

  const item = await query({ op: 'item', key: 'ITEM1234' })
  assert.equal(item.title, 'Attention Is All You Need')
  assert.equal(item.version, 7)
  assert.deepEqual(item.files, [{ key: 'FILE1234', title: 'paper.pdf' }])
  assert.ok(!JSON.stringify(item).includes('should-not-leak'))
  assert.ok(!JSON.stringify(item).includes('private child note'))

  const text = await query({ op: 'text', key: 'FILE1234', page: 1, count: 2 })
  assert.equal(text.source, 'pdfjs')
  assert.equal(text.totalPages, 1)
  assert.ok(text.pages[0].text.includes('Transformer Self Attention'))

  // Write operations: createCollection, addItem, updateItem (merge tags/collections), trash/restore, annotations, PDF upload.
  const col = await query({ op: 'createCollection', name: 'Survey', parent: 'COLL1234' })
  assert.deepEqual(col, { library: 'users/0', key: 'NEWCOL01', name: 'Survey', parent: 'COLL1234' })
  assert.equal(seen.at(-1).server, 'srv-1')
  assert.equal(seen.at(-1).confirm, true)

  const added = await query({
    op: 'addItem',
    title: 'BERT',
    authors: ['Jacob Devlin'],
    arxiv: '1810.04805',
    collection: 'NEWCOL01',
    tags: ['#topic/NLP'],
  })
  assert.equal(added.key, 'NEWITM01')
  assert.deepEqual(seen.at(-1).paper.tags, ['#topic/NLP'])

  await query({
    op: 'updateItem',
    key: 'ITEM1234',
    addTags: ['new-tag'],
    removeTags: ['old-tag'],
    addCollections: ['NEWCOL01'],
  })
  assert.deepEqual(seen.at(-1).tags, ['#topic/NLP', 'new-tag'])
  assert.deepEqual(seen.at(-1).collections, ['COLL1234', 'NEWCOL01'])

  await query({ op: 'trashItem', key: 'ITEM1234' })
  assert.equal(seen.at(-1).confirmTrash, true)
  await query({ op: 'restoreItem', key: 'ITEM1234' })
  assert.equal(seen.at(-1).op, 'restoreItem')

  const ann = await query({
    op: 'addAnnotation',
    file: 'FILE1234',
    type: 'highlight',
    page: 2,
    rects: [[10, 20, 100, 35]],
    color: '#00ff00',
    text: 'key line',
    comment: 'important',
  })
  assert.equal(ann.key, 'NEWMRK01')
  assert.equal(seen.at(-1).page, 1)

  await query({ op: 'updateAnnotation', file: 'FILE1234', key: 'MARK1234', comment: 'updated' })
  assert.equal(seen.at(-1).version, 3)
  await query({ op: 'trashAnnotation', file: 'FILE1234', key: 'MARK1234' })
  assert.equal(seen.at(-1).op, 'trashMark')
  await query({ op: 'restoreAnnotation', file: 'FILE1234', key: 'MARK9999' })
  assert.equal(seen.at(-1).op, 'restoreMark')
  assert.equal(seen.at(-1).version, 4)

  const stg = await query({
    op: 'stagePdf',
    size: pdfBuf.length,
    offset: 0,
    data: pdfBuf.toString('base64'),
  })
  const att = await query({ op: 'attachPdf', key: 'ITEM1234', pdf: stg })
  assert.equal(att.attachmentKey, 'NEWATT01')

  // Security rejections: notes, bad keys, unknown ops, bad lib, disallowed permissions.
  await assert.rejects(query({ op: 'item', key: 'NOTE1234' }))
  await assert.rejects(query({ op: 'item', key: '../evil' }))
  await assert.rejects(query({ op: 'status', lib: 'users/1' }))
  await assert.rejects(query({ op: 'deleteForever', key: 'ITEM1234' }))

  // Disabling remoteWrite flips status to readOnly=true and blocks all writes while keeping reads working.
  perms.remoteWrite = false
  const roStatus = await query({ op: 'status' })
  assert.equal(roStatus.readOnly, true)
  assert.equal(roStatus.writable, false)
  await assert.rejects(query({ op: 'createCollection', name: 'Blocked' }), /remoteWrite/)
  await assert.rejects(query({ op: 'addItem', title: 'Blocked' }), /remoteWrite/)
  await assert.rejects(query({ op: 'attachPdf', key: 'ITEM1234', pdf: stg }), /remoteWrite/)

  perms.remoteBridge = false
  await assert.rejects(query({ op: 'status' }), /remoteBridge/)
})

test('stagePdf and attachPdf handle real multi-chunk 256 KiB PDF staging, SHA-256 verification, and cancellation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zotero-ssh-stage-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stage = pdfReceiver(dir)
  let attachedBytes = null
  const call = async (q, caller) => {
    if (q.op === 'connect') return { server: 'srv-1', groups: [] }
    if (q.op === 'stagePDF') return stage(q, caller?.panel?.id || 'test')
    if (q.op === 'attachPDF') {
      const loaded = await stagedPDF(q.pdf, dir)
      attachedBytes = loaded.bytes
      await loaded.cleanup()
      return { key: 'ATT99999' }
    }
    throw Error('unexpected ' + q.op)
  }
  const query = queries(call, async () => ({ ok: false, status: 404 }), extractPdfPages, 'remote-ssh', async () => {})

  // Simulate a 600 KiB PDF split into 256 KiB chunks (matching zotero.py PDF_CHUNK).
  const header = Buffer.from('%PDF-1.7\n')
  const body = Buffer.alloc(600 * 1024, 0x41)
  const footer = Buffer.from('\n%%EOF')
  const pdf = Buffer.concat([header, body, footer])
  const chunkSize = 256 * 1024
  let stageId = null
  let staged = null
  for (let offset = 0; offset < pdf.length; offset += chunkSize) {
    const slice = pdf.subarray(offset, offset + chunkSize)
    const req = {
      op: 'stagePdf',
      offset,
      data: slice.toString('base64'),
      ...(stageId ? { id: stageId } : { size: pdf.length }),
    }
    const res = await query(req)
    if (!stageId && res.id) stageId = res.id
    if (res.hash) staged = res
  }
  assert.ok(stageId)
  assert.equal(staged?.size, pdf.length)
  assert.match(staged?.hash || '', /^[a-f0-9]{64}$/)
  const attached = await query({ op: 'attachPdf', key: 'ITEM1234', pdf: staged })
  assert.equal(attached.attachmentKey, 'ATT99999')
  assert.ok(attachedBytes?.equals(pdf))

  // Cancellation discards an incomplete staging cleanly.
  const first = await query({
    op: 'stagePdf',
    size: pdf.length,
    offset: 0,
    data: pdf.subarray(0, chunkSize).toString('base64'),
  })
  assert.ok(first.id)
  assert.deepEqual(
    await query({ op: 'stagePdf', id: first.id, offset: chunkSize, cancel: true }),
    { cancelled: true },
  )

  // Streaming staging with final=true (without upfront size) also works, and >100 MiB sizes are not capped.
  let streamId = null
  let streamed = null
  for (let offset = 0; offset < pdf.length; offset += chunkSize) {
    const slice = pdf.subarray(offset, offset + chunkSize)
    const isFinal = offset + slice.length >= pdf.length
    const res = await query({
      op: 'stagePdf',
      offset,
      data: slice.toString('base64'),
      final: isFinal,
      ...(streamId ? { id: streamId } : {}),
    })
    if (!streamId && res.id) streamId = res.id
    if (res.hash) streamed = res
  }
  assert.equal(streamed?.size, pdf.length)
  assert.equal(streamed?.hash, staged.hash)
  const hugeStart = await query({
    op: 'stagePdf',
    size: 250 * 1024 * 1024,
    offset: 0,
    data: pdf.subarray(0, 64).toString('base64'),
  })
  assert.ok(hugeStart.id)
  await query({ op: 'stagePdf', id: hugeStart.id, offset: 64, cancel: true })
})
