import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const defaults = Object.freeze({
  writeLibrary: true,
  uploadAttachments: true,
  sendModelsAndChat: true,
  importChat: true,
  remoteBridge: false,
  remoteWrite: false,
})
const legacyKeys = new Set(['remoteSharing', 'remoteProposals'])
const messages = {
  writeLibrary: ['插件权限已禁用文库写入。', 'Library writes are disabled in plugin permissions.'],
  uploadAttachments: [
    '插件权限已禁用附件上传。',
    'Attachment uploads are disabled in plugin permissions.',
  ],
  sendModelsAndChat: [
    '插件权限已禁用模型和对话发送。',
    'Sending to models or chats is disabled in plugin permissions.',
  ],
  importChat: [
    '插件权限已禁用对话导入预览。',
    'Chat import previews are disabled in plugin permissions.',
  ],
  remoteBridge: [
    '插件权限已禁用远程 SSH 文库访问。',
    'Remote SSH library access is disabled in plugin permissions.',
  ],
  remoteWrite: [
    '插件权限已禁用远程 SSH 写入文库。',
    'Remote SSH library writes are disabled in plugin permissions.',
  ],
  invalid: [
    '只能在本机面板确认更改插件权限。',
    'Plugin permissions can only be changed or viewed in this local panel.',
  ],
  storage: ['无法读取或保存插件权限。', 'Could not read or save plugin permissions.'],
}
const error = (id, lang) => Error(messages[id][lang === 'en' ? 1 : 0])
const writeOps = new Set([
  'mark',
  'trashMark',
  'restoreMark',
  'comment',
  'createCollection',
  'updateCollection',
  'deleteCollection',
  'note',
  'updateNote',
  'trashNote',
  'restoreNote',
  'addRelated',
  'removeRelated',
  'article',
  'importPaper',
  'attachPDF',
  'update',
  'trashItem',
  'restoreItem',
])
const sendOps = new Set(['readingSend', 'readingPaperChat', 'readingSendImage', 'graphAnalyze', 'graphSendToChat'])
const bridgeWriteOps = new Set(['bridgeStart', 'bridgeSyncSkill', 'bridgeRemoveRemoteSkill'])
const valid = (value, allowLegacy = false) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([key, enabled]) =>
      (Object.hasOwn(defaults, key) || (allowLegacy && legacyKeys.has(key))) &&
      typeof enabled === 'boolean',
  )

export function createPermissions({ file = join(homedir(), '.orca-zotero', 'permissions.json') } = {}) {
  let queue = Promise.resolve()
  async function load(lang) {
    try {
      const value = JSON.parse(await readFile(file, 'utf8'))
      if (!valid(value, true)) throw Error('Invalid permissions file')
      const cleaned = {}
      for (const key of Object.keys(defaults))
        cleaned[key] = typeof value[key] === 'boolean' ? value[key] : defaults[key]
      return cleaned
    } catch (e) {
      if (e.code === 'ENOENT') return { ...defaults }
      throw error('storage', lang)
    }
  }
  async function requireAllowed(keys, lang) {
    if (!keys.length) return
    const state = await load(lang)
    for (const key of keys) if (state[key] !== true) throw error(key, lang)
  }
  async function save(changes, lang) {
    const current = await load(lang)
    const next = { ...current, ...changes }
    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    } catch {
      await rm(tmp, { force: true }).catch(() => {})
      throw error('storage', lang)
    }
    return { permissions: next }
  }
  async function access(q, caller) {
    const { op, lang } = q || {}
    if (op === 'permissions' || op === 'savePermissions') {
      // Only the local Orca panel handler calls access; panel identity is host-supplied, never from q.
      if (!caller?.panel?.id) throw error('invalid', lang)
      if (op === 'permissions') return { permissions: await load(lang) }
      if (q.confirm !== true || !valid(q.changes)) throw error('invalid', lang)
      const changing = queue.then(() => save(q.changes, lang))
      queue = changing.catch(() => {})
      return changing
    }
    if (writeOps.has(op)) await requireAllowed(['writeLibrary'], lang)
    if (op === 'stagePDF' || op === 'attachPDF' || (op === 'importPaper' && q.pdf != null))
      await requireAllowed(['uploadAttachments'], lang)
    if (sendOps.has(op)) await requireAllowed(['sendModelsAndChat'], lang)
    if (bridgeWriteOps.has(op)) await requireAllowed(['remoteBridge'], lang)
    if (op === 'importChat' && q.source !== 'paste') await requireAllowed(['importChat'], lang)
  }
  return { access, requireAllowed }
}

export const { access, requireAllowed } = createPermissions()
