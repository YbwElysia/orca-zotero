import { deepStrictEqual, strictEqual } from 'node:assert'
import { test } from 'node:test'
import { attachmentRows, metadataRows, noteText, sourceURL } from '../ui/library/inspector.mjs'

test('legacy PDF lists also work when no attachment metadata is available', () => {
  const file = { key: 'PDF00001', title: '旧附件.pdf' }
  deepStrictEqual(attachmentRows({ files: [file] }), [{ file, pdf: true, readerFile: file }])
})

test('mixed attachments preserve their order and pass the original object to the PDF reader', () => {
  const link = { key: 'LINK0001', title: '网页快照', pdf: false }
  const pdf = { key: 'PDF00001', title: '论文.pdf', pdf: true }
  const readerFile = { ...pdf, title: '文件名.pdf' }
  const ownPdf = { key: 'OWN00001', title: '顶层附件.pdf' }
  deepStrictEqual(attachmentRows({ attachments: [link, pdf], files: [readerFile, ownPdf] }), [
    { file: link, pdf: false, readerFile: link },
    { file: pdf, pdf: true, readerFile },
    { file: ownPdf, pdf: true, readerFile: ownPdf },
  ])
})

test('structured metadata deduplicates legacy rows and still shows partial records', () => {
  deepStrictEqual(
    metadataRows({
      type: 'journalArticle',
      authors: 'Zhang San',
      doi: '10.1234/x',
      year: '2023',
      publication: '刊名',
      fields: [
        { label: '卷', value: 0 },
        { label: 'DOI', value: '10.1234/x' },
        { label: '空', value: ' ' },
        { label: '摘要', value: '应当只在摘要分组显示' },
        { label: '期刊', value: '刊名' },
      ],
    }),
    [
      ['条目类型', '期刊文章'],
      ['作者', 'Zhang San'],
      ['卷', 0],
      ['DOI', '10.1234/x'],
      ['期刊', '刊名'],
      ['日期', '2023'],
    ],
  )
  deepStrictEqual(metadataRows({ publication: '刊名' }), [['出版物', '刊名']])
})

test('only absolute HTTP(S) is accepted as a source, with a DOI fallback', () => {
  strictEqual(
    sourceURL({ url: ' https://example.org/article ', doi: '10.1234/x' }),
    'https://example.org/article',
  )
  strictEqual(sourceURL({ url: 'javascript:alert(1)', doi: '10.1234/x' }), 'https://doi.org/10.1234/x')
  for (const url of ['/local', '//example.org', 'file:///C:/test', 'https://user:pass@example.org']) {
    strictEqual(sourceURL({ url }), '')
  }
})

test('note traversal preserves text and line breaks without returning markup or scripts', () => {
  const text = (data) => ({ nodeType: 3, data })
  const element = (tagName, children = []) => {
    for (let i = 1; i < children.length; i++) children[i].previousSibling = children[i - 1]
    return {
      nodeType: 1,
      tagName,
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      lastChild: children.at(-1),
    }
  }
  const nodes = [
    element('P', [text('第一段 & 描述'), element('BR'), text('换行')]),
    element('SCRIPT', [text('不可显示')]),
    element('P', [element('IMG'), text('<第二段>')]),
  ]
  const doc = {
    createElement: (tag) => {
      strictEqual(tag, 'template')
      return { content: { childNodes: nodes } }
    },
  }
  strictEqual(noteText('<note>mock template parser</note>', doc), '第一段 & 描述\n换行\n<第二段>')
})
