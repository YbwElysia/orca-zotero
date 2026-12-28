const $ = (s) => document.querySelector(s)
import { libraryMenus } from '../settings/menus.mjs'
import { tagPane } from './tag-pane.mjs'
const paths = {
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
  folder: 'M2 7V5q0-1 1-1h6l2 2h9q2 0 2 2v11q0 1-2 1H4q-2 0-2-2ZM2 9h20',
  library: 'M2 8l10-5 10 5v1H2zM5 12v6m5-6v6m4-6v6m5-6v6M2 21h20',
  newFolder: 'M11 19H3V4h6l2 2h10v5M3 9h18M22 17a5 5 0 1 1-10 0 5 5 0 1 1 10 0M17 15v4m-2-2h4',
  fold: 'M3 19V5h6l2 2h9M3 19h8M14 12l4-3 4 3m-8 4 4 3 4-3',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  filter: 'M3 4h18v2l-7 8v5l-4 2v-7L3 6z',
  newItem: 'M10 21H4V3h10l5 5v3M13 3v6h6M22 17a5 5 0 1 1-10 0 5 5 0 1 1 10 0M17 15v4m-2-2h4',
  inbox: 'M3 13l4-9h10l4 9v7H3zM3 13h6l1 3h4l1-3h6M9 9h6',
  more: 'M5 12a.8.8 0 1 1-1.6 0 .8.8 0 0 1 1.6 0m8 0a.8.8 0 1 1-1.6 0 .8.8 0 0 1 1.6 0m8 0a.8.8 0 1 1-1.6 0 .8.8 0 0 1 1.6 0',
  left: 'M2 4h20v16H2zM9 4v16M5 8h1m-1 4h1',
  right: 'M2 4h20v16H2zM15 4v16m3 4h1m-1 4h1',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M6 18 18 6',
  chat: 'M3 4h18v13H10l-6 4v-4H3zM7 9h10M7 13h6',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1',
  refresh: 'M21 4v6h-6M3 20v-6h6M4 9a9 9 0 0 1 16-2l1 3M3 14l1 3a9 9 0 0 0 16-2',
  clip: 'M9 13l7-7a2 2 0 0 1 3 3L9 19a4 4 0 0 1-6-6L14 2a6 6 0 0 1 8 8L11 21',
  info: 'M4 21V3h10l5 5v3M13 3v6h6M22 17a5 5 0 1 1-10 0 5 5 0 1 1 10 0M17 16v3m0-5v.1M4 21h7',
  text: 'M3 5h18v14H3zM6 9h12M6 13h8',
  note: 'M4 3h16v11l-6 7H4zM14 21v-7h6M8 8h8',
  pen: 'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4M13 20h8',
  tag: 'M3 4h9l10 10-8 8L3 11zM7 8h1',
  paper: 'M5 2h10l5 5v15H5zM14 2v6h6M8 12h9M8 16h7',
  pdf: 'M5 2h10l5 5v15H5zM14 2v6h6',
  external: 'M14 4h6v6m0-6-9 9m7 0v7H4V6h7',
  plus: 'M12 5v14M5 12h14',
  related: 'M9 15l6-6m-5-1 3-3a4.25 4.25 0 0 1 6 6l-3 3m-2 2-3 3a4.25 4.25 0 0 1-6-6l3-3',
  graph: 'M5.5 7a2.5 2.5 0 1 0 0-.01M18.5 7a2.5 2.5 0 1 0 0-.01M12 18a2.5 2.5 0 1 0 0-.01M8 7h8M6.8 9.2l3.9 6.6M17.2 9.2l-3.9 6.6',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
}
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'glyph g-' + name)
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  if (name === 'pdf') {
    const stripe = document.createElementNS(svg.namespaceURI, 'path')
    stripe.setAttribute('d', 'M2 9h12v5H2z')
    stripe.setAttribute('fill', '#ee5155')
    stripe.setAttribute('stroke', 'none')
    svg.append(stripe)
  }
  return svg
}
export function popup(menu, anchor, event) {
  const r = anchor.getBoundingClientRect()
  menu.showPopover()
  const x = event?.clientX || r.left,
    y = event?.clientY || r.bottom + 3
  menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 5)) + 'px'
  menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 5)) + 'px'
}
import { t as tr } from '../shared/locale.mjs'
import { referenceDrag } from '../reader/drag.mjs'
export function libraryView({
  resume,
  home,
  hideDetail,
  filter,
  controls,
  call,
  scope,
  appearance,
  citePDF,
  onCloseTab,
}) {
  for (const el of document.querySelectorAll('[data-icon]')) {
    el.prepend(icon(el.dataset.icon))
    if (el.matches('button') && el.title) el.setAttribute('aria-label', el.title)
  }
  const inspector = $('#inspector'),
    toggle = $('#toggleDetails')
  toggle.onclick = () => {
    inspector.hidden = !inspector.hidden
    toggle.setAttribute('aria-expanded', String(!inspector.hidden))
    if (inspector.hidden) hideDetail()
  }
  const rail = $('#detailRail'),
    body = $('#inspectorBody'),
    railButtons = [...rail.querySelectorAll('[data-section]')],
    actions = $('#inspectorActions'),
    more = $('#inspectorMore')
  for (const btn of railButtons)
    btn.onclick = () => {
      const dest = document.getElementById(btn.dataset.section)
      if (!dest || dest.hidden) return
      dest.open = true
      dest.querySelector('summary').focus({ preventScroll: true })
      body.scrollTop += dest.getBoundingClientRect().top - body.getBoundingClientRect().top
    }
  more.onclick = (e) => {
    e.preventDefault()
    if (actions.matches(':popover-open')) actions.hidePopover()
    else {
      popup(actions, more)
      actions.querySelector('button:not([hidden]):enabled')?.focus({ preventScroll: true })
    }
  }
  actions.addEventListener('toggle', () => {
    more.setAttribute('aria-expanded', String(actions.matches(':popover-open')))
  })
  actions.addEventListener(
    'click',
    (e) => {
      if (e.target.closest('button:enabled') && actions.matches(':popover-open')) {
        actions.hidePopover()
        more.focus({ preventScroll: true })
      }
    },
    true,
  )
  actions.onkeydown = (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    actions.hidePopover()
    more.focus({ preventScroll: true })
  }
  const menu = $('#filters')
  $('#filterButton').onclick = () => {
    $('#filterTag').value = $('#tag').value
    popup(menu, $('#filterButton'))
  }
  $('#applyFilter').onclick = () => {
    menu.hidePopover()
    filter($('#filterTag').value)
  }
  $('#filterTag').onkeydown = (e) => {
    if (e.key === 'Enter') $('#applyFilter').click()
  }
  const pane = tagPane({ call, filter })
  function tags(rows, scopedTags) {
    return pane.refresh({ ...scope(), rows, scopedTags, tag: $('#tag').value.trim() })
  }
  const tabs = new Map(),
    strip = $('#paperTabs'),
    library = $('#libraryTab')
  let current
  const allTabs = $('#allTabs')
  const menus = libraryMenus({ appearance, home, tabs, current: () => current, controls })
  function select(key) {
    current = tabs.get(key)
    library.setAttribute('aria-pressed', String(!current))
    for (const t of tabs.values()) t.button.setAttribute('aria-pressed', String(current === t))
    current?.tab.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    allTabs.hidden = tabs.size < 2
  }
  document.addEventListener('languagechange', () => {
    for (const { tab } of tabs.values()) {
      const close = tab.lastElementChild
      close.title = tr('关闭标签页', 'Close Tab')
      close.setAttribute('aria-label', close.title)
    }
  })
  library.onclick = home
  function open(file, item, page) {
    let t = tabs.get(file.key)
    if (!t) {
      const tab = document.createElement('div'),
        button = document.createElement('button'),
        close = document.createElement('button')
      t = { file: file.key, key: item.key, tab, button }
      tabs.set(file.key, t)
      button.onclick = () => {
        if (current !== t) resume(t)
      }
      close.append(icon('close'))
      close.title = tr('关闭标签页', 'Close Tab')
      close.setAttribute('aria-label', close.title)
      close.onclick = () => {
        if (current === t) home()
        tabs.delete(file.key)
        allTabs.hidden = tabs.size < 2
        tab.remove()
        onCloseTab?.(file.key)
      }
      tab.append(button, close)
      strip.append(tab)
    }
    const title =
      $('#files button:nth-of-type(2)') && file.title
        ? `${file.title} · ${item.title}`
        : item.title || file.title
    if (citePDF) {
      const { key, title, creator, authors, year, date } = item
      referenceDrag(t.button, () => citePDF({ key, title, creator, authors, year, date }, t))
    }
    t.button.title = title
    t.button.replaceChildren(icon('pdf'), document.createTextNode(title))
    t.page = page
    select(file.key)
  }
  return {
    ...menus,
    tags,
    invalidateTags: () => pane.invalidate(),
    resetTags: () => pane.reset(),
    open,
    close: () => select(null),
    page(n) {
      if (current) current.page = n
    },
    reset() {
      pane.reset()
      tabs.clear()
      strip.replaceChildren()
      select(null)
    },
    showDetail() {
      rail.inert = false
      if (matchMedia('(max-width:959px)').matches) {
        inspector.hidden = false
        toggle.setAttribute('aria-expanded', 'true')
      }
      for (const btn of railButtons) {
        const node = document.getElementById(btn.dataset.section)
        btn.disabled = !node || node.hidden
      }
    },
  }
}
