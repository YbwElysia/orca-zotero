import { test, assert } from 'orca/testing'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeGraphWithApi,
  buildAgentGraphPrompt,
  buildLocalGraph,
  clearAiGraph,
  extractRelatedKeys,
  graphScopeKey,
  loadAiGraph,
  saveAiGraph,
  validateAiGraph,
} from '../src/zotero/graph.mjs'

test('extractRelatedKeys and buildLocalGraph build deterministic related, tag, author, and collection edges', () => {
  assert.deepEqual(
    extractRelatedKeys({
      'dc:relation': [
        'http://zotero.org/users/local/abc/items/AAAA1111',
        'http://zotero.org/users/local/abc/items/BBBB2222',
        'https://example.com/other',
      ],
    }),
    ['AAAA1111', 'BBBB2222'],
  )

  const items = [
    {
      key: 'AAAA1111',
      title: 'Attention Is All You Need',
      authors: 'Ashish Vaswani, Noam Shazeer',
      authorList: ['Ashish Vaswani', 'Noam Shazeer'],
      year: '2017',
      tags: ['#topic/NLP', 'Transformer'],
      collections: ['COL11111'],
      related: ['BBBB2222'],
      hasPdf: true,
    },
    {
      key: 'BBBB2222',
      title: 'BERT: Pre-training of Deep Bidirectional Transformers',
      authors: 'Jacob Devlin, Noam Shazeer',
      authorList: ['Jacob Devlin', 'Noam Shazeer'],
      year: '2018',
      tags: ['#topic/NLP', 'Pretraining'],
      collections: ['COL11111', 'COL22222'],
      related: ['AAAA1111'],
      hasPdf: true,
    },
    {
      key: 'CCCC3333',
      title: 'Vision Transformer',
      authors: 'Alexey Dosovitskiy',
      authorList: ['Alexey Dosovitskiy'],
      year: '2020',
      tags: ['#topic/Vision', 'Transformer'],
      collections: ['COL22222'],
      related: [],
      hasPdf: false,
    },
  ]
  const cols = [
    { key: 'COL11111', name: 'NLP', parent: '' },
    { key: 'COL22222', name: 'Pretraining', parent: 'COL11111' },
    { key: 'COL33333', name: 'Related', parent: 'COL11111' },
    { key: 'COL44444', name: 'Related', parent: 'COL22222' },
  ]
  const g = buildLocalGraph(items, cols)
  assert.equal(g.nodes.length, 3)
  assert.ok(g.edges.some((e) => e.kind === 'related' && e.source === 'AAAA1111' && e.target === 'BBBB2222'))
  assert.ok(g.edges.some((e) => e.kind === 'author' && e.label.includes('Noam Shazeer')))
  assert.ok(g.edges.some((e) => e.kind === 'tag' && e.label.includes('Transformer')))
  assert.ok(g.edges.some((e) => e.kind === 'collection' && e.label.includes('Pretraining')))
  const disambig = buildLocalGraph([{ ...items[0], collections: ['COL33333'] }], cols)
  assert.deepEqual(disambig.nodes[0].collectionNames, ['NLP / Related'])
})

test('validateAiGraph, saveAiGraph, loadAiGraph, and clearAiGraph validate strictly and persist cleanly', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-graph-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const scope = graphScopeKey('users/0', 'NM3NVD79')
  assert.equal(scope, 'users_0__NM3NVD79')

  const saved = await saveAiGraph(
    scope,
    {
      summary: 'World models evolve from JEPA predictive encoders.',
      generatedBy: 'gpt-5',
      clusters: [{ id: 'c1', label: 'JEPA', items: ['AAAA1111', 'BBBB2222', 'BAD_KEY'] }],
      edges: [
        { source: 'BBBB2222', target: 'AAAA1111', type: 'extends', label: 'Builds on', reason: 'Dense loss' },
        { source: 'AAAA1111', target: 'AAAA1111', type: 'extends', label: 'Self loop ignored' },
        { source: 'AAAA1111', target: 'UNKNOWN1', type: 'cites', label: 'Filtered by known ids' },
      ],
      gaps: [{ title: 'I-JEPA', year: '2023', authors: 'Assran et al.', reason: 'Foundational image JEPA' }],
    },
    ['AAAA1111', 'BBBB2222'],
    dir,
  )
  assert.equal(saved.clusters[0].items.length, 2)
  assert.equal(saved.edges.length, 1)
  assert.equal(saved.edges[0].directed, true)
  assert.equal(saved.gaps.length, 1)

  const loaded = await loadAiGraph(scope, dir)
  assert.equal(loaded.summary, 'World models evolve from JEPA predictive encoders.')
  assert.equal(loaded.edges[0].type, 'extends')

  await clearAiGraph(scope, dir)
  assert.equal(await loadAiGraph(scope, dir), null)

  assert.throws(() => validateAiGraph('not-an-object'))
})

test('analyzeGraphWithApi parses fenced JSON from OpenAI-compatible API and buildAgentGraphPrompt includes zotero.py commands', async () => {
  const nodes = [
    { id: 'AAAA1111', title: 'Paper A', year: '2022', authors: 'Alice', tags: ['vlm'], abstract: 'Base method' },
    { id: 'BBBB2222', title: 'Paper B', year: '2024', authors: 'Bob', tags: ['vlm'], abstract: 'Improves Paper A' },
  ]
  const ai = await analyzeGraphWithApi({
    nodes,
    scopeName: 'VLM',
    lang: 'zh-CN',
    api: { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-123456' },
    model: 'gpt-test',
    fetcher: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"summary":"B builds on A.","clusters":[{"id":"c1","label":"VLM","items":["AAAA1111","BBBB2222"]}],"edges":[{"source":"BBBB2222","target":"AAAA1111","type":"extends","label":"改进自","reason":"改进训练目标"}],"gaps":[]}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  })
  assert.equal(ai.generatedBy, 'gpt-test')
  assert.equal(ai.edges.length, 1)
  assert.equal(ai.edges[0].source, 'BBBB2222')

  const prompt = buildAgentGraphPrompt({ lib: 'users/0', collection: 'NM3NVD79', scopeName: 'world model', count: 12 })
  assert.ok(prompt.includes('graph-dump --collection NM3NVD79 --descendants'))
  assert.ok(prompt.includes('graph-save --collection NM3NVD79'))
})
