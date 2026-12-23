import { test, assert } from 'orca/testing'
import { queries, extractPdfPages } from './queries.mjs'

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

test('bridge queries enforce remoteBridge permission, read-only ops, and bibliographic-only item fields', async () => {
  let allowRemote = true
  const seen = []
  const pdfBuf = makeSamplePdf('Transformer Self Attention')
  const call = async (q) => {
    seen.push(q)
    switch (q.op) {
      case 'connect':
        return { server: 'local', groups: [{ id: 'groups/42', name: 'Lab' }] }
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
            title: 'Attention Is All You Need',
            type: 'conferencePaper',
            authors: 'Vaswani et al.',
            date: '2017',
            publication: 'NeurIPS',
            doi: '10.48550/arXiv.1706.03762',
            url: 'https://arxiv.org/abs/1706.03762',
            abstract: 'Dominant sequence transduction models…',
            tags: ['#topic/NLP'],
            collections: ['COLL1234'],
            localPath: 'C:/private/should-not-leak.pdf',
          },
          files: [{ key: 'FILE1234', title: 'paper.pdf', path: 'C:/private/should-not-leak.pdf' }],
          related: [{ key: 'ITEM5678', title: 'BERT' }],
          notes: 'private child note',
        }
      case 'annotations':
        return { marks: [{ key: 'MARK1234', type: 'highlight', text: 'quote', comment: 'note' }] }
      case 'pdf':
        return { id: 'sess-1', size: pdfBuf.length }
      case 'chunk':
        return { data: pdfBuf.subarray(q.offset).toString('base64') }
      default:
        throw Error('unexpected ' + q.op)
    }
  }
  const allowed = async () => {
    if (!allowRemote) throw Error('Remote SSH library access is disabled in plugin permissions.')
  }
  const query = queries(
    call,
    async () => ({ ok: false, status: 404 }),
    extractPdfPages,
    'remote-ssh',
    allowed,
  )

  const st = await query({ op: 'status' })
  assert.equal(st.readOnly, true)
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

  await query({ op: 'search', query: 'attention', tag: '#topic/NLP', sort: 'year', direction: 'desc' })
  assert.equal(seen.at(-1).sort, 'year')

  const item = await query({ op: 'item', key: 'ITEM1234' })
  assert.equal(item.title, 'Attention Is All You Need')
  assert.deepEqual(item.files, [{ key: 'FILE1234', title: 'paper.pdf' }])
  assert.ok(!JSON.stringify(item).includes('should-not-leak'))
  assert.ok(!JSON.stringify(item).includes('private child note'))

  // Fallback extracts PDF text with bundled PDF.js when Zotero fulltext returns 404.
  const text = await query({ op: 'text', key: 'FILE1234', page: 1, count: 2 })
  assert.equal(text.source, 'pdfjs')
  assert.equal(text.totalPages, 1)
  assert.ok(text.pages[0].text.includes('Transformer Self Attention'))
  assert.equal(text.more, false)

  // Security rejections: notes, bad keys, unknown ops, bad lib, write ops.
  await assert.rejects(query({ op: 'item', key: 'NOTE1234' }))
  await assert.rejects(query({ op: 'item', key: '../evil' }))
  await assert.rejects(query({ op: 'status', lib: 'users/1' }))
  await assert.rejects(query({ op: 'mark', key: 'FILE1234' }))
  await assert.rejects(query({ op: 'search', extra: 'nope' }))

  allowRemote = false
  await assert.rejects(query({ op: 'status' }), /Remote SSH library access is disabled/)
})
