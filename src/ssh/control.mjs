// Manage the generic Orca-matched SSH bridge lifecycle, configuration, and skill sync.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants as fsConstants } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  checkLocalSkillInstalled,
  deploySkillOverSsh,
  installLocalSkill,
  mergeOrcaSshHosts,
  registerLocalBridgeEntry,
  removeSkillOverSsh,
  uninstallLocalSkill,
  validSshAlias,
} from './ssh.mjs'
import { requireAllowed } from '../config/permissions.mjs'

export const defaultBridgeDir = join(homedir(), '.orca-zotero', 'bridge')
export const sessionFile = (dir = defaultBridgeDir) => join(dir, 'session.json')
const statusFile = (dir = defaultBridgeDir) => join(dir, 'status.json')
const configFile = (dir = defaultBridgeDir) => join(dir, 'config.json')
const currentServiceEntry = fileURLToPath(new URL('./service.mjs', import.meta.url))

function defaultExists(path) {
  try {
    accessSync(path, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

export function resolveNodeExecutable({
  execPath = process.execPath,
  versions = process.versions,
  platform = process.platform,
  env = process.env,
  exists = defaultExists,
} = {}) {
  const bin = platform === 'win32' ? 'node.exe' : 'node'
  // Only reuse process.execPath when running inside a genuine Node.js binary,
  // never inside Electron or Orca's Bun AOT runtime (orca-runtime.exe).
  if (
    typeof execPath === 'string' &&
    !versions?.electron &&
    !versions?.bun &&
    /^node(?:\.exe)?$/i.test(basename(execPath))
  ) {
    return execPath
  }
  const rawPath = env.PATH || env.Path || ''
  for (const dir of rawPath.split(platform === 'win32' ? ';' : ':')) {
    const trimmed = dir.trim().replace(/^"(.*)"$/, '$1')
    if (!trimmed) continue
    const candidate = join(trimmed, bin)
    if (exists(candidate)) return candidate
  }
  const fallbacks =
    platform === 'win32'
      ? [
          join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
          join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
          env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe') : '',
        ]
      : ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']
  for (const candidate of fallbacks.filter(Boolean)) {
    if (exists(candidate)) return candidate
  }
  return bin
}

async function writeAtomic(path, data) {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

export async function publishStatus(dir = defaultBridgeDir, payload) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeAtomic(statusFile(dir), { ...payload, time: Date.now() })
}

function cleanConfig(raw = {}) {
  const hostId = typeof raw.hostId === 'string' ? raw.hostId.trim().slice(0, 128) : ''
  const hostName = typeof raw.hostName === 'string' ? raw.hostName.trim().slice(0, 128) : ''
  const sshAliasRaw = typeof raw.sshAlias === 'string' ? raw.sshAlias.trim() : ''
  const sshAlias = sshAliasRaw ? validSshAlias(sshAliasRaw) : ''
  const environmentId = typeof raw.environmentId === 'string' ? raw.environmentId.trim().slice(0, 128) : ''
  const autoConnect = raw.autoConnect === true
  const installedPaths = Array.isArray(raw.installedPaths)
    ? raw.installedPaths.filter((x) => typeof x === 'string').slice(0, 8)
    : []
  return { hostId, hostName, sshAlias, environmentId, autoConnect, installedPaths }
}

export function isPermanentBridgeError(message = '') {
  return /主机指纹未确认|免密认证失败|无法解析该主机名|缺少 python3|未找到 Node\.js|host key verification failed|permission denied|publickey|could not resolve hostname/i.test(
    String(message || ''),
  )
}

export function createBridgeController({
  dir = defaultBridgeDir,
  home = homedir(),
  listHosts,
  deploySkill = deploySkillOverSsh,
  removeRemoteSkill = removeSkillOverSsh,
  installLocal = installLocalSkill,
  uninstallLocal = uninstallLocalSkill,
  checkLocal = checkLocalSkillInstalled,
  allowed = requireAllowed,
  spawnWorker,
} = {}) {
  let changing = false
  let manualStopped = false
  let pausedError = ''
  const syncedAliases = new Set()

  async function loadConfig() {
    try {
      return cleanConfig(JSON.parse(await readFile(configFile(dir), 'utf8')))
    } catch (e) {
      if (e.code === 'ENOENT') return cleanConfig()
      return cleanConfig()
    }
  }

  async function saveConfig(patch) {
    const current = await loadConfig()
    const next = cleanConfig({ ...current, ...patch })
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeAtomic(configFile(dir), next)
    return next
  }

  async function readLiveState() {
    try {
      const desired = JSON.parse(await readFile(sessionFile(dir), 'utf8'))
      const data = JSON.parse(await readFile(statusFile(dir), 'utf8'))
      const fresh = data.id === desired.id && Date.now() - data.time < 15000
      return {
        status: fresh ? data.status : 'offline',
        activeAlias: fresh && ['online', 'connecting'].includes(data.status) ? data.sshAlias || desired.sshAlias : '',
        activeHost: fresh && ['online', 'connecting'].includes(data.status) ? data.hostName || desired.hostName : '',
        serviceEntry: typeof desired.serviceEntry === 'string' ? desired.serviceEntry : '',
        error: data.id === desired.id && data.error ? String(data.error) : '',
      }
    } catch {
      try {
        const data = JSON.parse(await readFile(statusFile(dir), 'utf8'))
        if (data.status === 'failed' && Date.now() - data.time < 60000 && data.error) {
          return { status: 'failed', activeAlias: '', activeHost: '', error: String(data.error) }
        }
      } catch {}
      return { status: 'offline', activeAlias: '', activeHost: '', error: '' }
    }
  }

  async function getHosts(signal) {
    if (typeof listHosts === 'function') return listHosts(signal)
    return []
  }

  async function fullStatus(signal, { includeHosts = true } = {}) {
    const [live, config, localSkill, hosts] = await Promise.all([
      readLiveState(),
      loadConfig(),
      checkLocal(home).catch(() => ({ installed: false, path: '' })),
      includeHosts ? getHosts(signal).catch(() => []) : Promise.resolve([]),
    ])
    return {
      ...live,
      config,
      hosts,
      localSkill,
    }
  }

  async function stopBridge() {
    let oldPid = null
    try {
      const data = JSON.parse(await readFile(statusFile(dir), 'utf8'))
      if (Number.isSafeInteger(data.pid) && data.pid > 0 && data.pid !== process.pid) oldPid = data.pid
    } catch {}
    await rm(sessionFile(dir), { force: true }).catch(() => {})
    if (oldPid) {
      try {
        process.kill(oldPid, 'SIGTERM')
      } catch {}
    }
    for (let i = 0; i < 15; i++) {
      await sleep(150)
      if (oldPid) {
        try {
          process.kill(oldPid, 0)
          continue
        } catch {
          oldPid = null
        }
      }
      const live = await readLiveState()
      if (live.status === 'offline' || live.status === 'failed') break
    }
  }

  function defaultSpawnWorker(sessionId, sshAlias) {
    const node = resolveNodeExecutable()
    const entry = fileURLToPath(new URL('./service.mjs', import.meta.url))
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) =>
        /^(PATH|PATHEXT|USERPROFILE|HOME|SystemRoot|WINDIR|APPDATA|LOCALAPPDATA|TEMP|TMP|SSH_AUTH_SOCK|LANG|USERNAME|USER|USERDOMAIN|HOMEDRIVE|HOMEPATH|COMSPEC|PROGRAMDATA|SYSTEMDRIVE|ALLUSERSPROFILE|PROGRAMFILES|OS)$/i.test(
          name,
        ),
      ),
    )
    const child = spawn(node, [entry, sessionId, sshAlias, dir], {
      cwd: home,
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
      env,
    })
    child.unref()
    return child
  }

  async function startBridge(
    { hostId, hostName, sshAlias, environmentId, syncSkill = true, forceRestart = false },
    signal,
    lang,
  ) {
    await allowed(['remoteBridge'], lang)
    const saved = await loadConfig()
    const targetAlias = validSshAlias(sshAlias || saved.sshAlias || hostName || saved.hostName)
    const targetHostName = (hostName || saved.hostName || targetAlias).trim()
    const targetHostId = (hostId ?? saved.hostId) || ''
    const targetEnvId = (environmentId ?? saved.environmentId) || ''

    // Stop any previous bridge session cleanly before switching hosts or upgrading a stale worker.
    const existing = await readLiveState()
    const upToDate = existing.serviceEntry === currentServiceEntry
    if (existing.status === 'online' && existing.activeAlias === targetAlias && upToDate && !forceRestart) {
      return fullStatus(signal)
    }
    if (['online', 'connecting'].includes(existing.status)) {
      await stopBridge()
    }

    let installedPaths = saved.installedPaths
    if (syncSkill) {
      const deployed = await deploySkill(targetAlias, { signal })
      installedPaths = deployed.installed
      syncedAliases.add(targetAlias)
    }
    manualStopped = false
    pausedError = ''
    await saveConfig({
      hostId: targetHostId,
      hostName: targetHostName,
      sshAlias: targetAlias,
      environmentId: targetEnvId,
      installedPaths,
    })

    const id = randomUUID()
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeAtomic(sessionFile(dir), {
      id,
      sshAlias: targetAlias,
      hostId: targetHostId,
      hostName: targetHostName,
      environmentId: targetEnvId,
      serviceEntry: currentServiceEntry,
    })
    await publishStatus(dir, {
      id,
      status: 'connecting',
      sshAlias: targetAlias,
      hostName: targetHostName,
      error: '',
    })

    let failed = false
    let spawnErr = ''
    const worker = (spawnWorker || defaultSpawnWorker)(id, targetAlias, dir)
    worker?.once?.('error', (err) => {
      failed = true
      spawnErr =
        err?.code === 'ENOENT'
          ? '未找到 Node.js（node），请确认本机已安装 Node.js 并加入 PATH。'
          : err?.message
            ? `SSH 桥接进程启动失败：${err.message}`
            : ''
    })
    for (let i = 0; i < 60; i++) {
      await sleep(250)
      const current = await readLiveState()
      if (current.status !== 'connecting') {
        if (current.status === 'failed' && isPermanentBridgeError(current.error)) {
          pausedError = current.error
        }
        return fullStatus(signal)
      }
      if (failed || (worker && worker.exitCode !== null && worker.exitCode !== undefined)) {
        const finalError = current.error || spawnErr || 'SSH 桥接进程启动失败。'
        if (isPermanentBridgeError(finalError)) pausedError = finalError
        await publishStatus(dir, {
          id,
          status: 'failed',
          sshAlias: targetAlias,
          hostName: targetHostName,
          error: finalError,
        })
        return fullStatus(signal)
      }
    }
    return fullStatus(signal)
  }

  async function resolveSshAliasForEnvironment(envId, signal) {
    const config = await loadConfig()
    if (config.sshAlias && config.environmentId && config.environmentId === envId) {
      return config.sshAlias
    }
    const hosts = await getHosts(signal).catch(() => [])
    const matched = hosts.find((h) => h.environmentId === envId || h.name === envId)
    if (matched) return validSshAlias(matched.name)
    if (config.sshAlias) return config.sshAlias
    return ''
  }

  async function maybeAutoConnect(signal) {
    if (changing) return
    changing = true
    try {
      await allowed(['remoteBridge'], 'en')
      const config = await loadConfig()
      const live = await readLiveState()
      const stale = ['online', 'connecting'].includes(live.status) && live.serviceEntry !== currentServiceEntry
      if (['online', 'connecting'].includes(live.status) && !stale) return
      if (!stale && (manualStopped || pausedError || !config.autoConnect || !config.sshAlias)) return
      if (!stale && live.status === 'failed' && isPermanentBridgeError(live.error)) {
        pausedError = live.error
        return
      }
      const targetAlias = stale ? live.activeAlias || config.sshAlias : config.sshAlias
      if (!targetAlias) return
      const hosts = await getHosts(signal).catch(() => [])
      const match = hosts.find(
        (h) => (config.hostId && h.id === config.hostId) || h.name === config.hostName || h.name === targetAlias,
      )
      // Auto-connect only when the matched SSH host is currently connected in Orca.
      if (!stale && hosts.length && match && !match.connected) return
      const shouldSync = stale || !syncedAliases.has(targetAlias) || !config.installedPaths?.length
      await startBridge({ ...config, sshAlias: targetAlias, syncSkill: shouldSync, forceRestart: stale }, signal, 'en')
    } catch {
    } finally {
      changing = false
    }
  }

  async function handle(q, { signal } = {}) {
    const lang = q.lang || 'zh-CN'
    if (q.op === 'bridgeStatus') return fullStatus(signal, { includeHosts: q.includeHosts !== false })
    if (q.op === 'bridgeSave') {
      if (q.confirm !== true) throw Error('请在远程 SSH 设置中确认保存')
      if (q.config?.autoConnect === true) manualStopped = false
      pausedError = ''
      await saveConfig(q.config || {})
      return fullStatus(signal)
    }
    if (q.op === 'bridgeInstallLocalSkill') {
      if (q.confirm !== true) throw Error('请确认安装本机 Zotero 技能')
      const result = await installLocal({ home })
      return { ...(await fullStatus(signal, { includeHosts: false })), installedPaths: result.installed }
    }
    if (q.op === 'bridgeUninstallLocalSkill') {
      if (q.confirm !== true) throw Error('请确认卸载本机 Zotero 技能')
      const result = await uninstallLocal({ home })
      return { ...(await fullStatus(signal, { includeHosts: false })), removedPaths: result.removed }
    }
    if (changing) throw Error('正在处理远程 SSH 连接，请稍候…')
    changing = true
    try {
      if (q.op === 'bridgeStop') {
        manualStopped = true
        await stopBridge()
        return fullStatus(signal)
      }
      if (q.op === 'bridgeSyncSkill') {
        if (q.confirm !== true) throw Error('请确认同步远程技能')
        await allowed(['remoteBridge'], lang)
        const saved = await loadConfig()
        const targetAlias = validSshAlias(q.sshAlias || saved.sshAlias || q.hostName || saved.hostName)
        const live = await readLiveState()
        const wasActive = ['online', 'connecting'].includes(live.status) && live.activeAlias === targetAlias
        const deployed = await deploySkill(targetAlias, { signal })
        syncedAliases.add(targetAlias)
        await saveConfig({
          ...(q.hostId !== undefined ? { hostId: q.hostId } : {}),
          ...(q.hostName !== undefined ? { hostName: q.hostName } : {}),
          sshAlias: targetAlias,
          ...(q.environmentId !== undefined ? { environmentId: q.environmentId } : {}),
          installedPaths: deployed.installed,
        })
        if (wasActive) {
          // Restart the detached worker & remote --serve process so updated skill + bridge code take effect immediately.
          const restarted = await startBridge(
            {
              hostId: q.hostId ?? saved.hostId,
              hostName: q.hostName ?? saved.hostName,
              sshAlias: targetAlias,
              environmentId: q.environmentId ?? saved.environmentId,
              syncSkill: false,
              forceRestart: true,
            },
            signal,
            lang,
          )
          return { ...restarted, installedPaths: deployed.installed }
        }
        return { ...(await fullStatus(signal)), installedPaths: deployed.installed }
      }
      if (q.op === 'bridgeRemoveRemoteSkill') {
        if (q.confirm !== true) throw Error('请确认卸载远程技能')
        await allowed(['remoteBridge'], lang)
        const saved = await loadConfig()
        const targetAlias = validSshAlias(q.sshAlias || saved.sshAlias || q.hostName || saved.hostName)
        const live = await readLiveState()
        if (['online', 'connecting'].includes(live.status) && live.activeAlias === targetAlias) {
          await stopBridge()
        }
        const removed = await removeRemoteSkill(targetAlias, { signal })
        syncedAliases.delete(targetAlias)
        await saveConfig({ installedPaths: [] })
        return { ...(await fullStatus(signal)), removedPaths: removed.removed }
      }
      if (q.op === 'bridgeStart') {
        if (q.confirm !== true) throw Error('请确认连接远程 SSH 主机')
        pausedError = ''
        return await startBridge(q, signal, lang)
      }
      throw Error('未知的远程桥接操作')
    } finally {
      changing = false
    }
  }

  return {
    handle,
    loadConfig,
    resolveSshAliasForEnvironment,
    maybeAutoConnect,
    ensureLocalEntry: async () => {
      try {
        const local = await checkLocal(home)
        if (local.installed) await registerLocalBridgeEntry(undefined, home)
      } catch {}
    },
  }
}

export { mergeOrcaSshHosts }
