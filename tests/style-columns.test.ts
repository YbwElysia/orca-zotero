import { test, assert } from 'orca/testing'
import { styleColumns } from '../src/zotero/style-columns.mjs'
import { tagGroup, tagColor, branchColor, hashTagEntries } from '../ui/library/tag-colors.mjs'

test('reads the verified Style Extra keys without changing the input', () => {
  const data = Object.freeze({
    extra:
      'DOI: 10.1234/example\r\nrate: 04\r\nremark: Check: Figure 2\r\ntitleTranslation:  示例标题  \r\nremark: Later value',
  })
  assert.deepEqual(styleColumns(data), {
    rating: 4,
    brief: 'Check: Figure 2',
    titleTranslation: '示例标题',
  })
})

test('renders Style leaf text from distinct matching # tags, including automatic tags', () => {
  const tags = [
    { tag: '#one/topic' },
    { tag: '#two/topic', type: 1 },
    { tag: '#two/topic' },
    { tag: '#简记' },
    { tag: '#' },
    { tag: 'ordinary' },
    { tag: '/reading' },
    { tag: '⭐' },
    null,
    'bad',
  ]
  assert.deepEqual(styleColumns({ tags }), { tagCount: 3, hashTags: ['topic', 'topic', '简记'] })
  assert.deepEqual(styleColumns({ tags: [] }), { tagCount: 0, hashTags: [] })
  assert.deepEqual(styleColumns({ tags: [{ tag: 'plain' }] }), { tagCount: 0, hashTags: [] })
  assert.deepEqual(styleColumns({ tags: '#not-an-array' }), {})
})

test('does not substitute guessed aliases, unavailable columns, or invalid ratings', () => {
  assert.deepEqual(
    styleColumns({
      extra:
        'Rate: 4\nrate: 6\nrate: 4\nRating: 5\nremark:    \nremark: ignored\n' +
        'titleTranslation:no separator\nTitle Translation: guess\nTLDR: fallback\nStatus: reading\n' +
        'IF: 7.5\nJCR: Q1\nsciif: 8\nReading Time: 42\nAnnotation Count: 3\nJournal Tags: test',
      tags: [{ tag: '/reading' }, { tag: '⭐⭐' }],
      numChildren: 3,
    }),
    { tagCount: 0, hashTags: [] },
  )
  for (const value of ['0', '-1', '1.5', '3e0', 'five', '6']) {
    assert.deepEqual(styleColumns({ extra: `rate: ${value}` }), {})
  }
  assert.deepEqual(styleColumns(null), {})
  assert.deepEqual(styleColumns({}), {})
})

test('tag color grouping assigns identical colors within a category and distinct colors across categories', () => {
  assert.equal(tagGroup('#方向/驾驶员监控系统'), '方向')
  assert.equal(tagGroup('#方向/眼动追踪'), '方向')
  assert.equal(tagColor('#方向/驾驶员监控系统'), tagColor('#方向/眼动追踪'))
  assert.equal(tagColor('#方向/驾驶员监控系统'), branchColor('#方向'))
  assert.notEqual(tagColor('#方向/驾驶员监控系统'), tagColor('#模型/VideoLLM'))
  const entries = hashTagEntries({
    tags: ['#方向/驾驶员监控系统', '#方向/眼动追踪', '#模型/VideoLLM', 'plain'],
    hashTags: ['驾驶员监控系统', '眼动追踪', 'VideoLLM'],
  })
  assert.equal(entries.length, 3)
  assert.equal(entries[0].label, '驾驶员监控系统')
  assert.equal(entries[0].color, entries[1].color)
  assert.notEqual(entries[0].color, entries[2].color)
})
