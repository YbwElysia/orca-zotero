// Managed Zotero --headless background lifecycle and remembered Local API write-token store.
// Only spawns allowlisted Zotero executables without a shell, never terminates user-opened Zotero.
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync, execFile as nodeExecFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'

const defaultDir = join(homedir(), '.orca-zotero')
const apiUrl = 'http://127.0.0.1:23119/api/'

function defaultExists(filePath) {
  try {
    accessSync(filePath, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

function validZoteroBinary(filePath) {
  if (typeof filePath !== 'string') return false
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.length > 500 || !isAbsolute(trimmed)) return false
  return /^zotero(?:\.exe)?$/i.test(basename(trimmed))
}

export function candidatePaths({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') {
    return [
      join(env.ProgramFiles || 'C:\\Program Files', 'Zotero', 'zotero.exe'),
      join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Zotero', 'zotero.exe'),
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Zotero', 'zotero.exe') : '',
    ].filter(Boolean)
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Zotero.app/Contents/MacOS/zotero',
      join(home, 'Applications', 'Zotero.app', 'Contents', 'MacOS', 'zotero'),
    ]
  }
  return [
    '/usr/bin/zotero',
    '/usr/local/bin/zotero',
    '/opt/zotero/zotero',
    join(home, '.local', 'bin', 'zotero'),
    join(home, 'Zotero', 'zotero'),
  ]
}

export function findZoteroExecutable({
  customPath = '',
  platform = process.platform,
  env = process.env,
  home = homedir(),
  exists = defaultExists,
} = {}) {
  const override = typeof customPath === 'string' ? customPath.trim() : ''
  if (override) {
    if (!validZoteroBinary(override))
      throw Error('Zotero 可执行文件路径无效，请选择 zotero 或 zotero.exe')
    if (!exists(override)) throw Error('指定的 Zotero 可执行文件不存在')
    return override
  }
  for (const candidate of candidatePaths({ platform, env, home })) {
    if (exists(candidate)) return candidate
  }
  return null
}

async function atomicWriteJSON(file, data) {
  await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } catch (e) {
    await rm(temp, { force: true }).catch(() => {})
    throw e
  }
}

export function createAuthStore(dir = defaultDir) {
  const file = join(dir, 'auth.json')
  async function load() {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean = {}
        for (const [sid, token] of Object.entries(parsed)) {
          if (
            typeof sid === 'string' &&
            /^[A-Za-z0-9_-]{1,64}$/.test(sid) &&
            typeof token === 'string' &&
            /^[A-Za-z0-9_-]{8,128}$/.test(token)
          ) {
            clean[sid] = token
          }
        }
        return clean
      }
    } catch {
      /* No saved tokens yet. */
    }
    return {}
  }
  return {
    async get(serverId) {
      if (!serverId) return ''
      const map = await load()
      return map[serverId] || ''
    },
    async has(serverId) {
      return Boolean(await this.get(serverId))
    },
    async set(serverId, token) {
      if (
        typeof serverId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(serverId) ||
        typeof token !== 'string' ||
        !/^[A-Za-z0-9_-]{8,128}$/.test(token)
      )
        return
      const map = await load()
      map[serverId] = token
      await atomicWriteJSON(file, map)
    },
    async clear(serverId) {
      const map = await load()
      if (serverId) {
        if (!Object.hasOwn(map, serverId)) return
        delete map[serverId]
        if (Object.keys(map).length) await atomicWriteJSON(file, map)
        else await rm(file, { force: true }).catch(() => {})
      } else {
        await rm(file, { force: true }).catch(() => {})
      }
    },
  }
}

export function createHeadlessManager({
  dir = defaultDir,
  platform = process.platform,
  env = process.env,
  home = homedir(),
  exists = defaultExists,
  fetcher = fetch,
  spawn = nodeSpawn,
  spawnSync = nodeSpawnSync,
  execFile = nodeExecFile,
  authStore = createAuthStore(dir),
  activeWrites = () => 0,
  pollIntervalMs = 300,
  startTimeoutMs = 20000,
  stopGraceMs = 1800,
  settleMs = 350,
} = {}) {
  const settingsFile = join(dir, 'headless.json')
  let managed = null // { child, pid, exited }
  let transition = Promise.resolve()

  function serialize(fn) {
    const next = transition.then(fn, fn)
    transition = next.catch(() => {})
    return next
  }

  async function loadSettings() {
    try {
      const raw = JSON.parse(await readFile(settingsFile, 'utf8'))
      return {
        autoStart: raw?.autoStart === true,
        executablePath: typeof raw?.executablePath === 'string' ? raw.executablePath.trim() : '',
      }
    } catch {
      return { autoStart: false, executablePath: '' }
    }
  }

  async function saveSettings(patch = {}) {
    const current = await loadSettings()
    const autoStart =
      typeof patch.autoStart === 'boolean' ? patch.autoStart : current.autoStart
    const executablePath =
      typeof patch.executablePath === 'string'
        ? patch.executablePath.trim()
        : current.executablePath
    if (executablePath) {
      if (!validZoteroBinary(executablePath))
        throw Error('Zotero 可执行文件路径无效，请选择 zotero 或 zotero.exe')
      if (!exists(executablePath)) throw Error('指定的 Zotero 可执行文件不存在')
    }
    const next = { autoStart, executablePath }
    await atomicWriteJSON(settingsFile, next)
    return next
  }

  async function probeAPI(timeoutMs = 1200) {
    try {
      const res = await fetcher(apiUrl, {
        method: 'GET',
        headers: { 'Zotero-API-Version': '3' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
      const serverId = res.headers?.get?.('Zotero-Server-ID') || ''
      if (res.ok) return { reachable: true, disabled: false, serverId }
      if (res.status === 403) return { reachable: false, disabled: true, serverId }
      return { reachable: false, disabled: false, serverId }
    } catch {
      return { reachable: false, disabled: false, serverId: '' }
    }
  }

  function isManagedRunning() {
    return Boolean(managed && !managed.exited)
  }

  async function status() {
    const [settings, probe] = await Promise.all([loadSettings(), probeAPI()])
    let executable = null
    try {
      executable = findZoteroExecutable({
        customPath: settings.executablePath,
        platform,
        env,
        home,
        exists,
      })
    } catch {
      executable = null
    }
    const runningManaged = isManagedRunning()
    const mode = runningManaged
      ? 'headless'
      : probe.reachable || probe.disabled
        ? 'external'
        : 'stopped'
    const hasSavedAuth = probe.serverId ? await authStore.has(probe.serverId) : false
    return {
      mode,
      managed: runningManaged,
      pid: runningManaged ? managed.pid : null,
      apiReachable: probe.reachable,
      apiDisabled: probe.disabled,
      serverId: probe.serverId,
      executable,
      autoStart: settings.autoStart,
      executablePath: settings.executablePath,
      hasSavedAuth,
    }
  }

  async function runExec(cmd, args) {
    return new Promise((resolve) => {
      try {
        execFile(cmd, args, { windowsHide: true, timeout: 4000 }, (err, stdout) => {
          resolve({ ok: !err, stdout: String(stdout || '') })
        })
      } catch {
        resolve({ ok: false, stdout: '' })
      }
    })
  }

  async function terminateManaged() {
    if (!managed || managed.exited) {
      managed = null
      return false
    }
    const target = managed
    const pid = Number(target.pid)
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      managed = null
      return false
    }
    // Wait briefly if a Zotero write request is currently in flight so SQLite never aborts mid-write.
    const writeDeadline = Date.now() + 5000
    while (activeWrites() > 0 && Date.now() < writeDeadline) {
      await new Promise((r) => setTimeout(r, 100))
    }

    if (platform === 'win32') {
      // Zotero's launcher spawns the real Gecko child process; try graceful WM_CLOSE on child first.
      const kids = await runExec('powershell', [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | Select-Object -ExpandProperty ProcessId`,
      ])
      const childPids = kids.stdout
        .split(/\r?\n/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isSafeInteger(n) && n > 0)
      for (const cpid of childPids) {
        await runExec('taskkill', ['/PID', String(cpid)])
      }
      const graceEnd = Date.now() + stopGraceMs
      while (!target.exited && Date.now() < graceEnd) {
        await new Promise((r) => setTimeout(r, 120))
      }
      if (!target.exited) {
        await runExec('taskkill', ['/PID', String(pid), '/T', '/F'])
      }
    } else {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {}
      const graceEnd = Date.now() + stopGraceMs
      while (!target.exited && Date.now() < graceEnd) {
        await new Promise((r) => setTimeout(r, 120))
      }
      if (!target.exited) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    }

    const closeDeadline = Date.now() + 4000
    while (Date.now() < closeDeadline) {
      const p = await probeAPI(500)
      if (target.exited && !p.reachable && !p.disabled) break
      await new Promise((r) => setTimeout(r, 150))
    }
    if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs))
    if (managed === target) managed = null
    return true
  }

  function disposeSync() {
    if (!managed || managed.exited) return
    const pid = Number(managed.pid)
    managed = null
    if (!Number.isSafeInteger(pid) || pid <= 0) return
    try {
      if (platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 3000,
        })
      } else {
        process.kill(pid, 'SIGTERM')
      }
    } catch {}
  }

  async function startHeadless() {
    return serialize(async () => {
      const before = await probeAPI()
      if (before.reachable) return status()
      if (before.disabled) {
        throw Error(
          'Zotero 已在运行但未开启本地通讯。请在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。',
        )
      }
      const settings = await loadSettings()
      const exe = findZoteroExecutable({
        customPath: settings.executablePath,
        platform,
        env,
        home,
        exists,
      })
      if (!exe) {
        throw Error(
          '未自动找到 Zotero 安装路径，请在「设置 → Zotero 后台托管」指定 zotero 可执行文件。',
        )
      }
      const child = spawn(exe, ['--headless'], {
        stdio: 'ignore',
        windowsHide: true,
        detached: false,
      })
      const entry = { child, pid: child.pid, exited: false }
      managed = entry
      child.once('exit', () => {
        entry.exited = true
        if (managed === entry) managed = null
      })
      child.once('error', () => {
        entry.exited = true
        if (managed === entry) managed = null
      })

      const deadline = Date.now() + startTimeoutMs
      while (Date.now() < deadline) {
        if (entry.exited) {
          throw Error(
            'Zotero 无界面后台进程已退出，可能已有 Zotero 桌面版正在运行或配置被占用。请点击刷新或检查 Zotero 状态。',
          )
        }
        const probe = await probeAPI(900)
        if (probe.reachable) return status()
        if (probe.disabled) {
          throw Error(
            '后台 Zotero 已启动，但未开启本地通讯。请点「切换到桌面界面」，在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。',
          )
        }
        await new Promise((r) => setTimeout(r, pollIntervalMs))
      }
      await terminateManaged()
      throw Error('Zotero 后台启动超时，请尝试打开桌面版 Zotero 检查。')
    })
  }

  async function stopHeadless() {
    return serialize(async () => {
      const stopped = await terminateManaged()
      return { ...(await status()), stopped }
    })
  }

  async function switchToDesktop() {
    return serialize(async () => {
      const settings = await loadSettings()
      const exe = findZoteroExecutable({
        customPath: settings.executablePath,
        platform,
        env,
        home,
        exists,
      })
      if (!exe) {
        throw Error(
          '未自动找到 Zotero 安装路径，请在「设置 → Zotero 后台托管」指定 zotero 可执行文件。',
        )
      }
      if (isManagedRunning()) {
        await terminateManaged()
      } else {
        const probe = await probeAPI()
        if (probe.reachable || probe.disabled) {
          return { ...(await status()), alreadyDesktop: true }
        }
      }
      const gui = spawn(exe, [], {
        stdio: 'ignore',
        detached: true,
      })
      gui.unref?.()
      const deadline = Date.now() + startTimeoutMs
      while (Date.now() < deadline) {
        const probe = await probeAPI(900)
        if (probe.reachable || probe.disabled) break
        await new Promise((r) => setTimeout(r, pollIntervalMs))
      }
      return status()
    })
  }

  return {
    status,
    loadSettings,
    saveSettings,
    startHeadless,
    stopHeadless,
    switchToDesktop,
    isManagedRunning,
    disposeSync,
    authStore,
  }
}
