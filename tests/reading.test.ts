import { test, assert } from 'orca/testing'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readingBridge, preferences } from '../src/ai/reading.mjs'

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
  const live = [
    {
      kind: 'chat',
      hostId: 'local',
      orcaSessionId: chat,
      worktreeId: 'folder',
      agent: 'codex',
      lastAssistantMessage: 'private',
    },
    { kind: 'terminal', hostId: 'local', orcaSessionId: fresh, worktreeId: 'folder' },
  ]
  const bridge = readingBridge({
    run: async (args, signal, host) => {
      hosts.push(host)
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return {
            agents: [
              { id: 'codex', name: 'Codex' },
              { id: 'claude', name: 'Claude' },
            ],
          }
        case 'models':
          return { models: [{ id: 'provider/a' }] }
        case 'list':
          return { agents: [...live] }
        case 'launch':
          if (!fallback) {
            live.push({
              kind: 'chat',
              hostId: 'local',
              orcaSessionId: fresh,
              worktreeId: 'folder',
              agent: 'codex',
            })
          }
          return {
            outcome: { kind: fallback ? 'terminal' : 'structured', handle: 'orca_session_id:' + fresh },
          }
        case 'send':
          return { accepted: true }
        case 'read':
          return {
            kind: 'chat',
            orcaSessionId: args[1].replace('orca_session_id:', ''),
            state: 'done',
            entries: [
              { kind: 'message', role: 'assistant', text: 'private' },
              { kind: 'message', role: 'user', text: calls.findLast((c) => c[0] === 'send')[2] },
              { kind: 'message', role: 'assistant', text: 'answer' },
              { kind: 'message', role: 'user', text: 'other' },
              { kind: 'message', role: 'assistant', text: 'unrelated' },
            ],
          }
        default:
          throw Error('unexpected command ' + args[0])
      }
    },
    store,
    listEnvs: pairedEnvs,
  })
  const prefs = await bridge({
    op: 'readingSave',
    prefs: {
      chat,
      translate: { agent: 'codex', model: 'provider/a', instruction: 'Translate.' },
      explain: { instruction: 'Explain.' },
    },
  })
  return {
    dir,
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
  const { ticket } = await bridge(q)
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
    prefs: { ...q.prefs, host: 'lab-ssh' },
  })
  assert.equal(prefs.host, remoteEnvId)
  await assert.rejects(bridge(q))
  hosts.length = 0
  const { ticket } = await bridge({ ...q, prefs, action: 'explain' })
  assert.equal((await bridge({ op: 'readingReply', ticket })).answer, 'answer')
  // The chat list saved moments ago is reused, so only the send and the reply read hit the remote host.
  assert.deepEqual(hosts, [remoteEnvId, remoteEnvId])
})

test('No send on target drift, terminal fallback, unconfirmed or invalid input', async (t) => {
  const { bridge, calls, q } = await setup(t, true)
  await assert.rejects(bridge({ ...q, confirm: false }))
  await assert.rejects(bridge({ ...q, prefs: { ...q.prefs, chat: fresh } }))
  await assert.rejects(bridge({ ...q, clips: [] }))
  await assert.rejects(bridge(q))
  assert.equal(calls.filter((c) => c[0] === 'send').length, 0)
})

test('Single persistent reading chat is reused across multiple papers, translate/explain, and worker restarts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-single-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const folderWs = 'folder:7236c54b-aaaa-4bbb-8ccc-dddddddddddd'
  const sessionsPath = join(dir, 'reading-sessions.json')
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: folderWs, agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  const makeBridge = () =>
    readingBridge({
      run: async (args) => {
        calls.push(args)
        switch (args[0]) {
          case 'installed':
            return { agents: [{ id: 'codex', name: 'Codex' }] }
          case 'models':
            return { models: [{ id: 'provider/a' }] }
          case 'list':
            return { agents: [...live] }
          case 'launch':
            live.push({
              kind: 'chat',
              hostId: 'local',
              orcaSessionId: fresh,
              worktreeId: folderWs,
              agent: 'codex',
              workspace: 'demo',
            })
            return { outcome: { kind: 'structured', handle: 'orca_session_id:' + fresh } }
          case 'send':
            return { accepted: true }
          default:
            throw Error('unexpected ' + args[0])
        }
      },
      store: preferences(dir),
      listEnvs: pairedEnvs,
      sessionsPath,
    })

  const bridge1 = makeBridge()
  const prefs = await bridge1({
    op: 'readingSave',
    prefs: {
      chat,
      translate: { agent: 'codex', model: 'provider/a', instruction: 'Translate.' },
      explain: { agent: 'codex', model: 'provider/a', instruction: 'Explain.' },
    },
  })
  const paperContextA = {
    lib: 'users/0',
    item: 'PAPER123',
    file: 'DOCX1234',
    page: 2,
    title: 'Paper A',
    abstract: 'Abstract A.',
    pagesText: '[p. 2]\nBody A.',
  }
  const paperContextB = {
    lib: 'users/0',
    item: 'PAPER999',
    file: 'DOCX9999',
    page: 1,
    title: 'Paper B',
    abstract: 'Abstract B.',
    pagesText: '[p. 1]\nBody B.',
  }

  // First explain launches ONE reading chat with folder: selector and sends Paper A context.
  await bridge1({ op: 'readingSend', action: 'explain', prefs, clips, paperContext: paperContextA, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.deepEqual(calls.find((c) => c[0] === 'launch'), [
    'launch',
    '--worktree',
    folderWs,
    '--surface',
    'chat',
    '--agent',
    'codex',
    '--model',
    'provider/a',
  ])
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)
  assert.ok(calls.at(-1)[2].includes('Abstract A.'))

  // Second explain on Paper A reuses the same chat without resending paperContext.
  await bridge1({ op: 'readingSend', action: 'explain', prefs, clips, paperContext: paperContextA, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.ok(!calls.at(-1)[2].includes('paperContext'))

  // Translate with the same route reuses the exact same chat (no second window).
  await bridge1({ op: 'readingSend', action: 'translate', prefs, clips, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)

  // Switching to Paper B reuses the exact same chat and sends Paper B context once.
  const otherClips = [{ ...clips[0], item: 'PAPER999', file: 'DOCX9999', title: 'Paper B' }]
  await bridge1({
    op: 'readingSend',
    action: 'explain',
    prefs,
    clips: otherClips,
    paperContext: paperContextB,
    confirm: true,
  })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)
  assert.ok(calls.at(-1)[2].includes('Abstract B.'))

  // Simulated idle worker reap & restart (brand-new readingBridge instance sharing sessionsPath):
  // still reuses the same open reading chat with ZERO extra launch calls!
  const bridge2 = makeBridge()
  await bridge2({ op: 'readingSend', action: 'translate', prefs, clips: otherClips, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + fresh)

  // readingPaperChat also reuses the exact same chat instead of opening a per-paper tab.
  const pushed = await bridge2({ op: 'readingPaperChat', confirm: true, paperContext: paperContextA })
  assert.equal(pushed.reused, true)
  assert.equal(pushed.chat, fresh)
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1)
  assert.ok(calls.at(-1)[2].includes('Abstract A.'))

  // Clicking readingPaperChat again for the same paper is a no-op reuse.
  const countBefore = calls.length
  const again = await bridge2({ op: 'readingPaperChat', confirm: true, paperContext: paperContextA })
  assert.equal(again.reused, true)
  assert.equal(calls.slice(countBefore).filter((c) => c[0] === 'launch' || c[0] === 'send').length, 0)
})

test('readingPaperChat uses the chosen chat directly with zero launches when no explain override is set', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-default-chat-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'ws-1', agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  const bridge = readingBridge({
    run: async (args) => {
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
    store: preferences(dir),
    listEnvs: pairedEnvs,
  })
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { chat, translate: { instruction: 'Translate.' }, explain: { instruction: 'Explain.' } },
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
  assert.equal(opened.reused, true)
  assert.equal(opened.chat, chat)
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 0)
  assert.ok(calls.at(-1)[2].includes('Context abstract.'))

  // Subsequent explain also stays in the exact same chat.
  await bridge({ op: 'readingSend', action: 'explain', prefs, clips, confirm: true })
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 0)
  assert.equal(calls.at(-1)[1], 'orca_session_id:' + chat)
})

test('readingSendImage validates PNG, stores capture locally, reuses reading chat, and supports remote SSH upload', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-img-'))
  const captureDir = join(dir, 'captures')
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'ws-1', agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  const bridge = readingBridge({
    run: async (args) => {
      calls.push(args)
      switch (args[0]) {
        case 'installed':
          return { agents: [{ id: 'codex', name: 'Codex' }] }
        case 'list':
          return { agents: [...live] }
        case 'send':
          return { accepted: true }
        case 'read':
          return {
            kind: 'chat',
            orcaSessionId: chat,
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
    store: preferences(dir),
    listEnvs: pairedEnvs,
    captureDir,
  })
  const prefs = await bridge({
    op: 'readingSave',
    prefs: { chat, translate: { instruction: 'Translate.' }, explain: { instruction: 'Explain.' } },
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
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 0)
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
  const remoteBridge = readingBridge({
    run: async (args) => {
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
    store: preferences(dir),
    listEnvs: pairedEnvs,
    captureDir,
    uploadRemoteCapture: async (envId, img) => {
      uploaded.push({ envId, len: img.length })
      return '/home/user/.local/share/orca-zotero/captures/remote-shot.png'
    },
    allowed: async () => {},
  })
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

test('Fast translate skips local env discovery, reuses reading chat, and streams partial replies', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'reading-fast-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const live = [
    { kind: 'chat', hostId: 'local', orcaSessionId: chat, worktreeId: 'ws-1', agent: 'codex', workspace: 'demo' },
  ]
  const calls = []
  let envLookups = 0
  let state = 'working'
  const bridge = readingBridge({
    run: async (args) => {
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
    store: preferences(dir),
    listEnvs: async () => {
      envLookups++
      return pairedEnvs()
    },
  })
  const prefs = await bridge({
    op: 'readingSave',
    prefs: {
      chat,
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

  // Second translation reuses the open reading chat with zero extra launch/models calls!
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
