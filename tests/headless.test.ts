import { test, assert } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findZoteroExecutable,
  createAuthStore,
  createHeadlessManager,
} from '../src/zotero/headless.mjs'
import { client } from '../src/zotero/client.mjs'

test('findZoteroExecutable discovers platform defaults and validates overrides strictly', () => {
  const winHit = findZoteroExecutable({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files' },
    exists: (p) => p === 'C:\\Program Files\\Zotero\\zotero.exe',
  })
  assert.equal(winHit, 'C:\\Program Files\\Zotero\\zotero.exe')

  const macHit = findZoteroExecutable({
    platform: 'darwin',
    exists: (p) => p === '/Applications/Zotero.app/Contents/MacOS/zotero',
  })
  assert.equal(macHit, '/Applications/Zotero.app/Contents/MacOS/zotero')

  assert.throws(
    () =>
      findZoteroExecutable({
        customPath: 'C:\\Windows\\System32\\cmd.exe',
        exists: () => true,
      }),
    /路径无效/,
  )
  assert.throws(
    () =>
      findZoteroExecutable({
        customPath: 'zotero.exe',
        exists: () => true,
      }),
    /路径无效/,
  )
  assert.throws(
    () =>
      findZoteroExecutable({
        customPath: 'C:\\Custom\\zotero.exe',
        exists: () => false,
      }),
    /不存在/,
  )
  assert.equal(
    findZoteroExecutable({
      customPath: 'C:\\Custom\\zotero.exe',
      exists: (p) => p === 'C:\\Custom\\zotero.exe',
    }),
    'C:\\Custom\\zotero.exe',
  )
})

test('createAuthStore persists remembered tokens per serverID and clears cleanly', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-auth-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = createAuthStore(dir)
  assert.equal(await store.get('SRV001'), '')
  await store.set('SRV001', 'tok_1234567890abcdef')
  await store.set('SRV002', 'tok_fedcba0987654321')
  assert.equal(await store.get('SRV001'), 'tok_1234567890abcdef')
  assert.equal(await store.has('SRV002'), true)
  const fresh = createAuthStore(dir)
  assert.equal(await fresh.get('SRV001'), 'tok_1234567890abcdef')
  const st = await stat(join(dir, 'auth.json'))
  assert.ok(st.isFile())
  await fresh.clear('SRV001')
  assert.equal(await fresh.get('SRV001'), '')
  assert.equal(await fresh.get('SRV002'), 'tok_fedcba0987654321')
  await fresh.clear()
  assert.equal(await fresh.has('SRV002'), false)
})

test('headless manager starts, stops only managed processes, waits for writes, and switches to desktop', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-hl-mgr-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let apiUp = false
  let writes = 0
  const spawned = []
  const execCalls = []
  const fakeChild = (pid) => {
    const c = new EventEmitter()
    c.pid = pid
    c.unref = () => {}
    return c
  }
  const children = new Map()
  const manager = createHeadlessManager({
    dir,
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files' },
    exists: (p) => p === 'C:\\Program Files\\Zotero\\zotero.exe',
    fetcher: async () => {
      if (!apiUp) throw Error('fetch failed')
      return new Response('ok', { status: 200, headers: { 'Zotero-Server-ID': 'SRV_A' } })
    },
    spawn: (exe, args, opts) => {
      const pid = 40000 + spawned.length
      const c = fakeChild(pid)
      spawned.push({ exe, args, opts, pid })
      children.set(pid, c)
      setTimeout(() => {
        apiUp = true
      }, 20)
      return c
    },
    execFile: (cmd, args, _opts, cb) => {
      execCalls.push({ cmd, args })
      if (cmd === 'taskkill' && args.includes('/F')) {
        const pidIdx = args.indexOf('/PID')
        const pid = Number(args[pidIdx + 1])
        apiUp = false
        children.get(pid)?.emit('exit', 0)
      }
      cb(null, '')
    },
    activeWrites: () => writes,
    pollIntervalMs: 15,
    startTimeoutMs: 2000,
    stopGraceMs: 30,
    settleMs: 10,
  })

  // Initial stopped status
  const s0 = await manager.status()
  assert.equal(s0.mode, 'stopped')
  assert.equal(s0.executable, 'C:\\Program Files\\Zotero\\zotero.exe')

  // Save autoStart setting
  await manager.saveSettings({ autoStart: true })
  assert.equal((await manager.loadSettings()).autoStart, true)

  // Start headless
  const s1 = await manager.startHeadless()
  assert.equal(s1.mode, 'headless')
  assert.equal(s1.managed, true)
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].args, ['--headless'])

  // Calling startHeadless while already running does not spawn a second process
  await manager.startHeadless()
  assert.equal(spawned.length, 1)

  // Switch to desktop stops headless first (after in-flight write finishes), then launches GUI without --headless
  writes = 1
  setTimeout(() => {
    writes = 0
  }, 40)
  const s2 = await manager.switchToDesktop()
  assert.equal(s2.mode, 'external')
  assert.equal(s2.managed, false)
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[1].args, [])
  assert.ok(execCalls.some((c) => c.cmd === 'taskkill'))

  // stopHeadless refuses to terminate external user-opened Zotero
  const s3 = await manager.stopHeadless()
  assert.equal(s3.stopped, false)
  assert.equal(s3.mode, 'external')
})

test('client persists remembered write tokens for headless writes and refuses invisible auth prompts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-hl-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const authStore = createAuthStore(dir)
  let headlessMode = false
  let revoked = false
  const calls = []
  const fetcher = async (url, init) => {
    const { pathname } = new URL(url)
    calls.push({ pathname, method: init.method, key: init.headers['Zotero-API-Key'] })
    const ok = (data, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'Zotero-Server-ID': 'SRV_HEADLESS' } })
    if (pathname === '/api/') return ok({})
    if (pathname.endsWith('/groups')) return ok([])
    if (pathname === '/api/local/authorize') return ok({ key: 'remembered_key_1234567890', remember: true })
    if (init.method === 'POST') {
      if (revoked || init.headers['Zotero-API-Key'] !== 'remembered_key_1234567890') return ok({}, 401)
      return ok({ successful: { 0: { key: 'MARK9999' } } })
    }
    throw Error('unexpected ' + pathname)
  }

  // 1. Desktop mode: authorize once with remember=true -> token saved to disk.
  const c1 = client(fetcher, { authStore, isHeadless: () => headlessMode })
  await c1({ op: 'connect' })
  const res1 = await c1({
    op: 'note',
    server: 'SRV_HEADLESS',
    confirm: true,
    key: 'PAPER001',
    text: 'hello',
  })
  assert.equal(res1.key, 'MARK9999')
  assert.equal(await authStore.get('SRV_HEADLESS'), 'remembered_key_1234567890')

  // 2. New worker session in --headless mode: reuses persisted token without calling /api/local/authorize!
  headlessMode = true
  calls.length = 0
  const c2 = client(fetcher, { authStore: createAuthStore(dir), isHeadless: () => headlessMode })
  await c2({ op: 'connect' })
  const res2 = await c2({
    op: 'note',
    server: 'SRV_HEADLESS',
    confirm: true,
    key: 'PAPER001',
    text: 'from headless',
  })
  assert.equal(res2.key, 'MARK9999')
  assert.equal(
    calls.some((c) => c.pathname === '/api/local/authorize'),
    false,
  )

  // 3. When token is revoked in Zotero while running headless: clears saved token and fails fast (never hangs on authorize).
  revoked = true
  calls.length = 0
  await assert.rejects(
    c2({ op: 'note', server: 'SRV_HEADLESS', confirm: true, key: 'PAPER001', text: 'revoked' }),
    /后台无界面模式无法弹出/,
  )
  assert.equal(await authStore.get('SRV_HEADLESS'), '')
  assert.equal(
    calls.some((c) => c.pathname === '/api/local/authorize'),
    false,
  )
})
