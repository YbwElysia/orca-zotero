import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile, lstat, rm } from 'node:fs/promises'

function check(ok, msg = '请求格式错误') {
  if (!ok) throw Error(msg)
}
function key(s) {
  check(typeof s === 'string' && /^[A-Z0-9]{8}$/.test(s), '无效的 Zotero key')
  return s
}

export async function stagedPDF(pdf, dir = join(homedir(), '.orca-zotero', 'staged')) {
  check(
    pdf &&
      typeof pdf === 'object' &&
      typeof pdf.hash === 'string' &&
      /^[a-f0-9]{64}$/.test(pdf.hash) &&
      Number.isSafeInteger(pdf.size) &&
      pdf.size > 0,
    '附件格式错误',
  )
  const file = join(dir, pdf.hash + '.pdf')
  const meta = await lstat(file)
  check(meta.isFile() && meta.size === pdf.size, '暂存文件已改变')
  const bytes = await readFile(file)
  check(
    bytes.length === pdf.size &&
      bytes.subarray(0, 1024).includes('%PDF-') &&
      createHash('sha256').update(bytes).digest('hex') === pdf.hash,
    'PDF 与选择时不一致',
  )
  return { bytes, cleanup: () => rm(file, { force: true }).catch(() => {}) }
}

// Zotero 10 Local API: create an imported attachment, authorize, transfer, register.
// Never follow the returned upload URL. Only accept a local upload identifier.
export async function uploadPDF(parent, bytes, { write, request }, q, signal) {
  const filename = `${key(parent)}.pdf`,
    path = 'users/0/items'
  const child = await write(
    path,
    'POST',
    [
      {
        itemType: 'attachment',
        parentItem: parent,
        linkMode: 'imported_file',
        title: 'PDF',
        contentType: 'application/pdf',
        filename,
      },
    ],
    q,
    signal,
  )
  const endpoint = path + '/' + key(child.key) + '/file'
  // MD5 is required by the Zotero file transport protocol, not used to authenticate the upload.
  const params = {
    md5: createHash('md5').update(bytes).digest('hex'),
    filename,
    filesize: bytes.length,
    mtime: Date.now(),
    contentType: 'application/pdf',
  }
  const token = await write(endpoint, 'POST', new URLSearchParams(params), q, signal)
  if (!token.exists) {
    check(
      typeof token.uploadKey === 'string' && /^[A-Za-z0-9]{32}$/.test(token.uploadKey),
      '无效的本地上传凭据',
    )
    const timeoutMs = Math.max(120000, Math.ceil(bytes.length / (512 * 1024)) * 1000)
    const uploadSignal = signal || AbortSignal.timeout(timeoutMs)
    await request('local/uploads/' + token.uploadKey, {
      method: 'POST',
      body: bytes,
      signal: uploadSignal,
    })
    await write(endpoint, 'POST', new URLSearchParams({ upload: token.uploadKey }), q, signal)
  }
  return child.key
}
