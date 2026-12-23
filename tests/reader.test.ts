import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageStack } from '../ui/reader/pages.js'
import { pageNumber, cleanSelectionRects, selectionBandRects } from '../ui/reader/reader-tools.mjs'
import { filterOutline, resolveDestination, safeExternalURL } from '../ui/reader/reader-nav.mjs'
import {
  parseCitationNumbers,
  groupPageLines,
  extractEntryFromLines,
  createCitationResolver,
} from '../ui/reader/reader-citations.mjs'

test('printed page labels take precedence over bounded physical numbers', () => {
  assert.equal(pageNumber('1556', ['1556', '1557'], 2), 1)
  assert.equal(pageNumber('ii', ['i', 'ii', '1'], 3), 2)
  assert.equal(pageNumber('1', ['i', 'ii', '1'], 3), 3)
  assert.equal(pageNumber('#1', ['i', 'ii', '1'], 3), 1)
  assert.equal(pageNumber(' 2 ', null, 3), 2)
  for (const value of ['0', '-1', '4', '3.5', '15x', '']) assert.equal(pageNumber(value, [], 3), null)
})

test('cleanSelectionRects and selectionBandRects bridge sentence gaps and keep subtle line separation', () => {
  const merged = cleanSelectionRects([
    [10, 100, 80, 120],
    [92, 101, 200, 121], // LaTeX inter-sentence gap (12px < 0.95 * 20px)
    [10, 117, 150, 137],
  ])
  assert.equal(merged.length, 2)
  assert.deepEqual(merged[0], [10, 100, 200, 119])
  assert.deepEqual(merged[1], [10, 119, 150, 137])

  const bands = selectionBandRects([
    [10, 100, 80, 116],
    [89, 100, 200, 116], // LaTeX inter-sentence gap bridged on same line
    [10, 115, 200, 131], // touching/overlapping next line gets subtle hairline separation
    [250, 100, 420, 116], // far right second column (gap 50px) stays separate
  ])
  assert.equal(bands.length, 3)
  assert.equal(bands[0][0], 10)
  assert.equal(bands[0][2], 200)
  assert.equal(bands[1][0], 250) // second column not merged
  assert.ok(bands[2][1] - bands[0][3] >= 1.5, 'consecutive lines should have subtle hairline gap')
  assert.ok(bands[2][1] - bands[0][3] <= 2.2, 'hairline gap should stay subtle')

  // Highlights and selections share one geometry: a loose 3px gap is normalized to the same hairline.
  const loose = selectionBandRects([
    [10, 100, 200, 116],
    [10, 119, 200, 135],
  ])
  assert.equal(loose.length, 2)
  assert.ok(Math.abs(loose[1][1] - loose[0][3] - 2) < 0.01, 'loose line gap should normalize to 2px')
})

test('resolveDestination handles named and explicit destinations, URL validation rejects unsafe schemes', async () => {
  const ref = { num: 7, gen: 0 }
  const pdf = {
    numPages: 10,
    async getDestination(name) {
      if (name === 'sec2') return [ref, { name: 'XYZ' }, 0, 512, null]
      return null
    },
    async getPageIndex(r) {
      if (r === ref) return 4
      throw Error('unknown')
    },
  }
  assert.deepEqual(await resolveDestination(pdf, 'sec2'), { pageNumber: 5, topPdfY: 512, leftPdfX: 0 })
  assert.deepEqual(await resolveDestination(pdf, [2, { name: 'FitH' }, 300]), {
    pageNumber: 3,
    topPdfY: 300,
  })
  assert.equal(await resolveDestination(pdf, 'missing'), null)
  assert.equal(await resolveDestination(pdf, [99, { name: 'Fit' }]), null)
  assert.equal(safeExternalURL('https://example.org/paper?id=1'), 'https://example.org/paper?id=1')
  assert.equal(safeExternalURL('javascript:alert(1)'), '')
  assert.equal(safeExternalURL('file:///C:/secret.pdf'), '')
  assert.equal(safeExternalURL('https://user:pass@example.org/'), '')
  const outline = [
    { title: '1 Introduction', items: [{ title: '1.1 Background', items: [] }] },
    { title: '2 Experiments', items: [] },
  ]
  assert.deepEqual(filterOutline(outline, 'background'), [
    { title: '1 Introduction', items: [{ title: '1.1 Background', items: [] }] },
  ])
})

test('fit-to-page, rotation, spread sizing, back and forward history work cleanly', () => {
  const pages = []
  const globals = {
    document: {
      documentElement: { lang: 'en' },
      createDocumentFragment: () => ({ append: (page) => pages.push(page) }),
      createElement: () => {
        const i = pages.length
        return {
          dataset: {},
          style: {},
          setAttribute() {},
          get offsetHeight() {
            return parseFloat(this.style.height)
          },
          get offsetWidth() {
            return parseFloat(this.style.width)
          },
          get offsetTop() {
            return 12 + pages.slice(0, i).reduce((top, p) => top + p.offsetHeight + 12, 0)
          },
        }
      },
    },
    ResizeObserver: class {
      observe() {}
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  }
  const original = Object.keys(globals).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ])
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  const surface = {
    scrollTop: 0,
    scrollLeft: 0,
    clientWidth: 840,
    clientHeight: 400,
    replaceChildren: () => {
      pages.length = 0
    },
    addEventListener() {},
    append() {},
  }
  let current, backAvailable, forwardAvailable, rotated
  try {
    const stack = pageStack(surface, {
      onPage: (n) => {
        current = n
      },
      onHistory: (b, f) => {
        backAvailable = b
        forwardAvailable = f
      },
      onRotate: (r) => {
        rotated = r
      },
    })
    stack.mount({ numPages: 3 }, { getViewport: () => ({ width: 600, height: 800 }) }, 1)
    assert.equal(current, 1)
    assert.equal(backAvailable, false)
    assert.equal(forwardAvailable, false)
    assert(pages[0].offsetHeight > surface.clientHeight)
    stack.fitPage()
    assert.equal(Math.round(pages[0].offsetHeight), 376)
    surface.scrollTop = 20
    stack.go(2)
    assert.equal(backAvailable, true)
    assert.equal(forwardAvailable, false)
    assert.equal(current, 2)
    stack.back()
    assert.equal(surface.scrollTop, 20)
    assert.equal(current, 1)
    assert.equal(backAvailable, false)
    assert.equal(forwardAvailable, true)
    stack.forward()
    assert.equal(current, 2)
    assert.equal(backAvailable, true)
    assert.equal(forwardAvailable, false)
    stack.resize(0)
    assert(pages[0].offsetHeight > surface.clientHeight)
    const portraitHeight = pages[0].offsetHeight
    stack.rotate(90)
    assert.equal(rotated, 90)
    assert(pages[0].offsetWidth > pages[0].offsetHeight)
    assert(pages[0].offsetHeight < portraitHeight)
    stack.rotate(-90)
    assert.equal(rotated, 0)
    const singleWidth = pages[0].offsetWidth
    stack.setSpread('odd')
    assert.equal(stack.getSpread(), 'odd')
    assert(pages[0].offsetWidth < singleWidth * 0.6)
    stack.setSpread('single')
    assert.equal(Math.round(pages[0].offsetWidth), Math.round(singleWidth))
    stack.clear()
  } finally {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('citation parser and reference resolver extract multi-line bibliography entries across columns', async () => {
  assert.deepEqual(parseCitationNumbers('See [12, 49, 5, 56] and [1-3]'), [12, 49, 5, 56, 1, 2, 3])
  assert.deepEqual(parseCitationNumbers('plain prose without brackets'), [])

  const fakePage = {
    getViewport: () => ({ width: 600, height: 800 }),
    getTextContent: async () => ({
      items: [
        { str: 'References', transform: [1, 0, 0, 12, 40, 720], width: 65, height: 12 },
        { str: '[5] J. Carreira and A. Zisserman. Quo vadis, action', transform: [1, 0, 0, 10, 40, 700], width: 220, height: 10 },
        { str: 'recognition? In Proc. CVPR, 2017.', transform: [1, 0, 0, 10, 50, 688], width: 160, height: 10 },
        { str: '[12] C. Feichtenhofer et al. Spatiotemporal residual', transform: [1, 0, 0, 10, 40, 672], width: 220, height: 10 },
        { str: 'networks. In NIPS, 2016.', transform: [1, 0, 0, 10, 50, 660], width: 120, height: 10 },
      ],
    }),
  }
  const lines = groupPageLines((await fakePage.getTextContent()).items, 600)
  assert.ok(extractEntryFromLines(lines, 1).includes('Quo vadis, action recognition?'))
  const resolver = createCitationResolver({ numPages: 1, getPage: async () => fakePage })
  const refs = await resolver.lookupRefs([12, 5])
  assert.deepEqual(
    refs.map((r) => r.num),
    [5, 12],
  )
  assert.ok(refs[0].text.includes('CVPR, 2017'))
  assert.ok(refs[1].text.includes('NIPS, 2016'))
  const targetPreview = await resolver.previewTarget({ pageNumber: 1, topPdfY: 678, leftPdfX: 40 })
  assert.equal(targetPreview.num, 12)
  assert.ok(targetPreview.text.includes('Feichtenhofer'))
})
