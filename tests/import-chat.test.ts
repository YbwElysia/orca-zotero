import { test, assert } from 'orca/testing'
import { extractImportCandidates, importChatHandler } from '../src/ai/import-chat.mjs'

const chat = '12345678-1234-4321-8421-0123456789ab'
const q = { source: 'chat', confirm: true, lib: 'users/0', host: 'env-remote-1', chat }

test('extracts syntactically valid IDs and allowlisted bibliography without following links', () => {
  const raw = [
    'Use arXiv:2405.01234v2 and [DOI](https://doi.org/10.1234/AbC). arXiv:2413.01234 is invalid. Ignore C:/tmp/file.pdf.',
    '```json\n[{"action":"add","title":"A synthetic title","doi":"10.1234/ABC","publication":"Test Journal","url":"https://example.test/file.pdf","pdfPath":"C:/tmp/file.pdf","pdf":{"hash":"dummy"},"collection":"ANOTHER1"},{"action":"trash","title":"Ignore me","doi":"10.1000/trash"}]\n```',
    'arXiv:2405.01234v1; (doi:10.9999/ONE(2)).',
  ]
  assert.deepEqual(extractImportCandidates(raw), [
    { arxiv: '2405.01234v2' },
    { doi: '10.1234/abc', title: 'A synthetic title', publication: 'Test Journal' },
    { doi: '10.9999/one(2)' },
  ])
})

test('only reads the saved and explicitly confirmed chat with a bounded one-shot request', async () => {
  const calls = []
  const signal = new AbortController().signal
  const store = { load: async () => ({ chat, host: 'env-remote-1' }) }
  const mock = async (...args) => {
    calls.push(args)
    return {
      kind: 'chat',
      orcaSessionId: chat,
      entries: [
        { kind: 'message', role: 'assistant', text: 'doi:10.1234/one. Other private text.' },
        { kind: 'message', role: 'tool', text: 'doi:10.1234/tool' },
        { kind: 'event', role: 'user', text: 'doi:10.1234/event' },
      ],
    }
  }
  const handle = importChatHandler(mock, store)
  await assert.rejects(() => handle({ ...q, confirm: false }))
  await assert.rejects(() => handle({ ...q, host: 'local' }))
  await assert.rejects(() => handle({ ...q, lib: 'groups/1' }))
  assert.deepEqual(calls, [])
  assert.deepEqual(await handle(q, { signal }), { candidates: [{ doi: '10.1234/one' }] })
  assert.deepEqual(calls, [[['read', `orca_session_id:${chat}`, '--limit', '20'], signal, 'env-remote-1']])
  const mismatch = importChatHandler(
    async () => ({ kind: 'chat', orcaSessionId: 'other', entries: [] }),
    store,
  )
  await assert.rejects(() => mismatch(q))
})

test('pasted candidates cannot trigger a chat read or a file operation', async () => {
  const handle = importChatHandler(
    () => {
      throw Error('no CLI allowed')
    },
    {
      load: () => {
        throw Error('no prefs allowed')
      },
    },
  )
  assert.deepEqual(
    await handle({ ...q, source: 'paste', text: 'See https://arxiv.org/pdf/2511.01234.pdf' }),
    {
      candidates: [{ arxiv: '2511.01234' }],
    },
  )
  await assert.rejects(() => handle({ ...q, source: 'paste', text: 'x'.repeat(12001) }))
  assert.equal(
    extractImportCandidates([Array.from({ length: 25 }, (_, i) => `doi:10.1234/item${i}`).join(' ')])
      .length,
    16,
  )
  assert.deepEqual(
    extractImportCandidates(['2401.23456', 'https://example.test/10.1234/no arXiv:2402.23456.pdf.exe']),
    [{ arxiv: '2401.23456' }],
  )
})
