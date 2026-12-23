import { test, assert } from 'orca/testing'
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiBase, apiConfig, apiTranslate } from '../src/ai/api-translate.mjs'
import { readingBridge, preferences } from '../src/ai/reading.mjs'

const chat = '11111111-1111-4111-a111-111111111111'
const clips = [
  { item: 'PAPER123', file: 'DOCX1234', page: 2, label: 'ii', title: 'Test', lib: 'users/0', text: 'hello world' },
]
const encoder = new TextEncoder()
function stream(parts) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream; charset=utf-8' },
    body: (async function* () {
      for (const part of parts) yield encoder.encode(part)
    })(),
  }
}
const sse = (text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`

test('API addresses must be https (or loopback http) without credentials', () => {
  assert.equal(apiBase('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1')
  assert.equal(apiBase('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1')
  for (const bad of ['http://example.com/v1', 'ftp://x', 'https://u:p@example.com', 'https://e.com/?k=1', 'nope'])
    assert.throws(() => apiBase(bad))
})

test('API config keeps the key in a private file and only reports whether one exists', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'api-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = apiConfig(dir)
  assert.deepEqual(await store.view(), { baseUrl: '', hasKey: false })
  assert.deepEqual(await store.save({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret' }), {
    baseUrl: 'https://api.example.com/v1',
    hasKey: true,
  })
  // A blank key keeps the saved one.
  await store.save({ baseUrl: 'https://api.example.com/v2', apiKey: '' })
  assert.equal((await store.load()).apiKey, 'sk-secret')
  assert.ok(!JSON.stringify(await store.view()).includes('sk-secret'))
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'api.json'))).mode & 0o777, 0o600)
  assert.ok((await readFile(join(dir, 'api.json'), 'utf8')).includes('sk-secret'))
  await assert.rejects(store.save({ baseUrl: 'https://api.example.com', apiKey: 'bad key' }))
})

test('apiTranslate streams SSE deltas, sends the key only as a bearer header and refuses redirects', async () => {
  let request
  const deltas = []
  const answer = await apiTranslate(
    { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-1', model: 'm1', instruction: '翻译。' },
    'hello',
    {
      fetcher: async (url, init) => {
        request = { url, init }
        return stream([sse('你'), 'data: {"choices":[{"delta":{"con', 'tent":"好"}}]}\n\n', 'data: [DONE]\n\n'])
      },
      onDelta: (value) => deltas.push(value),
    },
  )
  assert.equal(answer, '你好')
  assert.deepEqual(deltas, ['你', '你好'])
  assert.equal(request.url, 'https://api.example.com/v1/chat/completions')
  assert.equal(request.init.redirect, 'error')
  assert.equal(request.init.headers.authorization, 'Bearer sk-1')
  const body = JSON.parse(request.init.body)
  assert.equal(body.model, 'm1')
  assert.equal(body.stream, true)
  assert.equal(body.messages[1].content, 'hello')
  assert.ok(!request.init.body.includes('sk-1'))
})

test('apiTranslate explains authentication, rate limit and empty replies', async () => {
  const config = { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm', instruction: 'x' }
  const failing = (status) => async () => ({ ok: false, status, text: async () => '{}' })
  await assert.rejects(apiTranslate(config, 'q', { fetcher: failing(401) }), /密钥/)
  await assert.rejects(apiTranslate(config, 'q', { fetcher: failing(429) }), /429/)
  await assert.rejects(apiTranslate(config, 'q', { fetcher: async () => stream(['data: [DONE]\n\n']) }), /没有返回/)
})

test('Direct API translation never touches Orca CLI and streams through readingReply', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'api-bridge-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const calls = []
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const apiStore = apiConfig(dir)
  await apiStore.save({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-1' })
  const bridge = readingBridge({
    run: async (args) => {
      calls.push(args)
      if (args[0] === 'list')
        return { agents: [{ kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'folder' }] }
      if (args[0] === 'installed') return { agents: [{ id: 'codex', name: 'Codex' }] }
      throw Error('unexpected ' + args[0])
    },
    store: preferences(dir),
    listEnvs: async () => [{ id: 'local', name: 'local', local: true }],
    captureDir: join(dir, 'captures'),
    apiStore,
    fetcher: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: (async function* () {
        yield encoder.encode(sse('部分'))
        await gate
        yield encoder.encode(sse('译文'))
      })(),
    }),
  })
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { chat, translate: { agent: 'api', model: 'deepseek-chat', instruction: '翻译。' }, explain: {} },
  })
  assert.equal(prefs.translate.agent, 'api')
  const before = calls.length
  const sent = await bridge({ op: 'readingSend', action: 'translate', prefs, clips, confirm: true })
  assert.equal(sent.direct, true)
  assert.equal(calls.length, before)
  let partial
  for (let i = 0; i < 20 && !partial; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    partial = (await bridge({ op: 'readingReply', ticket: sent.ticket })).partial
  }
  assert.equal(partial, '部分')
  release()
  let reply
  for (let i = 0; i < 20 && !reply?.answer; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    reply = await bridge({ op: 'readingReply', ticket: sent.ticket })
  }
  assert.deepEqual(reply, { answer: '部分译文' })
  assert.equal(calls.length, before)
  assert.ok(!JSON.stringify(await bridge({ op: 'readingApiGet' })).includes('sk-1'))
})
