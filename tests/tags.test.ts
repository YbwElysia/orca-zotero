import assert from 'node:assert/strict'
import { test } from 'node:test'
import { libraryTags } from '../src/zotero/tags.mjs'

test('tag API pages the scoped top-level tag endpoint and preserves exact tag strings', async () => {
  const calls = []
  const tags = Array.from({ length: 101 }, (_, i) => (i === 0 ? '#a/b' : `ordinary ${i}`))
  const result = await libraryTags({
    lib: 'groups/12',
    q: { collection: 'ABCD1234' },
    request: async (path) => {
      const [route, query] = path.split('?')
      assert.equal(route, 'groups/12/collections/ABCD1234/items/top/tags')
      const start = Number(new URLSearchParams(query).get('start'))
      calls.push(start)
      return Response.json(
        tags.slice(start, start + 100).map((tag) => ({ tag, meta: { numItems: 123 } })),
        {
          headers: { 'Total-Results': String(tags.length) },
        },
      )
    },
  })
  assert.deepEqual(calls, [0, 100])
  assert.deepEqual(result, { tags, truncated: false })
})

test('tag API rejects unvalidated path components without making requests', async () => {
  const request = async () => assert.fail('unexpected request')
  await assert.rejects(libraryTags({ request, lib: '//other.host', q: {} }), /library/)
  await assert.rejects(
    libraryTags({ request, lib: 'users/0', q: { collection: '../unexpected' } }),
    /collection/,
  )
})
