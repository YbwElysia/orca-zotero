import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile, appendFile, rename, rm, readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

function check(ok, msg = '请求格式错误') {
  if (!ok) throw Error(msg)
}

// Only accept bytes chosen in the panel. No path from the frame is ever opened.
export function pdfReceiver(dir = join(homedir(), '.orca-zotero', 'staged')) {
  const pending = new Map()
  async function discard(s) {
    pending.delete(s.id)
    clearTimeout(s.timer)
    await rm(s.path, { force: true })
  }
  async function prepare() {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    for (const name of await readdir(dir)) {
      if (!/^(?:[0-9a-f]{64}\.pdf|[0-9a-f-]{36}\.part)$/.test(name)) continue
      const path = join(dir, name)
      try {
        const file = await lstat(path)
        if (file.isFile() && file.mtimeMs < Date.now() - 7 * 86400000) await rm(path)
      } catch {
        /* Already removed or in use. */
      }
    }
  }
  return async (q, owner) => {
    let s = pending.get(q.id)
    if (!q.id) {
      const hasSize = q.size !== undefined && q.size !== null
      const streaming = !hasSize && typeof q.final === 'boolean'
      check(
        pending.size < 8 &&
          q.offset === 0 &&
          (streaming || (Number.isSafeInteger(q.size) && q.size > 0)),
        '请选择有效的 PDF',
      )
      const id = randomUUID()
      s = {
        id,
        path: join(dir, id + '.part'),
        size: hasSize ? q.size : null,
        offset: 0,
        hash: createHash('sha256'),
        owner,
      }
      pending.set(id, s)
    }
    check(s && s.owner === owner && !s.busy && q.offset === s.offset, '附件暂存已过期或分块顺序错误')
    s.busy = true
    clearTimeout(s.timer)
    try {
      if (q.cancel) {
        await discard(s)
        return { cancelled: true }
      }
      check(typeof q.data === 'string' && q.data.length <= 360000)
      const bytes = Buffer.from(q.data, 'base64')
      check(
        bytes.length &&
          (s.size === null || s.offset + bytes.length <= s.size) &&
          bytes.toString('base64') === q.data,
      )
      if (!s.offset) {
        check(bytes.subarray(0, 1024).includes('%PDF-'), '请选择有效的 PDF')
        await prepare()
        await writeFile(s.path, bytes, { flag: 'wx', mode: 0o600 })
      } else await appendFile(s.path, bytes)
      s.offset += bytes.length
      s.hash.update(bytes)
      const done = s.size !== null ? s.offset === s.size : q.final === true
      if (done) {
        const hash = s.hash.digest('hex')
        await rename(s.path, join(dir, hash + '.pdf'))
        pending.delete(s.id)
        return { size: s.offset, hash }
      }
      s.timer = setTimeout(() => discard(s).catch(() => {}), 120000)
      s.timer.unref()
      return { id: s.id }
    } catch (e) {
      await discard(s)
      throw e
    } finally {
      s.busy = false
    }
  }
}
