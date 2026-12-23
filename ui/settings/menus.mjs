import { t } from '../shared/locale.mjs'
import { displayMenus } from '../shared/display.mjs'
const $ = (s) => document.querySelector(s)
const item = (label, action, disabled = false) => ({ label, action, disabled })
const click = (id) => () => $(id).click()

// Popovers are native top-layer elements; a nested one can escape the parent scroll box.
function commands(anchor, entries) {
  const root = $('#commands')
  document
    .querySelectorAll('[aria-controls="commands"]')
    .forEach((button) => button.setAttribute('aria-expanded', 'false'))
  anchor.setAttribute('aria-controls', 'commands')
  if (root.matches(':popover-open')) root.hidePopover()
  root.replaceChildren()
  let sub, owner, timer
  function collapse() {
    clearTimeout(timer)
    sub?.remove()
    sub = null
    owner?.setAttribute('aria-expanded', 'false')
    owner = null
  }
  const focusFirst = (menu) =>
    menu.querySelector(':scope > button:enabled')?.focus({ preventScroll: true })
  function draw(menu, items) {
    menu.setAttribute('role', 'menu')
    for (const entry of items) {
      if (!entry) {
        menu.append(document.createElement('hr'))
        continue
      }
      const { label, action, disabled, children, checked, shortcut } = entry
      const button = document.createElement('button')
      button.type = 'button'
      button.disabled = !!disabled
      button.textContent = label
      button.title = label
      button.setAttribute('role', typeof checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem')
      if (typeof checked === 'boolean') button.setAttribute('aria-checked', String(checked))
      if (shortcut) {
        const key = document.createElement('kbd')
        key.textContent = shortcut
        button.append(key)
      }
      if (children) {
        button.setAttribute('aria-haspopup', 'menu')
        button.setAttribute('aria-expanded', 'false')
      }
      function expand(keyboard) {
        if (menu !== root || !button.isConnected || button.disabled || !root.matches(':popover-open'))
          return
        if (owner !== button) {
          collapse()
          if (!children) return
          owner = button
          button.setAttribute('aria-expanded', 'true')
          sub = document.createElement('div')
          sub.className = 'flyout subCommands'
          sub.popover = 'auto'
          root.append(sub)
          draw(sub, children)
          sub.showPopover()
          const r = button.getBoundingClientRect(),
            w = sub.offsetWidth,
            h = sub.offsetHeight
          sub.style.left =
            Math.max(
              5,
              Math.min(
                innerWidth - w - 5,
                r.right + w <= innerWidth || r.left < w ? r.right - 2 : r.left - w + 2,
              ),
            ) + 'px'
          sub.style.top = Math.max(5, Math.min(innerHeight - h - 5, r.top - 5)) + 'px'
          sub.addEventListener('toggle', () => {
            if (owner === button && !sub?.matches(':popover-open')) collapse()
          })
        }
        if (keyboard && sub) focusFirst(sub)
      }
      if (menu === root) {
        button.onpointerenter = () => {
          clearTimeout(timer)
          timer = setTimeout(() => expand(false), 160)
        }
        button.onpointerleave = () => clearTimeout(timer)
      }
      button.onclick = () => {
        if (children) return expand(true)
        collapse()
        root.hidePopover()
        action?.()
      }
      menu.append(button)
    }
    menu.onkeydown = (e) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'Escape', 'Home', 'End'].includes(e.key))
        return
      e.stopPropagation()
      e.preventDefault()
      const active = document.activeElement
      if (e.key === 'ArrowRight') {
        if (active?.hasAttribute('aria-haspopup')) active.click()
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'Escape') {
        if (sub) {
          owner.focus()
          collapse()
        } else {
          root.hidePopover()
          anchor.focus()
        }
        return
      }
      if (menu === root) collapse()
      const options = [...menu.querySelectorAll(':scope > button:enabled')]
      const n =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? options.length - 1
            : options.indexOf(active) + (e.key === 'ArrowDown' ? 1 : -1)
      options[(n + options.length) % options.length]?.focus()
    }
  }
  draw(root, entries)
  root.ontoggle = () => {
    const open = root.matches(':popover-open')
    anchor.setAttribute('aria-expanded', String(open))
    if (!open) collapse()
  }
  root.showPopover()
  const r = anchor.getBoundingClientRect()
  root.style.left = Math.max(5, Math.min(r.left, innerWidth - root.offsetWidth - 5)) + 'px'
  root.style.top = Math.max(5, Math.min(r.bottom + 3, innerHeight - root.offsetHeight - 5)) + 'px'
  focusFirst(root)
}
export function libraryMenus({ appearance, home, tabs, current, controls }) {
  const theme = $('#themeButton'),
    allTabs = $('#allTabs')
  function syncTheme() {
    const mode = document.documentElement.dataset.theme
    theme.title =
      t('主题', 'Theme') +
      ' · ' +
      { auto: t('跟随 Orca', 'Match Orca'), light: t('亮色', 'Light'), dark: t('暗色', 'Dark') }[mode]
    theme.setAttribute('aria-label', theme.title)
  }
  syncTheme()
  theme.onclick = () =>
    commands(
      theme,
      [
        ['auto', t('跟随 Orca', 'Match Orca')],
        ['light', t('亮色', 'Light')],
        ['dark', t('暗色', 'Dark')],
      ].map(([key, label]) => ({
        label,
        checked: key === document.documentElement.dataset.theme,
        action: () => appearance(null, key),
      })),
    )
  const tabMenu = (anchor) =>
    commands(anchor, [
      item(t('文献库', 'Library'), home),
      ...[...tabs.values()].map((tab) => ({
        ...item(tab.button.title, () => tab.button.click()),
        checked: tab === current(),
      })),
    ])
  allTabs.onclick = () => tabMenu(allTabs)
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || $('dialog[open]')) return
    if (e.code === 'Semicolon' || e.key === ';') {
      e.preventDefault()
      tabMenu(allTabs.hidden ? $('#libraryTab') : allTabs)
    } else if (e.key.toLowerCase() === 'f' && $('#reader').hidden) {
      e.preventDefault()
      $('#query').focus()
      $('#query').select()
    }
  })
  const display = () => {
    const c = controls()
    return displayMenus(c.display, c.setDisplay)
  }
  for (const btn of document.querySelectorAll('[data-menu]')) {
    btn.setAttribute('aria-haspopup', 'menu')
    btn.onclick = () => {
      const reading = !$('#reader').hidden,
        c = controls()
      const views = display()
      if (reading)
        views.push(
          { label: t('PDF 页面颜色', 'PDF Page Color'), children: paperModes() },
          { label: t('页面排版', 'Page Layout'), children: spreadModes() },
          { label: t('旋转页面', 'Rotate Pages'), children: rotateActions() },
        )
      views[0].children.push(
        null,
        {
          ...item(t('分类栏', 'Collections'), click('#toggleFolders'), reading),
          checked: !$('#folders').hidden,
        },
        {
          ...item(
            t('条目详情', 'Item Pane'),
            click('#toggleDetails'),
            reading || $('#toggleDetails').offsetWidth === 0,
          ),
          checked: !$('#inspector').hidden,
        },
      )
      const entries = {
        file: [
          item(t('新建分类…', 'New Collection…'), click('#create')),
          item(t('导入…', 'Import…'), click('#article')),
          null,
          item(
            t('打开 PDF', 'Open PDF'),
            () => $('#files button')?.click(),
            !$('#files button') || $('#detail').hidden,
          ),
          item(
            t('关闭当前 PDF 标签页', 'Close PDF Tab'),
            () => current()?.tab.lastElementChild.click(),
            !current(),
          ),
        ],
        view: [
          ...views,
          null,
          item(t('列…', 'Columns…'), () => c.columns(btn), reading),
          { label: t('排序方式', 'Sort By'), disabled: reading, children: c.sort },
          null,
          {
            label: t('显示子分类中的条目', 'Show Items from Subcollections'),
            checked: c.recursive,
            action: c.toggleRecursive,
          },
          {
            label: t('隐藏不匹配的注释', 'Hide Nonmatching Annotations'),
            checked: c.hideUnmatched,
            action: c.toggleUnmatched,
          },
          null,
          {
            label: t('显示标签页列表', 'Show Tab List'),
            shortcut: 'Ctrl+;',
            action: () => tabMenu(btn),
          },
          null,
          item(t('语言 · English', 'Language · 中文'), () => appearance(t('en', 'zh-CN'))),
        ],
        settings: [
          item(t('设置…', 'Settings…'), c.settings),
          null,
          item(t('对话', 'Chat'), click('#settingsButton')),
          item(t('远程 SSH…', 'Remote SSH…'), c.remote),
          item(t('Zotero 后台托管…', 'Zotero Headless…'), c.headless),
          item(t('标注颜色…', 'Annotation Colors…'), c.palette),
          item(t('权限设置', 'Permissions'), c.permissions),
        ],
        help: [item(t('新手指引', 'Getting Started'), c.onboarding)],
      }
      commands(btn, entries[btn.dataset.menu])
    }
  }
  function paperModes() {
    const c = controls()
    return [
      ['original', t('原色', 'Original')],
      ['sepia', t('护眼纸色', 'Sepia')],
      ['night', t('夜间反色', 'Night (inverted)')],
    ].map(([key, label]) => ({ label, checked: c.paper === key, action: () => c.setPaper(key) }))
  }
  function spreadModes() {
    const c = controls()
    return [
      ['single', t('单页连续', 'Single Page')],
      ['odd', t('双页并排', 'Two-Page Spread')],
      ['even', t('双页（首页封面）', 'Two-Page (Cover)')],
    ].map(([key, label]) => ({ label, checked: c.spread === key, action: () => c.setSpread(key) }))
  }
  function rotateActions() {
    const c = controls()
    return [
      item(t('顺时针旋转 90°', 'Rotate Clockwise 90°'), () => c.rotate(90)),
      item(t('逆时针旋转 90°', 'Rotate Counterclockwise 90°'), () => c.rotate(-90)),
    ]
  }
  return {
    syncTheme,
    openAppearance: (anchor) =>
      commands(anchor, [
        ...paperModes(),
        null,
        ...spreadModes(),
        null,
        ...rotateActions(),
        null,
        ...display().slice(2),
      ]),
  }
}
