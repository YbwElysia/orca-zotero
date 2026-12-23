import { test, assert } from 'orca/testing'
import { layout, nativeLayout } from '../src/config/view-settings.mjs'
import { citation } from '../ui/reader/drag.mjs'
import { pdfReceiver } from '../src/zotero/stage.mjs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

test('import whitelisted Zotero views without exposing private fields, preserving local appearance', () => {
  const data = {
    'item-tree-main-default': {
      title: { width: 925, hidden: false },
      firstCreator: { hidden: false, width: 314 },
      dateAdded: { hidden: false, sortDirection: -1 },
      lastRead: { hidden: true },
      'zoterostyle-IF': { hidden: false },
      hasAttachment: { hidden: false },
      unknown: { hidden: false },
    },
    'item-tree-main-recentlyRead': {
      title: { hidden: false },
      lastRead: { hidden: false, sortDirection: 1 },
    },
  }
  const saved = nativeLayout(data)
  assert.deepEqual(saved.visible, ['title', 'creator', 'dateAdded', 'pdf'])
  assert.equal(saved.sort, 'dateAdded')
  assert.equal(saved.direction, 'desc')
  const recent = nativeLayout(data, 'recentlyRead')
  assert.equal(recent.sort, 'lastRead')
  assert.equal(recent.direction, 'asc')
  assert.equal(layout({ ...saved, lang: 'en', theme: 'dark' }).theme, 'dark')
  assert.equal(layout({ theme: 'purple', lang: 'ja' }).theme, 'auto')
  assert.equal(layout({ lang: 'ja' }).lang, 'zh-CN')
  const custom = layout({
    display: { density: 'compact', fontSize: 'large' },
    recursive: true,
    paper: 'sepia',
    spread: 'even',
    railWidth: 340,
    hideUnmatched: false,
  })
  assert.equal(custom.display.density, 'compact')
  assert.equal(custom.display.fontSize, 'large')
  assert.equal(custom.paper, 'sepia')
  assert.equal(custom.spread, 'even')
  assert.equal(custom.railWidth, 340)
  assert.equal(layout({ railWidth: 90 }).railWidth, 180)
  assert.equal(layout({ railWidth: 999 }).railWidth, 560)
  assert.equal(custom.recursive, true)
  assert.equal(custom.hideUnmatched, false)
  assert.equal(layout({}).onboardingDone, false)
  assert.equal(layout({ onboardingDone: true }).onboardingDone, true)
  assert.equal(layout({ onboardingDone: 'yes' }).onboardingDone, false)
  assert.equal(layout({}).cacheDocs, 6)
  assert.equal(layout({}).cacheMiB, 120)
  assert.equal(layout({ cacheDocs: 12, cacheMiB: 512 }).cacheDocs, 12)
  assert.equal(layout({ cacheDocs: 12, cacheMiB: 512 }).cacheMiB, 512)
  assert.equal(layout({ cacheDocs: 0 }).cacheDocs, 1)
  assert.equal(layout({ cacheDocs: 999 }).cacheDocs, 20)
  assert.equal(layout({ cacheMiB: 1 }).cacheMiB, 32)
  assert.equal(layout({ cacheMiB: 'big' }).cacheMiB, 120)
  assert.equal(layout({ paper: 'x', spread: 'grid' }).paper, 'original')
  assert.equal(layout({ spread: 'grid' }).spread, 'single')
})
test('dragged citations contain only the passage, citation and scoped Zotero link', () => {
  const d = {
    key: 'PAPER001',
    title: 'A paper',
    creator: 'J. Doe',
    year: '2026',
    abstract: 'Private content',
    file: 'secret.pdf',
  }
  assert.equal(citation('users/0', d), 'A paper · J. Doe · 2026\nzotero://select/library/items/PAPER001')
  const text = citation('groups/123', d, {
    key: 'ATTACH01',
    page: 1,
    label: 'iv',
    annotation: 'MARK0001',
    text: 'Line 1\nLine 2',
  })
  assert.equal(
    text,
    '> Line 1\n> Line 2\nA paper · J. Doe · 2026 · p. iv\nzotero://open-pdf/groups/123/items/ATTACH01?page=2&annotation=MARK0001',
  )
  assert.equal(citation('groups/abc', d), '')
})
test('PDF staging enforces owner, size, magic, order, single use and cleanup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-stage-test-'))
  try {
    const receive = pdfReceiver(dir),
      bytes = Buffer.from('%PDF-1.4 sample'),
      size = bytes.length
    const first = { size, offset: 0, data: bytes.subarray(0, 9).toString('base64') }
    await assert.rejects(receive({ ...first, size: 0 }, 'a'))
    await assert.rejects(receive({ ...first, size: -1 }, 'a'))
    await assert.rejects(receive({ ...first, data: 'bm90cGRm' }, 'a'))
    const { id } = await receive(first, 'a'),
      second = { id, offset: 9, data: bytes.subarray(9).toString('base64') }
    await assert.rejects(receive(second, 'b'))
    await assert.rejects(receive({ ...second, offset: 8 }, 'a'))
    const result = await receive(second, 'a')
    await assert.rejects(receive(second, 'a'))
    assert.equal(result.hash, createHash('sha256').update(bytes).digest('hex'))
    assert.deepEqual(await readFile(join(dir, result.hash + '.pdf')), bytes)
    const partial = await receive(first, 'b')
    await receive({ ...partial, offset: 9, cancel: true }, 'b')
    assert.deepEqual(await readdir(dir), [result.hash + '.pdf'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
