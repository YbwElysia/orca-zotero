// Generic OpenSSH helpers for Orca-matched SSH hosts: host discovery, skill sync, and remote capture upload.
// Never uses a shell, never hardcodes host names, and validates every alias before passing after "--".
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const sshAliasPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/
const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const remotePathPattern = /^\/[^\0\r\n]{1,500}\.png$/

const REMOTE_INSTALL_PY = [
  'import base64,json,os,pathlib,sys,tempfile',
  'os.umask(0o077)',
  'p=json.loads(sys.stdin.read())',
  'home=pathlib.Path.home()',
  'targets=[home/".agents"/"skills"/"zotero-local"]',
  'for parent in (home/".claude",home/".codex",home/".gemini"/"config",home/".gemini"/"antigravity"):',
  ' if parent.is_dir(): targets.append(parent/"skills"/"zotero-local")',
  'installed=[]',
  'for d in targets:',
  ' d.mkdir(parents=True,exist_ok=True)',
  ' for name,b64 in p["files"].items():',
  '  if name not in ("SKILL.md","zotero.py"): raise ValueError("bad file")',
  '  raw=base64.b64decode(b64)',
  '  fd,tmp=tempfile.mkstemp(dir=str(d),prefix=".tmp-")',
  '  try:',
  '   os.write(fd,raw); os.close(fd)',
  '   os.chmod(tmp,0o700 if name.endswith(".py") else 0o600)',
  '   os.replace(tmp,d/name)',
  '  except Exception:',
  '   try: os.unlink(tmp)',
  '   except OSError: pass',
  '   raise',
  ' obsolete=d/"collect.py"',
  ' if obsolete.exists():',
  '  try: obsolete.unlink()',
  '  except OSError: pass',
  ' installed.append(str(d))',
  'print(json.dumps({"installed":installed}))',
].join('\n')

const REMOTE_CAPTURE_PY = [
  'import json,os,pathlib,sys,time,uuid',
  'os.umask(0o077)',
  'data=sys.stdin.buffer.read(6*1024*1024+1)',
  'if len(data)<24 or len(data)>6*1024*1024 or data[:8]!=b"\\x89PNG\\r\\n\\x1a\\n":',
  ' raise ValueError("Invalid PNG")',
  'd=pathlib.Path.home()/".local"/"share"/"orca-zotero"/"captures"',
  'd.mkdir(mode=0o700,parents=True,exist_ok=True)',
  'now=time.time()',
  'for f in d.glob("*.png"):',
  ' try:',
  '  if f.is_file() and now-f.stat().st_mtime>86400: f.unlink()',
  ' except OSError: pass',
  'out=d/(str(uuid.uuid4())+".png")',
  'fd=os.open(str(out),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)',
  'try: os.write(fd,data)',
  'finally: os.close(fd)',
  'print(json.dumps({"path":str(out)}))',
].join('\n')

const REMOTE_REMOVE_PY = [
  'import json,pathlib,shutil',
  'home=pathlib.Path.home()',
  'targets=[home/".agents"/"skills"/"zotero-local"]',
  'for parent in (home/".claude",home/".codex",home/".gemini"/"config",home/".gemini"/"antigravity"):',
  ' targets.append(parent/"skills"/"zotero-local")',
  'removed=[]',
  'for d in targets:',
  ' if d.is_symlink():',
  '  d.unlink(); removed.append(str(d))',
  ' elif d.is_dir():',
  '  shutil.rmtree(d); removed.append(str(d))',
  'print(json.dumps({"removed":removed}))',
].join('\n')

export function sshExecutable() {
  if (process.platform === 'win32' && process.env.SystemRoot)
    return join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe')
  return 'ssh'
}

export function validSshAlias(value) {
  if (typeof value !== 'string' || !sshAliasPattern.test(value.trim()))
    throw Error('SSH 主机名无效，请检查 Orca 中配置的 SSH 别名')
  return value.trim()
}

export function sshArgs(alias, remoteCommand) {
  const target = validSshAlias(alias)
  return [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '--',
    target,
    remoteCommand,
  ]
}

export function formatSshError(stderr, fallback) {
  const text = String(stderr || '').trim()
  if (/host key verification failed/i.test(text))
    return 'SSH 主机指纹未确认，请先在终端手工 ssh 连接一次并信任主机密钥。'
  if (/permission denied|publickey|authentication/i.test(text))
    return 'SSH 免密认证失败，请确认本机密钥可无密码登录该主机。'
  if (/could not resolve hostname/i.test(text))
    return 'SSH 无法解析该主机名，请确认它与 ~/.ssh/config 中的 Host 别名一致。'
  if (/timed out|connection refused|unreachable|reset by peer/i.test(text))
    return 'SSH 连接超时或被拒绝，请检查网络或 Orca SSH 连接状态。'
  if (/python3.*not found|No such file.*python3/i.test(text))
    return '远程主机缺少 python3，无法运行 Zotero 桥接技能。'
  return fallback + (text ? ` (${text.split(/\r?\n/)[0].slice(0, 120)})` : '')
}

export function runSshCommand(
  alias,
  remoteCommand,
  { stdinData = '', signal, timeoutMs = 20000, spawnImpl = spawn } = {},
) {
  const args = sshArgs(alias, remoteCommand)
  return new Promise((resolve, reject) => {
    const child = spawnImpl(sshExecutable(), args, {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '',
      stderr = '',
      settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        child.kill()
        finish(Error('SSH 操作超时，请检查远程主机连接。'))
      }
    }, timeoutMs)
    const onAbort = () => {
      child.kill()
      finish(Error('SSH 操作已取消。'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    function finish(err, value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve(value)
    }
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 256 * 1024) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 16 * 1024) stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => finish(Error(`无法启动 ssh：${err.message}`)))
    child.on('close', (code) => {
      if (code === 0) finish(null, { stdout: stdout.trim(), stderr: stderr.trim() })
      else finish(Error(formatSshError(stderr, `SSH 执行失败（退出码 ${code ?? 'unknown'}）`)))
    })
    child.stdin.on('error', () => {})
    if (stdinData) child.stdin.end(stdinData)
    else child.stdin.end()
  })
}

export async function readSkillBundle(skillDir = fileURLToPath(new URL('../../skills/zotero-local', import.meta.url))) {
  const [skillMd, zoteroPy] = await Promise.all([
    readFile(join(skillDir, 'SKILL.md')),
    readFile(join(skillDir, 'zotero.py')),
  ])
  return { 'SKILL.md': skillMd, 'zotero.py': zoteroPy }
}

export async function deploySkillOverSsh(
  alias,
  { signal, spawnImpl = spawn, skillDir } = {},
) {
  const files = await readSkillBundle(skillDir)
  const payload = JSON.stringify({
    files: {
      'SKILL.md': files['SKILL.md'].toString('base64'),
      'zotero.py': files['zotero.py'].toString('base64'),
    },
  })
  const remoteCmd = `python3 -I -c '${REMOTE_INSTALL_PY}'`
  const { stdout } = await runSshCommand(alias, remoteCmd, {
    stdinData: payload,
    signal,
    timeoutMs: 25000,
    spawnImpl,
  })
  const line = stdout.split(/\r?\n/).findLast((l) => l.trim().startsWith('{'))
  let parsed
  try {
    parsed = JSON.parse(line || '{}')
  } catch {
    throw Error('远程技能同步返回格式异常')
  }
  if (!Array.isArray(parsed.installed) || !parsed.installed.length)
    throw Error('远程技能同步未返回安装路径')
  return { installed: parsed.installed.map((x) => String(x)) }
}

export async function removeSkillOverSsh(alias, { signal, spawnImpl = spawn } = {}) {
  const remoteCmd = `python3 -I -c '${REMOTE_REMOVE_PY}'`
  const { stdout } = await runSshCommand(alias, remoteCmd, {
    signal,
    timeoutMs: 25000,
    spawnImpl,
  })
  const line = stdout.split(/\r?\n/).findLast((l) => l.trim().startsWith('{'))
  let parsed
  try {
    parsed = JSON.parse(line || '{}')
  } catch {
    throw Error('远程技能卸载返回格式异常')
  }
  if (!Array.isArray(parsed.removed)) throw Error('远程技能卸载未返回结果')
  return { removed: parsed.removed.map((x) => String(x)) }
}

export async function uploadCaptureOverSsh(
  alias,
  base64Png,
  { signal, spawnImpl = spawn } = {},
) {
  if (typeof base64Png !== 'string' || !base64Png.length || base64Png.length > 8 * 1024 * 1024)
    throw Error('截图无效或超过 6 MiB')
  const bytes = Buffer.from(base64Png, 'base64')
  if (bytes.length < 24 || bytes.length > 6 * 1024 * 1024 || !bytes.subarray(0, 8).equals(pngMagic))
    throw Error('截图无效或超过 6 MiB')
  const remoteCmd = `python3 -I -c '${REMOTE_CAPTURE_PY}'`
  const { stdout } = await runSshCommand(alias, remoteCmd, {
    stdinData: bytes,
    signal,
    timeoutMs: 25000,
    spawnImpl,
  })
  const line = stdout.split(/\r?\n/).findLast((l) => l.trim().startsWith('{'))
  let parsed
  try {
    parsed = JSON.parse(line || '{}')
  } catch {
    throw Error('远程截图上传失败')
  }
  if (typeof parsed.path !== 'string' || !remotePathPattern.test(parsed.path))
    throw Error('远程截图返回路径无效')
  return parsed.path
}

async function dirExists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function writeAtomic(path, content, mode = 0o600) {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, content, { mode, flag: 'wx' })
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

function localSkillTargets(home = homedir()) {
  return [
    join(home, '.agents', 'skills', 'zotero-local'),
    join(home, '.claude', 'skills', 'zotero-local'),
    join(home, '.codex', 'skills', 'zotero-local'),
    join(home, '.gemini', 'config', 'skills', 'zotero-local'),
    join(home, '.gemini', 'antigravity', 'skills', 'zotero-local'),
  ]
}

export async function registerLocalBridgeEntry(
  localEntry = fileURLToPath(new URL('./local.mjs', import.meta.url)),
  home = homedir(),
) {
  const dir = join(home, '.orca-zotero')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeAtomic(join(dir, 'bridge-entry.txt'), localEntry + '\n', 0o600)
  return localEntry
}

export async function checkLocalSkillInstalled(home = homedir()) {
  const found = []
  for (const dir of localSkillTargets(home)) {
    const [hasMd, hasPy] = await Promise.all([
      dirExists(join(dir, 'SKILL.md')),
      dirExists(join(dir, 'zotero.py')),
    ])
    if (hasMd || hasPy) found.push(dir)
  }
  const hasEntry = await dirExists(join(home, '.orca-zotero', 'bridge-entry.txt'))
  return {
    installed: found.length > 0,
    path: found[0] || join(home, '.agents', 'skills', 'zotero-local'),
    paths: found,
    hasEntry,
  }
}

export async function uninstallLocalSkill({ home = homedir() } = {}) {
  const removed = []
  for (const dir of localSkillTargets(home)) {
    if (await dirExists(dir)) {
      await rm(dir, { recursive: true, force: true })
      removed.push(dir)
    }
  }
  const entry = join(home, '.orca-zotero', 'bridge-entry.txt')
  if (await dirExists(entry)) {
    await rm(entry, { force: true })
    removed.push(entry)
  }
  return { removed }
}

export async function installLocalSkill({
  skillDir,
  localEntry = fileURLToPath(new URL('./local.mjs', import.meta.url)),
  home = homedir(),
} = {}) {
  await registerLocalBridgeEntry(localEntry, home)
  const files = await readSkillBundle(skillDir)
  const targets = [join(home, '.agents', 'skills', 'zotero-local')]
  const candidates = [
    join(home, '.claude'),
    join(home, '.codex'),
    join(home, '.gemini', 'config'),
    join(home, '.gemini', 'antigravity'),
  ]
  for (const parent of candidates) {
    if (await dirExists(parent)) targets.push(join(parent, 'skills', 'zotero-local'))
  }
  const installed = []
  for (const dir of targets) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeAtomic(join(dir, 'SKILL.md'), files['SKILL.md'], 0o600)
    await writeAtomic(join(dir, 'zotero.py'), files['zotero.py'], 0o700)
    await rm(join(dir, 'collect.py'), { force: true }).catch(() => {})
    installed.push(dir)
  }
  return { installed }
}

export function mergeOrcaSshHosts(hostData, envData) {
  const envBySshId = new Map()
  const envByName = new Map()
  for (const e of envData?.environments || []) {
    if (!e || typeof e.id !== 'string') continue
    if (typeof e.orcadDeployment?.sshTargetId === 'string') envBySshId.set(e.orcadDeployment.sshTargetId, e)
    if (typeof e.name === 'string' && e.name.trim()) envByName.set(e.name.trim(), e)
  }
  const out = []
  const seen = new Set()
  for (const h of hostData?.hosts || []) {
    if (h?.kind !== 'ssh' || typeof h.id !== 'string' || typeof h.name !== 'string') continue
    const name = h.name.trim()
    if (!name || seen.has(h.id)) continue
    seen.add(h.id)
    const env = envBySshId.get(h.id) || envByName.get(name) || null
    out.push({
      id: h.id,
      name,
      connected: h.connected === true,
      environmentId: env?.id || '',
      environmentName: typeof env?.name === 'string' ? env.name.trim() : '',
      platform: typeof env?.hostPlatform === 'string' ? env.hostPlatform : '',
    })
  }
  // Connected + Orca-paired hosts first, then connected SSH hosts, then paired offline, then others.
  out.sort((a, b) => {
    const score = (x) => (x.connected ? 4 : 0) + (x.environmentId ? 2 : 0)
    return score(b) - score(a) || a.name.localeCompare(b.name)
  })
  return out
}
