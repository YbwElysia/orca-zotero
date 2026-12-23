import { test, assert } from 'orca/testing'
import { panelClient } from '../ui/shared/requests.mjs'
import { client } from '../src/zotero/client.mjs'
import { mkdtemp, rm, writeFile, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function clock() {
  let time = 0
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
  }
}

test('100 MiB local PDF fits the panel reply and sliding window budgets, including other calls', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-large-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'large.pdf')
  await writeFile(path, '%PDF-1.4\n')
  await truncate(path, 100 * 1024 * 1024)
  const backend = client(async () => new Response(pathToFileURL(path).href))
  const time = clock(),
    sent = []
  let peak = 0,
    offset = 0,
    chunks = 0,
    waits = 0
  const call = panelClient(async (payload) => {
    const now = time.now()
    sent.push(now)
    peak = Math.max(peak, sent.filter((t) => t > now - 10000).length)
    if (payload.op === 'styleSettings') return { palette: [], tag: false }
    return backend(payload)
  }, time)
  for (let i = 0; i < 12; i++) await call({ op: 'styleSettings' })
  const { id, size } = await call({ op: 'pdf', key: 'FILE1234' })
  while (offset < size) {
    const res = await call({ op: 'chunk', id, offset }, { onWait: () => waits++ })
    assert.ok(res.data.length < 1024 * 1024)
    const bytes = Buffer.from(res.data, 'base64')
    if (!offset) assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
    offset += bytes.length
    chunks++
  }
  assert.equal(chunks, 143)
  assert.equal(offset, 100 * 1024 * 1024)
  assert.ok(peak <= 96)
  assert.equal(waits, 1)
})

test('Rate-limited reads retry the same offset after host delay, including localized errors', async () => {
  const time = clock(),
    attempts = []
  const call = panelClient(async (q) => {
    attempts.push([q.id, q.offset, time.now()])
    if (attempts.length === 1)
      throw Object.assign(Error('too many panel requests'), { code: 'rate_limited', retryAfterMs: 1350 })
    if (attempts.length === 2) throw Error('请求过多')
    return { data: 'done' }
  }, time)
  assert.equal((await call({ op: 'chunk', id: 'session', offset: 1234 })).data, 'done')
  assert.deepEqual(attempts, [
    ['session', 1234, 0],
    ['session', 1234, 1450],
    ['session', 1234, 11550],
  ])
})

test('Switching files aborts a pending wait; persistent throttling is bounded', async () => {
  const controller = new AbortController()
  let calls = 0
  const denied = async () => {
    calls++
    throw Error('请求过多')
  }
  await assert.rejects(
    panelClient(denied)({ op: 'pdf' }, { signal: controller.signal, onWait: () => controller.abort() }),
    { name: 'AbortError' },
  )
  assert.equal(calls, 1)
  await assert.rejects(panelClient(denied, clock())({ op: 'chunk' }), /持续受限/)
  assert.ok(calls <= 7)
})

test('Do not retry library mutations, model requests, or invalid PDF data', async () => {
  for (const op of [
    'mark',
    'comment',
    'attachPDF',
    'importPaper',
    'readingSend',
    'readingPaperChat',
    'chunk',
  ]) {
    let calls = 0
    const call = panelClient(async () => {
      calls++
      return { error: op === 'chunk' ? 'PDF 已变更' : '请求过多' }
    }, clock())
    await assert.rejects(call({ op }))
    assert.equal(calls, 1)
  }
})
