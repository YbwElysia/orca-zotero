import { test, assert } from 'orca/testing'
import { columns, columnText, normalizeColumnPreferences } from '../ui/library/columns.mjs'

test('column preferences default to title, creator, last read and PDF', () => {
  const defaults = { visible: ['title', 'creator', 'lastRead', 'pdf'], widths: {} }
  assert.deepEqual(normalizeColumnPreferences(), defaults)
  assert.deepEqual(normalizeColumnPreferences({ visible: 'creator' }), defaults)
  assert.equal(new Set(columns.map(([id]) => id)).size, 24)
})

test('saved column preferences lock title, deduplicate and normalize known widths', () => {
  const normalized = normalizeColumnPreferences({
    visible: ['pdf', 'year', 'publisher', 'year', 'bad', 'date'],
    widths: { title: 10, creator: 123.6, pdf: 9999, date: '100px', year: NaN, bad: 123 },
  })
  assert.deepEqual(normalized, {
    visible: ['title', 'date', 'year', 'publisher', 'pdf'],
    widths: { title: 104, creator: 124, pdf: 1600 },
  })
  assert.deepEqual(normalizeColumnPreferences(JSON.parse(JSON.stringify(normalized))), normalized)
  assert.deepEqual(normalizeColumnPreferences({ visible: [] }).visible, ['title'])
})

test('optional data is displayed only when present; zero remains distinguishable', () => {
  assert.equal(columnText('creator', { authors: 'Existing author' }), 'Existing author')
  assert.equal(columnText('creator', { creator: 'Short', authors: 'Full name' }), 'Short')
  assert.equal(columnText('tags', { tags: ['A', '<img>', ''] }), 'A、<img>')
  assert.equal(columnText('tagCount', { tagCount: 4, tags: ['A'] }), '')
  assert.equal(columnText('tagCount', { hashTags: ['叶一', '叶二'] }), '叶一、叶二')
  assert.equal(columnText('annotationCount', { annotationCount: 0 }), '0')
  assert.equal(columnText('impactFactor', {}), '')
  assert.equal(columnText('rating', { rating: { missing: true } }), '')
  assert.equal(columnText('readingTime', { readingTime: null }), '')
})

test('dates retain real bibliographic text and format ISO timestamps in local time', () => {
  const timestamp = '2024-01-01T00:02:03Z'
  const d = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  const local = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  assert.equal(columnText('lastRead', { lastRead: timestamp }), local)
  assert.equal(columnText('dateAdded', { dateAdded: '2024-07-09T06:02:03' }), '2024/7/9 06:02:03')
  assert.equal(columnText('dateModified', { dateModified: 'n/a' }), '')
  assert.equal(columnText('date', { date: '2024-01-01' }), '2024/1/1')
  assert.equal(columnText('date', { date: 'Summer 1895' }), 'Summer 1895')
})
