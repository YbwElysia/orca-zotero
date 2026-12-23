import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyDisplay, displayMenus, normalizeDisplay } from '../ui/shared/display.mjs'

const defaults = {
  layout: 'standard',
  density: 'normal',
  fontSize: 'normal',
  noteFontSize: 'normal',
  noteTitleFontSize: 'normal',
}

test('display settings accept only known own values and preserve default appearance', () => {
  assert.deepEqual(normalizeDisplay(null), defaults)
  assert.deepEqual(
    normalizeDisplay({ ...defaults, layout: 'unknown', density: ['compact'], extra: true }),
    defaults,
  )
  assert.deepEqual(normalizeDisplay(Object.create({ layout: 'stacked' })), defaults)
  assert.deepEqual(normalizeDisplay({ layout: 'stacked', noteFontSize: 'large' }), {
    ...defaults,
    layout: 'stacked',
    noteFontSize: 'large',
  })
})

test('menus localize, check exactly one option each, and send complete configs', () => {
  const root = { lang: 'en', dataset: {} }
  const restore = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root } })
  try {
    let result
    const start = Object.freeze({ ...defaults, density: 'compact' })
    const menus = displayMenus(start, (display) => {
      result = display
    })
    assert.deepEqual(
      menus.map(({ label }) => label),
      ['Layout', 'Density', 'Font Size', 'Note Font Size', 'Note Title Size'],
    )
    assert(menus.every(({ children }) => children.filter(({ checked }) => checked).length === 1))
    assert.equal(menus[1].children.find(({ checked }) => checked).label, 'Compact')
    menus[0].children.find(({ label }) => label === 'Stacked').action()
    assert.deepEqual(result, { ...start, layout: 'stacked' })
    applyDisplay(result)
    assert.deepEqual(root.dataset, {
      displayLayout: 'stacked',
      displayDensity: 'compact',
      displayFontSize: 'normal',
      displayNoteFontSize: 'normal',
      displayNoteTitleFontSize: 'normal',
    })
    root.lang = 'zh-CN'
    assert.equal(displayMenus(defaults, () => {})[4].label, '笔记标题字号')
    applyDisplay({ density: 'comfortable' })
    assert.equal(root.dataset.displayLayout, 'standard')
    assert.equal(root.dataset.displayDensity, 'comfortable')
  } finally {
    if (restore) Object.defineProperty(globalThis, 'document', restore)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})
