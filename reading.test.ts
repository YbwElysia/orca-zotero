import { test, assert } from 'orca/testing'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readingBridge, preferences } from './reading.mjs'
const chat = '11111111-1111-4111-a111-111111111111',
  fresh = '22222222-2222-4222-a222-222222222222',
  remoteEnvId = 'env-remote-1'
const pairedEnvs = async () => [
  { id: 'local', name: 'local', local: true },
  { id: remoteEnvId, name: 'lab-ssh', platform: 'linux', ssh: true, connected: true, local: false },
]
const clips = [
  {
    item: 'PAPER123',
    file: 'DOCX1234',
    page: 2,
    label: 'ii',
    title: 'Test',
    lib: 'users/0',
    text: 'quote; --agent other',
  },
]
async function setup(t, fallback = false) {
  const dir = await mkdtemp(join(tmpdir(), 'reading-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = preferences(dir),
    calls = [],
    hosts = []
  const bridge = readingBridge(
    async (args, signal, host) => {
      hosts.push(host)
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return {
            agents: [
              { id: 'codex', name: 'Codex' },
              { id: 'pi', name: 'Pi' },
            ],
          }
        case 'models':
          return { models: [{ id: 'provider/a' }] }
        case 'list':
          return {
            agents: [
              {
                kind: 'chat',
                hostId: 'local',
                orcaSessionId: chat,
                worktreeId: 'folder',
                lastAssistantMessage: 'private',
              },
              { kind: 'terminal', hostId: 'local', orcaSessionId: fresh, worktreeId: 'folder' },
            ],
          }
        case 'launch':
          return {
            outcome: { kind: fallback ? 'terminal' : 'structured', handle: 'orca_session_id:' + fresh },
          }
        case 'send':
          return { accepted: true }
        case 'read':
          return {
            kind: 'chat',
            orcaSessionId: chat,
            state: 'done',
            entries: [
              { kind: 'message', role: 'assistant', text: 'private' },
              { kind: 'message', role: 'user', text: calls.find((c) => c[0] === 'send')[2] },
              { kind: 'message', role: 'assistant', text: 'answer' },
              { kind: 'message', role: 'user', text: 'other' },
              { kind: 'message', role: 'assistant', text: 'unrelated' },
            ],
          }
        default:
          throw Error('unexpected command')
      }
    },
    store,
    async (route, quote) => `${route.model} ${quote}`,
    pairedEnvs,
  )
  const prefs = await bridge({
    op: 'readingSave',
    prefs: {
      chat,
      translate: { agent: 'codex', model: 'provider/a', instruction: 'Translate.' },
      explain: { instruction: 'Explain.' },
    },
  })
  return {
    bridge,
    calls,
    hosts,
    q: { op: 'readingSend', action: 'translate', prefs, clips, confirm: true },
  }
}
test('Separate model routes; send only the approved excerpt with Zotero provenance', async (t) => {
  const { bridge, calls, q } = await setup(t)
  const { targets, hosts } = await bridge({ op: 'readingTargets' })
  assert.equal(targets.length, 1)
  assert.equal(hosts.length, 2)
  assert.ok(!JSON.stringify(targets).includes('private'))
  await bridge({ ...q, action: 'explain' })
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + chat)
  assert.ok(calls.at(-1)[2].includes('Explain.'))
  assert.ok(calls.at(-1)[2].includes('zotero://open-pdf/library/items/DOCX1234?page=2'))
  await bridge(q)
  assert.deepEqual(calls.at(-2), [
    'launch',
    '--worktree',
    'id:folder',
    '--surface',
    'chat',
    '--agent',
    'codex',
    '--model',
    'provider/a',
  ])
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)
  assert.equal(calls.at(-1).length, 3)
  assert.ok(calls.at(-1)[2].includes('Translate.'))
})
test('Separate inline Pi translation and scoped single-use Orca reply', async (t) => {
  const { bridge, calls, q } = await setup(t)
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { ...q.prefs, translate: { ...q.prefs.translate, agent: 'pi' } },
  })
  await assert.rejects(bridge({ ...q, prefs, automatic: true }))
  const translated = await bridge({ ...q, prefs })
  assert.equal(translated.answer, 'provider/a ' + clips[0].text)
  assert.ok(!calls.some((c) => ['send', 'launch'].includes(c[0])))
  const { ticket } = await bridge({ ...q, prefs, action: 'explain' })
  await assert.rejects(bridge({ op: 'readingReply', ticket }, { panel: { id: 'different' } }))
  assert.deepEqual(await bridge({ op: 'readingReply', ticket }), { answer: 'answer' })
  await assert.rejects(bridge({ op: 'readingReply', ticket }))
})
test('Paired remote Orca environments are discovered dynamically; unknown hosts are refused', async (t) => {
  const { bridge, q, hosts } = await setup(t)
  await assert.rejects(bridge({ op: 'readingTargets', host: 'unpaired-host' }))
  await assert.rejects(bridge({ op: 'readingTargets', host: '--bad-flag' }))
  // Matching by paired environment name resolves to its canonical environment ID.
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { ...q.prefs, host: 'lab-ssh', translate: { ...q.prefs.translate, agent: 'pi' } },
  })
  assert.equal(prefs.host, remoteEnvId)
  await assert.rejects(bridge(q))
  hosts.length = 0
  const { ticket } = await bridge({ ...q, prefs, action: 'explain' })
  assert.equal((await bridge({ op: 'readingReply', ticket })).answer, 'answer')
  // The chat list saved moments ago is reused, so only the send and the reply read hit the remote host.
  assert.deepEqual(hosts, [remoteEnvId, remoteEnvId])
  hosts.length = 0
  await bridge({ ...q, prefs })
  assert.deepEqual(hosts, ['local', 'local'])
})

test('No send on target drift, terminal fallback, unconfirmed or invalid input', async (t) => {
  const { bridge, calls, q } = await setup(t, true)
  await assert.rejects(bridge({ ...q, confirm: false }))
  await assert.rejects(bridge({ ...q, prefs: { ...q.prefs, chat: fresh } }))
  await assert.rejects(bridge({ ...q, clips: [] }))
  await assert.rejects(bridge(q))
  assert.equal(calls.filter((c) => c[0] === 'send').length, 0)
})

test('Per-paper dedicated chat uses folder: selectors, sends context once, and reuses per paper', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-paper-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const folderWs = 'folder:7236c54b-aaaa-4bbb-8ccc-dddddddddddd'
  const launchedIds = [
    '33333333-3333-4333-a333-333333333333',
    '44444444-4444-4444-a444-444444444444',
    '55555555-5555-4555-a555-555555555555',
  ]
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: folderWs, agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  const bridge = readingBridge(
    async (args) => {
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return { agents: [{ id: 'codex', name: 'Codex' }] }
        case 'models':
          return { models: [{ id: 'provider/a' }] }
        case 'list':
          return { agents: [...live] }
        case 'launch': {
          const id = launchedIds.shift()
          live.push({
            kind: 'chat',
            hostId: 'local',
            orcaSessionId: id,
            worktreeId: folderWs,
            agent: 'codex',
            workspace: 'demo',
          })
          return { outcome: { kind: 'structured', handle: 'orca_session_id:' + id } }
        }
        case 'send':
          return { accepted: true }
        default:
          throw Error('unexpected ' + args[0])
      }
    },
    preferences(dir),
    undefined,
    pairedEnvs,
  )
  const prefs = await bridge({
    op: 'readingSave',
    prefs: {
      chat,
      paperChat: true,
      translate: { agent: 'codex', model: 'provider/a', instruction: 'Translate.' },
      explain: { instruction: 'Explain.' },
    },
  })
  const paperContext = {
    lib: 'users/0',
    item: 'PAPER123',
    file: 'DOCX1234',
    page: 2,
    title: 'Test Paper',
    abstract: 'Paper abstract summary.',
    pagesText: '[p. 2]\nBody text on page 2.',
  }
  await bridge({ op: 'readingSend', action: 'explain', prefs, clips, paperContext, confirm: true })
  assert.deepEqual(calls.at(-2), [
    'launch',
    '--worktree',
    folderWs,
    '--surface',
    'chat',
    '--agent',
    'codex',
  ])
  assert.equal(calls.at(-1)[1], 'orca_session_id:33333333-3333-4333-a333-333333333333')
  assert.ok(calls.at(-1)[2].includes('Paper abstract summary.'))
  assert.ok(calls.at(-1)[2].includes('Body text on page 2.'))

  const launchesBefore = calls.filter((c) => c[0] === 'launch').length
  await bridge({ op: 'readingSend', action: 'explain', prefs, clips, paperContext, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, launchesBefore)
  assert.equal(calls.at(-1)[1], 'orca_session_id:33333333-3333-4333-a333-333333333333')
  assert.ok(!calls.at(-1)[2].includes('paperContext'))

  // Explicit route with a different model does not overwrite the paper's dedicated chat.
  await bridge({ op: 'readingSend', action: 'translate', prefs, clips, confirm: true })
  assert.equal(calls.at(-1)[1], 'orca_session_id:44444444-4444-4444-a444-444444444444')
  await bridge({ op: 'readingSend', action: 'explain', prefs, clips, confirm: true })
  assert.equal(calls.at(-1)[1], 'orca_session_id:33333333-3333-4333-a333-333333333333')

  // A different paper gets its own dedicated chat with its own context.
  const otherClips = [{ ...clips[0], item: 'PAPER999', title: 'Other Paper' }]
  await bridge({
    op: 'readingSend',
    action: 'explain',
    prefs,
    clips: otherClips,
    paperContext: { ...paperContext, item: 'PAPER999', title: 'Other Paper', abstract: 'Second abstract.' },
    confirm: true,
  })
  assert.equal(calls.at(-1)[1], 'orca_session_id:55555555-5555-4555-a555-555555555555')
  assert.ok(calls.at(-1)[2].includes('Second abstract.'))
})

test('readingPaperChat opens a focused chat with context and subsequent explain reuses it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-open-paper-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'ws-1', agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  const bridge = readingBridge(
    async (args) => {
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return { agents: [{ id: 'codex', name: 'Codex' }] }
        case 'list':
          return { agents: [...live] }
        case 'launch':
          live.push({ kind: 'chat', hostId: 'local', orcaSessionId: fresh, worktreeId: 'ws-1', agent: 'codex' })
          return { outcome: { kind: 'structured', handle: 'orca_session_id:' + fresh } }
        case 'send':
          return { accepted: true }
        default:
          throw Error('unexpected ' + args[0])
      }
    },
    preferences(dir),
    undefined,
    pairedEnvs,
  )
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { chat, paperChat: false, translate: { instruction: 'Translate.' }, explain: { instruction: 'Explain.' } },
  })
  const paperContext = {
    lib: 'users/0',
    item: 'PAPER123',
    file: 'DOCX1234',
    page: 2,
    title: 'Test Paper',
    abstract: 'Context abstract.',
    pagesText: '[p. 2]\nPage body.',
  }
  await assert.rejects(bridge({ op: 'readingPaperChat', confirm: false, paperContext }))
  const opened = await bridge({ op: 'readingPaperChat', confirm: true, paperContext })
  assert.equal(opened.reused, false)
  assert.equal(opened.chat, fresh)
  assert.ok(calls.find((c) => c[0] === 'launch').includes('--focus'))
  assert.ok(calls.at(-1)[2].includes('Context abstract.'))

  const countBefore = calls.length
  const again = await bridge({ op: 'readingPaperChat', confirm: true, paperContext })
  assert.equal(again.reused, true)
  assert.equal(again.chat, fresh)
  assert.equal(calls.slice(countBefore).filter((c) => c[0] === 'launch' || c[0] === 'send').length, 0)

  // Subsequent explain reuses the opened paper chat even when paperChat setting is off.
  await bridge({ op: 'readingSend', action: 'explain', prefs, clips, confirm: true })
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)
})

test('readingSendImage validates PNG, stores capture locally, routes through explain/paperChat, and rejects remote hosts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-img-'))
  const captureDir = join(dir, 'captures')
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'ws-1', agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  const bridge = readingBridge(
    async (args) => {
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return { agents: [{ id: 'codex', name: 'Codex' }] }
        case 'list':
          return { agents: [...live] }
        case 'launch':
          live.push({ kind: 'chat', hostId: 'local', orcaSessionId: fresh, worktreeId: 'ws-1', agent: 'codex' })
          return { outcome: { kind: 'structured', handle: 'orca_session_id:' + fresh } }
        case 'send':
          return { accepted: true }
        case 'read':
          return {
            kind: 'chat',
            orcaSessionId: fresh,
            state: 'done',
            entries: [
              { kind: 'message', role: 'user', text: calls.findLast((c) => c[0] === 'send')[2] },
              { kind: 'message', role: 'assistant', text: 'Figure shows encoder-decoder flow.' },
            ],
          }
        default:
          throw Error('unexpected ' + args[0])
      }
    },
    preferences(dir),
    undefined,
    pairedEnvs,
    captureDir,
  )
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { chat, paperChat: true, translate: { instruction: 'Translate.' }, explain: { instruction: 'Explain.' } },
  })
  const validPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32, 1),
  ]).toString('base64')
  const clip = { item: 'PAPER123', file: 'DOCX1234', page: 3, label: '3', title: 'Test', lib: 'users/0', text: 'Fig 1' }
  await assert.rejects(
    bridge({ op: 'readingSendImage', confirm: true, prefs, clip, image: Buffer.from('not-a-png').toString('base64') }),
    /截图无效/,
  )
  const sent = await bridge({
    op: 'readingSendImage',
    confirm: true,
    prefs,
    clip,
    image: validPng,
    paperContext: { lib: 'users/0', item: 'PAPER123', file: 'DOCX1234', page: 3, title: 'Test', abstract: 'Abs.' },
  })
  assert.ok(sent.ticket)
  const prompt = calls.findLast((c) => c[0] === 'send')[2]
  assert.ok(prompt.includes('imagePath') && prompt.includes('.png') && prompt.includes('Abs.'))
  assert.deepEqual(await bridge({ op: 'readingReply', ticket: sent.ticket }), {
    answer: 'Figure shows encoder-decoder flow.',
  })

  const remotePrefs = await bridge({
    op: 'readingSave',
    prefs: { chat, host: 'lab-ssh', translate: { instruction: 'Translate.' }, explain: { instruction: 'Explain.' } },
  })
  await assert.rejects(
    bridge({ op: 'readingSendImage', confirm: true, prefs: remotePrefs, clip, image: validPng }),
    /远程截图上传不可用/,
  )

  const uploaded = []
  const remoteBridge = readingBridge(
    async (args) => {
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return { agents: [{ id: 'codex', name: 'Codex' }] }
        case 'list':
          return { agents: [...live] }
        case 'send':
          return { accepted: true }
        default:
          throw Error('unexpected ' + args[0])
      }
    },
    preferences(dir),
    undefined,
    pairedEnvs,
    captureDir,
    undefined,
    undefined,
    async (envId, img) => {
      uploaded.push({ envId, len: img.length })
      return '/home/user/.local/share/orca-zotero/captures/remote-shot.png'
    },
    async () => {},
  )
  const remoteSent = await remoteBridge({
    op: 'readingSendImage',
    confirm: true,
    prefs: remotePrefs,
    clip,
    image: validPng,
  })
  assert.ok(remoteSent.ticket)
  assert.equal(uploaded.length, 1)
  assert.equal(uploaded[0].envId, remoteEnvId)
  assert.ok(calls.findLast((c) => c[0] === 'send')[2].includes('/home/user/.local/share/orca-zotero/captures/remote-shot.png'))
})

test('Fast translate skips local env discovery, reuses translate chat, and streams partial replies', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-fast-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'ws-1', agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  let envLookups = 0
  let state = 'working'
  const bridge = readingBridge(
    async (args) => {
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return { agents: [{ id: 'codex', name: 'Codex' }] }
        case 'models':
          return { models: [{ id: 'provider/a' }] }
        case 'list':
          return { agents: [...live] }
        case 'launch':
          live.push({ kind: 'chat', hostId: 'local', orcaSessionId: fresh, worktreeId: 'ws-1', agent: 'codex' })
          return { outcome: { kind: 'structured', handle: 'orca_session_id:' + fresh } }
        case 'send':
          return { accepted: true }
        case 'read':
          return {
            kind: 'chat',
            orcaSessionId: fresh,
            state,
            entries: [
              // Slightly altered whitespace; must still match via unique [Zotero ...] tag.
              { kind: 'message', role: 'user', text: calls.findLast((c) => c[0] === 'send')[2] + '  ' },
              { kind: 'message', role: 'assistant', text: state === 'working' ? '部分译文' : '完整译文' },
            ],
          }
        default:
          throw Error('unexpected ' + args[0])
      }
    },
    preferences(dir),
    undefined,
    async () => {
      envLookups++
      return pairedEnvs()
    },
  )
  const prefs = await bridge({
    op: 'readingSave',
    prefs: {
      chat,
      paperChat: true,
      translate: { agent: 'codex', model: 'provider/a', instruction: 'Translate.' },
      explain: { instruction: 'Explain.' },
    },
  })
  envLookups = 0
  const first = await bridge({ op: 'readingSend', action: 'translate', prefs, clips, confirm: true })
  assert.equal(envLookups, 0)
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.deepEqual(await bridge({ op: 'readingReply', ticket: first.ticket }), {
    waiting: true,
    partial: '部分译文',
  })
  state = 'done'
  assert.deepEqual(await bridge({ op: 'readingReply', ticket: first.ticket }), { answer: '完整译文' })

  // Second translation reuses the open translate chat with zero extra launch/models calls!
  const launchesBefore = calls.filter((c) => c[0] === 'launch').length
  await bridge({ op: 'readingSend', action: 'translate', prefs, clips, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, launchesBefore)
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)

  // Third translation also skips the ~0.7 s `agent list` call thanks to the short-lived chat list cache.
  const listsBefore = calls.filter((c) => c[0] === 'list').length
  await bridge({ op: 'readingSend', action: 'translate', prefs, clips, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'list').length, listsBefore)
  assert.equal(calls.filter((c) => c[0] === 'launch').length, launchesBefore)
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)
})
