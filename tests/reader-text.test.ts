import { test, assert } from 'orca/testing'
import { findPageMatch, localVoice, pageSearchText, searchTerm } from '../ui/reader/reader-text.mjs'

const pdfFixture = (pages, calls) => ({
  numPages: pages.length,
  async getPage(number) {
    calls.push(number)
    return {
      async getTextContent() {
        if (pages[number - 1] instanceof Error) throw pages[number - 1]
        return { items: pages[number - 1] }
      },
    }
  },
})

test('normalizes split PDF words, line breaks, compatibility glyphs and whitespace', () => {
  assert.equal(
    pageSearchText([
      { type: 'beginMarkedContent' },
      { str: 'Of' },
      { str: 'ﬁce', hasEOL: true },
      { str: '\t ＰＤＦ\u00ad use' },
    ]),
    searchTerm(' office  PDF use '),
  )
  assert.equal(searchTerm('  \n\t'), '')
  assert.equal(searchTerm('Café'), searchTerm('CAFE\u0301'))
})

test('finds real matches lazily in page order, wraps, and stores only counts', async () => {
  const calls = []
  const pdf = pdfFixture([[{ str: 'PDF and pdf' }], [{ str: 'no match' }], [{ str: 'pDf' }]], calls)
  const cache = new Map()
  const alive = () => true
  const first = await findPageMatch(pdf, 'pdf', 2, null, 1, cache, alive)
  assert.deepEqual(first, { number: 3, index: 0, count: 1 })
  assert.deepEqual(calls, [2, 3])
  const second = await findPageMatch(pdf, 'pdf', 3, first, 1, cache, alive)
  assert.deepEqual(second, { number: 1, index: 0, count: 2 })
  const third = await findPageMatch(pdf, 'pdf', 1, second, 1, cache, alive)
  assert.deepEqual(third, { number: 1, index: 1, count: 2 })
  assert.deepEqual(await findPageMatch(pdf, 'pdf', 1, second, -1, cache, alive), first)
  assert.deepEqual(await findPageMatch(pdf, 'pdf', 1, third, -1, cache, alive), second)
  assert.deepEqual(calls, [2, 3, 1])
  assert.deepEqual(
    [...cache],
    [
      [2, 0],
      [3, 1],
      [1, 2],
    ],
  )
})

test('handles unreadable pages and discards late work after a query or document is closed', async () => {
  const calls = [],
    counts = new Map()
  const pdf = pdfFixture([new Error('text unavailable'), [{ str: 'needle' }]], calls)
  assert.deepEqual(await findPageMatch(pdf, 'needle', 1, null, -1, counts, () => true), {
    number: 2,
    index: 0,
    count: 1,
  })
  assert.equal(counts.get(1), null)
  const canceled = new Map()
  const canceledCall = findPageMatch(pdf, 'needle', 1, null, 1, canceled, () => calls.length < 3)
  assert.equal(await canceledCall, null)
  assert.deepEqual([...canceled], [])
  assert.deepEqual(calls, [1, 2, 1])
})

test('never chooses a remote or unspecified speech voice', () => {
  const remote = { lang: 'zh-CN', localService: false }
  const unknown = { lang: 'zh-CN' }
  const english = { lang: 'en-US', localService: true }
  const chinese = { lang: 'zh-TW', localService: true }
  assert.equal(localVoice([remote, unknown], 'zh-CN'), undefined)
  assert.equal(localVoice([remote, english, chinese], 'zh-CN'), chinese)
  assert.equal(localVoice([remote, english], 'zh-CN'), english)
})

test('optional page text cache prevents redundant getTextContent calls across queries', async () => {
  const calls = []
  const pdf = pdfFixture([[{ str: 'Neural networks' }], [{ str: 'Transformer' }]], calls)
  const texts = new Map()
  const first = await findPageMatch(pdf, 'neural', 1, null, 1, new Map(), () => true, texts)
  assert.deepEqual(first, { number: 1, index: 0, count: 1 })
  const second = await findPageMatch(pdf, 'network', 1, null, 1, new Map(), () => true, texts)
  assert.deepEqual(second, { number: 1, index: 0, count: 1 })
  assert.deepEqual(calls, [1])
})
