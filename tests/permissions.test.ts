import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPermissions } from '../src/config/permissions.mjs'

const panel = { panel: { id: 'synthetic-panel' } }
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'zotero-permissions-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'permissions.json')
  const { access, requireAllowed } = createPermissions({ file })
  const save = (changes) => access({ op: 'savePermissions', confirm: true, changes }, panel)
  return { access, requireAllowed, save, file }
}

test('permissions default to existing access with remote SSH opt-in; only confirmed local panel changes persist', async (t) => {
  const { access, save, file } = await fixture(t)
  const load = () => access({ op: 'permissions', lang: 'en' }, panel)
  const initial = (await load()).permissions
  assert.deepEqual(initial, {
    writeLibrary: true,
    uploadAttachments: true,
    sendModelsAndChat: true,
    importChat: true,
    remoteBridge: false,
    remoteWrite: false,
  })
  // Remote SSH operations are blocked by default until the user explicitly opts in.
  for (const op of ['bridgeStart', 'bridgeSyncSkill', 'bridgeRemoveRemoteSkill'])
    await assert.rejects(access({ op, lang: 'en' }, panel), /Remote SSH library access is disabled/)
  assert.equal(await access({ op: 'mark' }, panel), undefined)
  await assert.rejects(
    access({ op: 'savePermissions', confirm: true, changes: { writeLibrary: false }, panel }),
    /本机面板/,
  )
  await assert.rejects(
    access({ op: 'savePermissions', changes: { writeLibrary: false } }, panel),
    /确认/,
  )
  await assert.rejects(save({ systemAdmin: true }), /插件权限/)
  await assert.rejects(save({ writeLibrary: 'false' }), /插件权限/)
  await Promise.all([
    save({ writeLibrary: false }),
    save({ uploadAttachments: false }),
    save({ sendModelsAndChat: false }),
    save({ importChat: false }),
    save({ remoteBridge: false }),
    save({ remoteWrite: false }),
  ])
  for (const op of [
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
    await assert.rejects(access({ op, lang: 'en' }, panel), /Library writes are disabled/)
  await save({ writeLibrary: true })
  await assert.rejects(access({ op: 'stagePDF', lang: 'en' }, panel), /Attachment uploads are disabled/)
  await assert.rejects(access({ op: 'attachPDF', lang: 'en' }, panel), /Attachment uploads are disabled/)
  await assert.rejects(
    access({ op: 'importPaper', pdf: { hash: 'a'.repeat(64), size: 4 }, lang: 'en' }, panel),
    /Attachment uploads are disabled/,
  )
  assert.equal(await access({ op: 'importPaper', paper: { title: 'Only meta' }, lang: 'en' }, panel), undefined)
  for (const op of ['readingSend', 'readingPaperChat', 'readingSendImage', 'graphAnalyze', 'graphSendToChat'])
    await assert.rejects(access({ op }, panel), /模型和对话发送/)
  await assert.rejects(access({ op: 'importChat', source: 'chat' }, panel), /对话导入预览/)
  assert.equal(await access({ op: 'importChat', source: 'paste' }, panel), undefined)
  for (const op of ['bridgeStart', 'bridgeSyncSkill', 'bridgeRemoveRemoteSkill'])
    await assert.rejects(access({ op, lang: 'en' }, panel), /Remote SSH library access is disabled/)
  await save({ remoteBridge: true, remoteWrite: true })
  assert.equal(await access({ op: 'bridgeStart', lang: 'en' }, panel), undefined)
  await save({ remoteBridge: false, remoteWrite: false })
  assert.equal(await access({ op: 'bridgeStop', lang: 'en' }, panel), undefined)
  for (const op of ['list', 'detail', 'readingPreferences'])
    assert.equal(await access({ op }, panel), undefined)
  assert.deepEqual((await load()).permissions, JSON.parse(await readFile(file, 'utf8')))
})

test('legacy permission files load cleanly without remote bridge keys; corrupt files fail closed', async (t) => {
  const { access, requireAllowed, file } = await fixture(t)
  await writeFile(
    file,
    JSON.stringify({
      writeLibrary: true,
      uploadAttachments: false,
      sendModelsAndChat: true,
      importChat: true,
      remoteSharing: false,
      remoteProposals: false,
    }),
  )
  const loaded = await access({ op: 'permissions', lang: 'en' }, panel)
  assert.deepEqual(loaded.permissions, {
    writeLibrary: true,
    uploadAttachments: false,
    sendModelsAndChat: true,
    importChat: true,
    remoteBridge: false,
    remoteWrite: false,
  })
  await assert.rejects(requireAllowed(['uploadAttachments'], 'en'), /Attachment uploads are disabled/)
  await writeFile(file, '{')
  await assert.rejects(requireAllowed(['writeLibrary'], 'en'), /Could not read or save/)
})
