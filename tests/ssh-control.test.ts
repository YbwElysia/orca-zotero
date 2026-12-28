import { test, assert } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkLocalSkillInstalled,
  deploySkillOverSsh,
  installLocalSkill,
  mergeOrcaSshHosts,
  removeSkillOverSsh,
  sshArgs,
  uninstallLocalSkill,
  uploadCaptureOverSsh,
  validSshAlias,
} from '../src/ssh/ssh.mjs'
import { createBridgeController, publishStatus, resolveNodeExecutable } from '../src/ssh/control.mjs'

function fakeSpawn({ stdout = '', stderr = '', code = 0, capture } = {}) {
  return (exe, args, opts) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    const stdinChunks = []
    child.stdin = Object.assign(new EventEmitter(), {
      end(data) {
        if (data !== undefined) stdinChunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)))
        capture?.({ exe, args, opts, stdin: Buffer.concat(stdinChunks) })
        queueMicrotask(() => {
          if (stdout) child.stdout.emit('data', Buffer.from(stdout))
          if (stderr) child.stderr.emit('data', Buffer.from(stderr))
          child.emit('close', code)
        })
      },
    })
    child.kill = () => {}
    return child
  }
}

test('SSH alias validation blocks option injection and shell characters; sshArgs puts -- before host', () => {
  assert.equal(validSshAlias('gpu-box.lab'), 'gpu-box.lab')
  assert.equal(validSshAlias('alice@10.0.0.5'), 'alice@10.0.0.5')
  for (const bad of ['', '-oProxyCommand=calc', 'host name', 'a;rm -rf /', 'a\nb', '../x'])
    assert.throws(() => validSshAlias(bad))
  const args = sshArgs('gpu-box', 'python3 -I --version')
  const dashDash = args.indexOf('--')
  assert.ok(dashDash > 0)
  assert.equal(args[dashDash + 1], 'gpu-box')
  assert.equal(args[dashDash + 2], 'python3 -I --version')
  assert.ok(args.includes('BatchMode=yes') && args.includes('StrictHostKeyChecking=yes'))
})

test('mergeOrcaSshHosts prioritizes connected paired Orca environments', () => {
  const hosts = mergeOrcaSshHosts(
    {
      hosts: [
        { kind: 'local', id: 'local', name: 'this machine' },
        { kind: 'ssh', id: 'ssh-off', name: 'alpha', connected: false },
        { kind: 'ssh', id: 'ssh-on', name: 'beta', connected: true },
        { kind: 'ssh', id: 'ssh-paired', name: 'gamma', connected: true },
      ],
    },
    {
      environments: [
        { id: 'env-1', name: 'gamma', hostPlatform: 'linux', orcadDeployment: { sshTargetId: 'ssh-paired' } },
      ],
    },
  )
  assert.deepEqual(
    hosts.map((h) => [h.name, h.connected, h.environmentId]),
    [
      ['gamma', true, 'env-1'],
      ['beta', true, ''],
      ['alpha', false, ''],
    ],
  )
})

test('deploySkillOverSsh and uploadCaptureOverSsh pipe payloads over stdin with shell:false', async () => {
  let seen
  const deployed = await deploySkillOverSsh('gpu-box', {
    spawnImpl: fakeSpawn({
      stdout: JSON.stringify({ installed: ['/home/u/.agents/skills/zotero-local'] }),
      capture: (c) => (seen = c),
    }),
  })
  assert.deepEqual(deployed.installed, ['/home/u/.agents/skills/zotero-local'])
  assert.equal(seen.opts.shell, false)
  const payload = JSON.parse(seen.stdin.toString('utf8'))
  assert.ok(Buffer.from(payload.files['SKILL.md'], 'base64').toString('utf8').includes('zotero-local'))
  assert.ok(Buffer.from(payload.files['zotero.py'], 'base64').toString('utf8').includes('--serve'))

  const removed = await removeSkillOverSsh('gpu-box', {
    spawnImpl: fakeSpawn({
      stdout: JSON.stringify({ removed: ['/home/u/.agents/skills/zotero-local'] }),
      capture: (c) => (seen = c),
    }),
  })
  assert.deepEqual(removed.removed, ['/home/u/.agents/skills/zotero-local'])
  assert.equal(seen.opts.shell, false)

  const validPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32, 7),
  ]).toString('base64')
  await assert.rejects(uploadCaptureOverSsh('gpu-box', Buffer.from('nope').toString('base64')))
  const remotePath = await uploadCaptureOverSsh('gpu-box', validPng, {
    spawnImpl: fakeSpawn({
      stdout: JSON.stringify({ path: '/home/u/.local/share/orca-zotero/captures/a.png' }),
      capture: (c) => (seen = c),
    }),
  })
  assert.equal(remotePath, '/home/u/.local/share/orca-zotero/captures/a.png')
  assert.equal(seen.stdin.length, 40)
})

test('installLocalSkill writes bridge-entry pointer and uninstallLocalSkill completely removes all written files', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'zotero-home-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, '.gemini', 'config'), { recursive: true })
  const res = await installLocalSkill({ home })
  assert.equal(res.installed.length, 2)
  assert.ok((await readFile(join(home, '.orca-zotero', 'bridge-entry.txt'), 'utf8')).includes('local.mjs'))
  assert.ok((await readFile(join(home, '.gemini', 'config', 'skills', 'zotero-local', 'SKILL.md'), 'utf8')).includes('zotero-local'))
  assert.equal((await checkLocalSkillInstalled(home)).installed, true)

  const undone = await uninstallLocalSkill({ home })
  assert.equal(undone.removed.length, 3)
  const after = await checkLocalSkillInstalled(home)
  assert.equal(after.installed, false)
  assert.equal(after.hasEntry, false)
  await assert.rejects(readFile(join(home, '.orca-zotero', 'bridge-entry.txt'), 'utf8'))
})

test('bridge controller saves config, starts/stops sessions, syncs/removes remote skill, and resolves env SSH alias', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zotero-bridge-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const synced = []
  const removed = []
  let spawns = 0
  const hosts = [{ id: 'ssh-1', name: 'lab-gpu', connected: true, environmentId: 'env-1', environmentName: 'lab-gpu', platform: 'linux' }]
  const ctrl = createBridgeController({
    dir: join(dir, 'bridge'),
    home: dir,
    listHosts: async () => hosts,
    deploySkill: async (alias) => {
      synced.push(alias)
      return { installed: ['/home/u/.agents/skills/zotero-local'] }
    },
    removeRemoteSkill: async (alias) => {
      removed.push(alias)
      return { removed: ['/home/u/.agents/skills/zotero-local'] }
    },
    allowed: async () => {},
    spawnWorker: (sessionId, alias, bdir) => {
      spawns++
      queueMicrotask(() =>
        publishStatus(bdir, { id: sessionId, status: 'online', sshAlias: alias, hostName: 'lab-gpu', error: '' }),
      )
      return new EventEmitter()
    },
  })

  const initial = await ctrl.handle({ op: 'bridgeStatus' })
  assert.equal(initial.status, 'offline')
  assert.equal(initial.hosts[0].name, 'lab-gpu')

  const started = await ctrl.handle({
    op: 'bridgeStart',
    confirm: true,
    hostId: 'ssh-1',
    hostName: 'lab-gpu',
    sshAlias: 'lab-gpu',
    environmentId: 'env-1',
  })
  assert.equal(started.status, 'online')
  assert.equal(started.activeAlias, 'lab-gpu')
  assert.equal(spawns, 1)
  assert.deepEqual(synced, ['lab-gpu'])
  assert.equal(await ctrl.resolveSshAliasForEnvironment('env-1'), 'lab-gpu')

  // Syncing remote skill while online restarts the detached worker so updated skill + bridge code take effect immediately.
  const resynced = await ctrl.handle({ op: 'bridgeSyncSkill', confirm: true, sshAlias: 'lab-gpu' })
  assert.equal(resynced.status, 'online')
  assert.equal(spawns, 2)
  assert.deepEqual(synced, ['lab-gpu', 'lab-gpu'])

  // Removing remote skill stops an active bridge to that host and deletes remote skill dirs.
  const cleaned = await ctrl.handle({ op: 'bridgeRemoveRemoteSkill', confirm: true, sshAlias: 'lab-gpu' })
  assert.equal(cleaned.status, 'offline')
  assert.deepEqual(removed, ['lab-gpu'])
  assert.deepEqual(cleaned.config.installedPaths, [])
})

test('resolveNodeExecutable avoids Bun AOT orca-runtime and Electron binaries', () => {
  // Real Node.js binary is reused directly.
  assert.equal(
    resolveNodeExecutable({
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      versions: { node: '22.20.0' },
      platform: 'win32',
      env: {},
      exists: () => false,
    }),
    'C:\\Program Files\\nodejs\\node.exe',
  )

  // Orca's Bun AOT runtime (orca-runtime.exe) must resolve real node.exe from PATH.
  assert.equal(
    resolveNodeExecutable({
      execPath: 'C:\\Users\\u\\AppData\\Local\\Programs\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe',
      versions: { node: '22.0.0', bun: '1.2.0' },
      platform: 'win32',
      env: { Path: '"D:\\Programing\\nodejs";C:\\Windows\\System32' },
      exists: (p) => p === 'D:\\Programing\\nodejs\\node.exe',
    }),
    'D:\\Programing\\nodejs\\node.exe',
  )

  // Electron binary with minimal PATH falls back to well-known POSIX Node locations.
  assert.equal(
    resolveNodeExecutable({
      execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
      versions: { node: '22.0.0', electron: '45.0.0' },
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin' },
      exists: (p) => p === '/opt/homebrew/bin/node',
    }),
    '/opt/homebrew/bin/node',
  )
})

test('maybeAutoConnect respects manual disconnect, serializes concurrent attempts, and reports ENOENT clearly', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zotero-autoconnect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let spawns = 0
  let syncs = 0
  let failEnoent = false
  const hosts = [{ id: 'ssh-1', name: 'gpu-1', connected: true, environmentId: 'env-1', environmentName: 'gpu-1', platform: 'linux' }]
  const ctrl = createBridgeController({
    dir: join(dir, 'bridge'),
    home: dir,
    listHosts: async () => hosts,
    deploySkill: async () => {
      syncs++
      return { installed: ['/home/u/.agents/skills/zotero-local'] }
    },
    allowed: async () => {},
    spawnWorker: (sessionId, alias, bdir) => {
      spawns++
      const worker = new EventEmitter()
      queueMicrotask(() => {
        if (failEnoent) {
          const err = Object.assign(new Error('spawn node.exe ENOENT'), { code: 'ENOENT' })
          worker.emit('error', err)
          return
        }
        publishStatus(bdir, { id: sessionId, status: 'online', sshAlias: alias, hostName: 'gpu-1', error: '' })
      })
      return worker
    },
  })

  await ctrl.handle({
    op: 'bridgeSave',
    confirm: true,
    config: { hostId: 'ssh-1', hostName: 'gpu-1', sshAlias: 'gpu-1', environmentId: 'env-1', autoConnect: true },
  })

  // Concurrent auto-connect calls only spawn once.
  await Promise.all([ctrl.maybeAutoConnect(), ctrl.maybeAutoConnect()])
  assert.equal(spawns, 1)
  assert.equal(syncs, 1)

  // Manual disconnect prevents periodic auto-connect from overriding user intent.
  await ctrl.handle({ op: 'bridgeStop' })
  await ctrl.maybeAutoConnect()
  assert.equal(spawns, 1)

  // Re-enabling autoConnect clears manualStopped; ENOENT gives actionable Node.js error message.
  failEnoent = true
  await ctrl.handle({
    op: 'bridgeSave',
    confirm: true,
    config: { hostId: 'ssh-1', hostName: 'gpu-1', sshAlias: 'gpu-1', environmentId: 'env-1', autoConnect: true },
  })
  const failed = await ctrl.handle({ op: 'bridgeStart', confirm: true, sshAlias: 'gpu-1' })
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /Node\.js/)
})
