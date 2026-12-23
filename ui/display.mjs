import { t } from './locale.mjs'

const sizes = [
  ['small', '小', 'Small'],
  ['normal', '默认', 'Default'],
  ['large', '大', 'Large'],
]
const groups = [
  [
    'layout',
    '布局',
    'Layout',
    'standard',
    [
      ['standard', '标准三栏', 'Standard'],
      ['stacked', '堆叠', 'Stacked'],
    ],
  ],
  [
    'density',
    '密度',
    'Density',
    'normal',
    [
      ['compact', '紧凑', 'Compact'],
      ['normal', '默认', 'Default'],
      ['comfortable', '宽松', 'Comfortable'],
    ],
  ],
  ['fontSize', '字体大小', 'Font Size', 'normal', sizes],
  ['noteFontSize', '笔记字体大小', 'Note Font Size', 'normal', sizes],
  ['noteTitleFontSize', '笔记标题字号', 'Note Title Size', 'normal', sizes],
]

export function normalizeDisplay(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return Object.fromEntries(
    groups.map(([key, , , fallback, choices]) => {
      const value = Object.hasOwn(source, key) ? source[key] : undefined
      return [key, choices.some(([id]) => id === value) ? value : fallback]
    }),
  )
}

export function applyDisplay(display) {
  const root = document.documentElement
  for (const [key, value] of Object.entries(normalizeDisplay(display))) {
    root.dataset[`display${key[0].toUpperCase()}${key.slice(1)}`] = value
  }
}

export function displayMenus(display, setDisplay) {
  const current = normalizeDisplay(display)
  return groups.map(([key, zh, en, , choices]) => ({
    label: t(zh, en),
    children: choices.map(([id, zhChoice, enChoice]) => ({
      label: t(zhChoice, enChoice),
      checked: current[key] === id,
      action: () => setDisplay({ ...current, [key]: id }),
    })),
  }))
}
