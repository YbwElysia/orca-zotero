import { assert, test } from 'orca/testing'
import { link } from './link.mjs'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Offline Markdown and Zotero highlights produce portable links without overwriting', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'bridge-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, '已有.md'), '原文')
  const get = async (url, opts) => {
    assert.ok(!opts.method && url.startsWith('http://127.0.0.1:23119/api/users/0/items/'))
    if (url.includes('PAPER123/children'))
      return Response.json([
        {
          key: 'FILE1234',
          data: { itemType: 'attachment', parentItem: 'PAPER123', contentType: 'application/pdf' },
        },
      ])
    if (url.includes('FILE1234/children') && new URL(url).searchParams.get('itemType') === 'annotation')
      return Response.json([
        {
          key: 'NOTE1234',
          data: {
            itemType: 'annotation',
            parentItem: 'FILE1234',
            annotationPosition: '{"pageIndex":2}',
            annotationText: 'source',
          },
        },
      ])
    return Response.json({ key: 'PAPER123', data: { title: 'Test', itemType: 'journalArticle' } })
  }
  const result = await link(
    root,
    '综述.canvas',
    ['已有.md', 'zotero://select/library/items/PAPER123'],
    get,
  )
  const data = JSON.parse(await readFile(result.output, 'utf8'))
  assert.equal(data.nodes.filter((n) => n.type === 'file').length, 2)
  assert.equal(data.nodes[2].file, '综述-library-PAPER123.md')
  assert.match(await readFile(join(root, data.nodes[2].file), 'utf8'), /page=3&annotation=NOTE1234/)
  assert.equal(
    data.edges.every((e) => [e.fromNode, e.toNode].every((id) => data.nodes.some((n) => n.id === id))),
    true,
  )
  await assert.rejects(link(root, '综述.canvas', ['已有.md']))
  await assert.rejects(link(root, '另存.canvas', ['../其他.md']))
  assert.equal(await readFile(join(root, '已有.md'), 'utf8'), '原文')
})
