// Detached SSH stdio bridge worker. Outlives the idle-reaped plugin worker,
// monitors session ownership + plugin permissions, and answers read-only Zotero queries.
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { queries } from './queries.mjs'
import { formatSshError, sshArgs, sshExecutable, validSshAlias } from './ssh.mjs'
import { publishStatus, sessionFile } from './control.mjs'
import { requireAllowed } from '../config/permissions.mjs'

const id = process.argv[2]
const rawAlias = process.argv[3]
const baseDir = process.argv[4] || join(homedir(), '.orca-zotero', 'bridge')

let sshAlias
try {
  if (!/^[a-f0-9-]{36}$/i.test(id || '')) process.exit(1)
  sshAlias = validSshAlias(rawAlias)
} catch {
  process.exit(1)
}

async function readDesired() {
  try {
    return JSON.parse(await readFile(sessionFile(baseDir), 'utf8'))
  } catch {
    return null
  }
}

async function sessionAllowed() {
  try {
    const current = await readDesired()
    if (!current || current.id !== id) return false
    await requireAllowed(['remoteBridge'], 'en')
    return true
  } catch {
    return false
  }
}

if (!(await sessionAllowed())) process.exit(1)

const remoteCmd = 'exec python3 -I -u "$HOME/.agents/skills/zotero-local/zotero.py" --serve'
const peer = spawn(sshExecutable(), sshArgs(sshAlias, remoteCmd), {
  shell: false,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
})

const query = queries(undefined, undefined, undefined, sshAlias)
let online = false,
  working = false,
  buffer = '',
  stderr = '',
  closing = false

async function finish(errorMessage = '') {
  if (closing) return
  closing = true
  try {
    peer.kill()
  } catch {}
  try {
    const current = await readDesired()
    if (current?.id === id) {
      const nextStatus = errorMessage ? 'failed' : online ? 'offline' : 'failed'
      const reason =
        errorMessage || (online ? '' : formatSshError(stderr, 'SSH 桥接未能建立，请检查远程主机连接。'))
      await publishStatus(baseDir, {
        id,
        pid: process.pid,
        status: nextStatus,
        sshAlias,
        hostName: current.hostName || sshAlias,
        error: reason,
      })
    }
  } catch {}
  process.exit(0)
}

peer.stderr.on('data', (chunk) => {
  if (stderr.length < 8192) stderr += chunk.toString('utf8')
})
peer.on('error', (err) => finish(`无法启动 ssh：${err.message}`))
peer.on('close', () => finish())
peer.stdin.on('error', () => finish())
process.on('SIGTERM', () => finish())
process.on('SIGINT', () => finish())
process.on('uncaughtException', (err) => finish(`SSH 桥接异常退出：${err?.message || err}`))
process.on('unhandledRejection', (err) => finish(`SSH 桥接异常退出：${err?.message || err}`))

setTimeout(() => {
  if (!online) finish(formatSshError(stderr, 'SSH 桥接握手超时，请确认远程主机在线且支持 python3。'))
}, 15000)

let ticking = false
setInterval(async () => {
  if (ticking || closing) return
  ticking = true
  try {
    if (!(await sessionAllowed())) return finish()
    if (online) {
      const current = await readDesired()
      await publishStatus(baseDir, {
        id,
        pid: process.pid,
        status: 'online',
        sshAlias,
        hostName: current?.hostName || sshAlias,
        error: '',
      })
    }
  } catch {
    finish()
  } finally {
    ticking = false
  }
}, 2000)

peer.stdout.setEncoding('utf8')
peer.stdout.on('data', async (chunk) => {
  buffer += chunk
  if (buffer.length > 1536 * 1024) return finish('远程请求过大，已断开连接。')
  while (buffer.includes('\n')) {
    const nl = buffer.indexOf('\n')
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    if (!online) {
      try {
        const hello = JSON.parse(line)
        if (hello?.ready === 1) {
          online = true
          const current = await readDesired()
          await publishStatus(baseDir, {
            id,
            status: 'online',
            sshAlias,
            hostName: current?.hostName || sshAlias,
            error: '',
          })
          continue
        }
      } catch {}
      return finish(formatSshError(stderr, '远程桥接启动异常。'))
    }
    if (working) return finish('远程请求乱序，已断开连接。')
    working = true
    try {
      let response
      try {
        const request = JSON.parse(line)
        const data = await query(request)
        response = JSON.stringify({ data })
      } catch (e) {
        response = JSON.stringify({
          error:
            e?.message ||
            'Zotero query failed. Check local Zotero, item or attachment key, and page range.',
        })
      }
      if (!(await sessionAllowed()) || closing) return finish()
      peer.stdin.write(response + '\n')
    } catch {
      finish()
    } finally {
      working = false
    }
  }
})
