import { reader, swatches } from './reader/pdf.js'
import { normalizeDisplay, applyDisplay } from './shared/display.mjs'
import { openImport } from './library/import-dialog.mjs'
import { createSettings } from './settings/settings.mjs'
import { createOnboarding } from './settings/onboarding.mjs'
import { createHeadlessUI } from './settings/headless.mjs'
import { createGraphView } from './graph/graph-view.mjs'
import { panelClient } from './shared/requests.mjs'
import { createColumns, columns, unavailable, columnLabel } from './library/columns.mjs'
import { t as tr } from './shared/locale.mjs'
import { translateStatic } from './shared/static-i18n.mjs'
import { englishError } from './shared/error-en.mjs'
import { citation, referenceDrag, dragHint } from './reader/drag.mjs'
translateStatic(false)
document.documentElement.dataset.theme = 'auto'
import { renderInspector, noteText as plain } from './library/inspector.mjs'
import { libraryView, icon } from './library/library-view.js'
import { readingChat } from './settings/chat.js'
import { readingResults } from './shared/results.js'
import { collectionTree } from './library/collections.mjs'
const $ = (s) => document.querySelector(s)
const routineNotice = (text) =>
  !text ||
  /^(已(添加|写入|提交|连接|为本文|保存|恢复|无界面|停止|切换|清除|复制)|正在|连接本地|Zotero 已在后台|插件权限已保存|Saved |Added |Annotation added|Sent |Opened paper|Using paper|Restored |Started |Stopped |Switched |Cleared |Connecting|Starting|Stopping|Switching|Enabling|Plugin permissions saved|Done\.)/.test(
    text,
  )
const report = (text) => {
  if (routineNotice(text)) {
    $('#message').textContent = ''
    $('#message').hidden = true
    return
  }
  $('#message').textContent = text
  $('#message').hidden = false
  if (/后台无界面模式无法弹出|Headless mode cannot display/.test(text))
    headless?.showBanner('needDesktopAuth')
}
const put = (parent, tag, text = '') => {
  const el = document.createElement(tag)
  el.textContent = text
  parent.append(el)
  return el
}
function button(parent, label, act) {
  const b = put(parent, 'button', label)
  b.onclick = act
  return b
}
const run =
  (fn) =>
  (...args) =>
    Promise.resolve()
      .then(() => fn(...args))
      .catch((e) => report(e.message))
let tree = collectionTree([]),
  selected = '',
  treeLibrary = '',
  treeSignature = '',
  ready = false
const collapsed = new Set()
let beforeRecent,
  recentOn = false,
  cacheDocs = 6,
  cacheMiB = 120,
  direction = 'desc',
  display = normalizeDisplay(),
  spread = 'single',
  railWidth = null,
  recursive = false,
  hideUnmatched = true,
  onboardingDone = false,
  experimentalGraph = false
const tour = createOnboarding()
let lib = 'users/0',
  server = '',
  start = 0,
  rows = [],
  total = 0,
  libraryTotal = null,
  record,
  marks = [],
  removedMarks = [],
  markLoad = 0,
  epoch = 0,
  searchId = 0,
  detailId = 0
const send = panelClient((payload, signal) =>
  orca.plugin.request('zotero', payload, { timeoutMs: 115000, signal }),
)
function call(op, args = {}, options) {
  return send({ op, lib, lang: document.documentElement.lang, ...args }, options).catch((e) => {
    if (tr(false, true) && e.name !== 'AbortError') throw Error(englishError(e.message), { cause: e })
    throw e
  })
}
let headless
const chat = readingChat(call)
headless = createHeadlessUI({
  call,
  report,
  onReconnected: () => connect(),
})
const results = readingResults(call, report)
function usePassage(action, quote, render, automatic) {
  if (!record || (action !== 'explainImage' && !quote.text?.trim()))
    return report(tr('请选择包含文字的段落。', 'Select a passage with text.'))
  const d = record.item
  const clip = {
    lib,
    item: d.key,
    server,
    type: d.type,
    file: quote.key,
    title: d.title.slice(0, 500),
    page: quote.page + 1,
    label: quote.label || String(quote.page + 1),
    text: (quote.text || '').trim(),
  }
  if (action === 'translate' || action === 'explain' || action === 'explainImage')
    return results(
      action,
      {
        ...clip,
        ...(quote.image ? { image: quote.image, previewUrl: quote.previewUrl } : {}),
        getContext: async () => ({
          lib,
          item: d.key,
          file: quote.key,
          page: quote.page + 1,
          title: d.title.slice(0, 500),
          authors: (d.authors || '').slice(0, 400),
          date: (d.date || '').slice(0, 64),
          publication: (d.publication || '').slice(0, 200),
          abstract: (d.abstract || '').slice(0, 2500),
          pagesText: await pdf.extractSurroundingText(quote.page + 1),
        }),
      },
      render,
      automatic,
    )
}
const openMarks = new Set()
const aiBusy = new Set()
// Translate/explain from a card replaces that annotation's comment: stream into the card, then save once.
async function overwriteWithAI(a, number, action) {
  if (a.external) return report(tr('外部标注为只读。', 'External annotations are read-only.'))
  if (!server) return report(needWriteSupport())
  if (aiBusy.has(a.key)) return
  const card = () => document.querySelector(`.mark-card[data-key="${CSS.escape(a.key)}"]`)
  aiBusy.add(a.key)
  openMarks.add(a.key)
  card()?.classList.add('open', 'ai-busy')
  let last
  try {
    await usePassage(
      action,
      { key: a.file.key, page: number - 1, label: a.label, text: a.text || a.comment },
      (item) => {
        last = item
        const view = card()?.querySelector('.card-comment-view')
        if (view && !item.failed) {
          view.textContent = item.answer || item.status
          view.classList.remove('is-empty')
        }
        return true
      },
    )
    if (last?.failed) report(last.status)
    else if (last?.done && last.answer) {
      const current = marks.find((m) => m.key === a.key) || a
      await call('comment', {
        key: a.key,
        file: a.file.key,
        version: current.version,
        comment: last.answer,
        server,
        confirm: true,
      })
    }
  } catch (e) {
    report(e.message)
  } finally {
    aiBusy.delete(a.key)
    card()?.classList.remove('ai-busy')
    await refreshMarks().catch(() => {})
    headless.refreshStatus()
  }
}
const needWriteSupport = () =>
  tr(
    '需要支持本地写入的 Zotero 10。请启动后刷新。',
    'Start Zotero 10 with local write support and refresh.',
  )
async function recolorMark(a, color) {
  if (!server) throw Error(needWriteSupport())
  await call('comment', {
    key: a.key,
    file: a.file.key,
    version: a.version,
    color,
    server,
    confirm: true,
  })
  await refreshMarks()
  headless.refreshStatus()
}
// Deleting only moves the annotation to Zotero's trash (restorable), so no confirmation dialog.
async function changeMarkState(a, restore = false) {
  if (a.external || !(restore ? removedMarks : marks).includes(a)) return
  if (!server) return report(needWriteSupport())
  try {
    await call(restore ? 'restoreMark' : 'trashMark', {
      key: a.key,
      file: a.file.key,
      version: a.version,
      confirmTrash: !restore,
      server,
      confirm: true,
    })
    openMarks.delete(a.key)
    await refreshMarks()
    headless.refreshStatus()
  } catch (e) {
    report(e.message)
  }
}
const view = libraryView({
  appearance,
  citePDF: (item, tab) => citation(lib, item, { key: tab.file, page: tab.page - 1 }),
  call,
  scope: () => ({ lib, collection: selected }),
  controls: () => ({
    display,
    recursive,
    hideUnmatched,
    spread,
    paper: document.documentElement.dataset.paper,
    setPaper(value) {
      document.documentElement.dataset.paper = value
      saveColumns()
    },
    setSpread(value) {
      spread = ['odd', 'even'].includes(value) ? value : 'single'
      pdf.setSpread(spread)
      saveColumns()
    },
    rotate(delta) {
      pdf.rotate(delta)
    },
    setDisplay(next) {
      display = normalizeDisplay(next)
      applyDisplay(display)
      saveColumns()
    },
    toggleRecursive: run(async () => {
      recursive = !recursive
      saveColumns()
      if (selected) await search()
    }),
    toggleUnmatched() {
      hideUnmatched = !hideUnmatched
      pdf.setHideUnmatched(hideUnmatched)
      saveColumns()
    },
    columns: (anchor) => table.openChooser(anchor),
    settings: () => settings.open('general'),
    remote: () => settings.open('remote'),
    headless: run(() => headless.openDialog()),
    palette: () => pdf.openPaletteEditor(),
    permissions: () => settings.open('permissions'),
    onboarding: () => tour.start(),
    sort: [
      ...Array.from($('#sort').options, ({ text, value }) => ({
        label: text,
        checked: value === $('#sort').value,
        action: run(() => sortBy(value, false)),
      })),
      null,
      ...['asc', 'desc'].map((key) => ({
        label: key === 'asc' ? tr('升序', 'Ascending') : tr('降序', 'Descending'),
        checked: direction === key,
        action: run(() => {
          direction = key
          saveColumns()
          return search()
        }),
      })),
    ],
  }),
  resume: run(async (t) => {
    if (record?.item.key !== t.key) await detail(t.key)
    if (record?.item.key !== t.key) return
    const file = record.files.find((f) => f.key === t.file)
    if (!file)
      return report(
        tr('此附件已不在文献中，请关闭标签页。', 'Attachment no longer available. Close this tab.'),
      )
    await pdf.open(file, t.page, marks)
  }),
  onCloseTab: (fileKey) => pdf.evict(fileKey),
  home: () => {
    if (!$('#graphView').hidden) {
      closeGraph()
      return
    }
    if (!$('#reader').hidden && !compactLibrary.matches) pdf.close()
    else if (record) back()
    else if (compactLibrary.matches) toggleFolders($('#folders').hidden)
  },
  hideDetail: back,
  filter: run(async (tag) => {
    $('#tag').value = tag
    if (compactLibrary.matches) toggleFolders(false)
    back()
    await search()
  }),
})
const pdf = reader({
  tabs: view,
  getFiles: () => record?.files || [],
  toggleInspector: () => {
    const open = $('main').classList.toggle('reader-inspector')
    if (open) {
      $('#inspector').hidden = false
      $('#toggleDetails').setAttribute('aria-expanded', 'true')
    }
    return open
  },
  openAppearance: view.openAppearance,
  openPaperChat: async ({ file, page, pagesText }) => {
    if (!record) return null
    const d = record.item
    const result = await call('readingPaperChat', {
      confirm: true,
      paperContext: {
        lib,
        item: d.key,
        file,
        page,
        title: d.title.slice(0, 500),
        authors: (d.authors || '').slice(0, 400),
        date: (d.date || '').slice(0, 64),
        publication: (d.publication || '').slice(0, 200),
        abstract: (d.abstract || '').slice(0, 2500),
        pagesText,
      },
    })
    report(
      result.reused
        ? tr(`已复用阅读对话：${result.target}`, `Using reading chat: ${result.target}`)
        : tr(`已发送本文上下文到阅读对话：${result.target}`, `Sent paper context to reading chat: ${result.target}`),
    )
    return result
  },
  openURL: (url) => orca.shell?.openExternal?.(url)?.catch((e) => report(e.message)),
  onSpreadChange(next) {
    spread = next
    saveColumns()
  },
  onRailWidthChange(next) {
    railWidth = next
    saveColumns()
  },
  currentItem: () => record?.item,
  cite: (passage) => citation(lib, record?.item, passage),
  call,
  report,
  usePassage,
  deleteMark: (a) => changeMarkState(a),
  recolorMark,
  mark: async (proposal) => {
    if (!server) {
      const msg = tr(
        '需要支持本地写入的 Zotero 10。请启动后刷新。',
        'Start Zotero 10 with local write support and refresh.',
      )
      report(msg)
      return null
    }
    const saved = await call('mark', {
      ...proposal,
      comment: String(proposal.comment || '').replace(/\r\n/g, '\n'),
      color: proposal.color || '#ffd400',
      server,
      confirm: true,
    })
    report(tr('已添加标注', 'Annotation added'))
    await refreshMarks()
    headless.refreshStatus()
    return saved
  },
  list: annotations,
})
const settings = createSettings({
  call,
  report,
  getCache: () => ({ docs: cacheDocs, mib: cacheMiB }),
  setCache(next) {
    if (next.docs) cacheDocs = next.docs
    if (next.mib) cacheMiB = next.mib
    pdf.setCacheLimits({ docs: cacheDocs, mib: cacheMiB })
    saveColumns()
  },
  cacheStats: () => pdf.cacheStats(),
  clearCache: () => pdf.clearCache(),
  openChat: (hostId) => (typeof hostId === 'string' && hostId ? chat.open(hostId) : $('#settingsButton').click()),
  openPalette: () => pdf.openPaletteEditor(),
  openHeadless: run(() => headless.openDialog()),
  getExperimentalGraph: () => experimentalGraph,
  setExperimentalGraph(enabled) {
    experimentalGraph = Boolean(enabled)
    syncGraphToggle()
    if (!experimentalGraph) closeGraph()
    saveColumns()
  },
  openGraph: () => openGraph(),
})
const graphView = createGraphView({
  container: $('#graphView'),
  call,
  report,
  onClose: () => closeGraph(),
  onOpenItem: run(async (key) => {
    closeGraph()
    await detail(key)
  }),
  onOpenPdf: run(async (key) => {
    closeGraph()
    await readItem({ key })
  }),
})
function syncGraphToggle() {
  const btn = $('#graphButton')
  if (!btn) return
  btn.hidden = !experimentalGraph
  btn.setAttribute('aria-pressed', String(!$('#graphView').hidden))
}
function closeGraph() {
  $('#graphView').hidden = true
  $('main').classList.remove('graphing')
  syncGraphToggle()
}
function openGraph() {
  if (!experimentalGraph) return
  pdf.close()
  $('main').classList.add('graphing')
  $('#graphView').hidden = false
  syncGraphToggle()
  const scopeName = recentOn
    ? tr('最近阅读', 'Recently Read')
    : tree.byId.get(selected)?.name || $('#library').selectedOptions[0]?.text || tr('我的文库', 'My Library')
  void graphView.open({
    collection: recentOn ? '' : selected,
    descendants: recentOn ? [] : descendantsOf(selected),
    scopeName,
  })
}
$('#graphButton').onclick = () => {
  if (!$('#graphView').hidden) closeGraph()
  else openGraph()
}
function back() {
  if (!$('#graphView').hidden) closeGraph()
  detailId++
  record = null
  marks = []
  removedMarks = []
  pdf.close()
  $('#detail').hidden = true
  $('#detailRail').inert = true
  $('main').classList.remove('chosen')
  syncRowSelection()
}
async function connect() {
  ready = false
  report(tr('连接本地 Zotero…', 'Connecting to Zotero…'))
  const id = ++epoch
  back()
  searchId++
  $('#items').replaceChildren()
  const state = await call('connect')
  if (id !== epoch) return
  server = state.server
  headless.clearBanner()
  headless.refreshStatus()
  const menu = $('#library')
  menu.replaceChildren(new Option(tr('我的文库', 'My Library'), 'users/0'))
  for (const g of state.groups) menu.add(new Option(g.name, g.id))
  menu.value = lib
  menu.parentElement.hidden = state.groups.length === 0
  if (!menu.value) menu.value = lib = 'users/0'
  await collections(selected)
}
function toggleFolders(show) {
  $('#folders').hidden = !show
  $('#toggleFolders').setAttribute('aria-expanded', String(show))
}
$('#toggleFolders').onclick = () => {
  if ($('main').classList.contains('reading') || (record && matchMedia('(max-width: 959px)').matches)) {
    back()
    toggleFolders(true)
  } else toggleFolders($('#folders').hidden)
}
const compactLibrary = matchMedia('(max-width:670px)')
function fitLibrary() {
  toggleFolders(!compactLibrary.matches)
}
fitLibrary()
compactLibrary.addEventListener('change', fitLibrary)
$('#folderQuery').oninput = () => renderTree()
$('#findFolders').onclick = () => {
  const input = $('#folderQuery')
  input.hidden = !input.hidden
  $('#findFolders').setAttribute('aria-expanded', String(!input.hidden))
  if (input.hidden) {
    input.value = ''
    renderTree()
  } else input.focus()
}
$('#foldTree').onclick = () => {
  const parents = tree.flat.filter((x) => x.children.length)
  if (parents.every((x) => collapsed.has(x.key))) collapsed.clear()
  else for (const x of parents) collapsed.add(x.key)
  renderTree()
}
function leaveRecent() {
  if (!recentOn) return
  recentOn = false
  if (beforeRecent) {
    $('#sort').value = beforeRecent.sort
    direction = beforeRecent.direction
    beforeRecent = null
  }
}
async function openRecent() {
  if (recentOn) return
  back()
  recentOn = true
  selected = ''
  beforeRecent = { sort: $('#sort').value, direction }
  $('#sort').value = 'lastRead'
  direction = 'desc'
  $('#query').value = $('#tag').value = $('#folderQuery').value = ''
  if (compactLibrary.matches) toggleFolders(false)
  renderTree()
  await search()
}
function addRecentRow(pane) {
  const row = put(pane, 'div')
  row.className = 'folder'
  put(row, 'span').className = 'spacer'
  const choose = button(row, '', run(openRecent))
  choose.className = 'folderName'
  choose.id = 'recentFolder'
  choose.title = tr('最近阅读', 'Recently Read')
  choose.setAttribute('aria-current', String(recentOn))
  choose.append(icon('clock'))
  put(choose, 'span', tr('最近阅读', 'Recently Read'))
}
function renderTree() {
  const pane = $('#collections'),
    top = pane.scrollTop
  pane.replaceChildren()
  const name = $('#library').selectedOptions[0]?.text || tr('我的文库', 'My Library')
  $('#location').textContent = recentOn
    ? tr('最近阅读', 'Recently Read')
    : tree.byId.get(selected)?.name || name
  $('#location').title = recentOn
    ? tr('最近阅读', 'Recently Read')
    : tree.byId.get(selected)?.path || name
  const hidden = new Set(),
    query = $('#folderQuery').value.trim().toLowerCase()
  $('#libraryTab').title = $('#location').title
  $('#foldTree').title = tree.flat.every((x) => !x.children.length || collapsed.has(x.key))
    ? tr('展开全部分类', 'Expand All')
    : tr('折叠全部分类', 'Collapse All')
  $('#foldTree').setAttribute('aria-label', $('#foldTree').title)
  for (const node of [
    { key: '', name, depth: -1, path: name, children: [], count: libraryTotal },
    ...tree.flat,
  ]) {
    if (query && node.key && !node.path.toLowerCase().includes(query)) continue
    if (!query && (hidden.has(node.parent) || collapsed.has(node.parent))) {
      hidden.add(node.key)
      continue
    }
    const row = put(pane, 'div')
    row.className = 'folder'
    row.style.paddingLeft = Math.min(Math.max(0, node.depth), 6) * 14 + 'px'
    if (node.children.length && !query) {
      const open = !collapsed.has(node.key)
      const toggle = button(row, open ? '▾' : '▸', () => {
        if (open) collapsed.add(node.key)
        else collapsed.delete(node.key)
        renderTree()
      })
      toggle.className = 'disclosure'
      toggle.setAttribute(
        'aria-label',
        (open ? tr('折叠', 'Collapse ') : tr('展开', 'Expand ')) + node.name,
      )
      toggle.setAttribute('aria-expanded', String(open))
    } else put(row, 'span').className = 'spacer'
    const choose = button(
      row,
      '',
      run(async () => {
        await openFolder(node.key)
      }),
    )
    choose.className = 'folderName'
    choose.dataset.key = node.key
    choose.title = node.path
    choose.setAttribute('aria-current', String(selected === node.key && !recentOn))
    choose.append(icon(node.key ? 'folder' : 'library'))
    put(choose, 'span', node.name)
    if (Number.isInteger(node.count)) put(choose, 'small', String(node.count))
    if (node.depth === -1 && !query) addRecentRow(pane)
  }
  pane.scrollTop = top
}
function descendantsOf(key) {
  if (!key) return []
  const i = tree.flat.findIndex((n) => n.key === key)
  const ids = []
  if (i >= 0)
    for (let k = i + 1; k < tree.flat.length && tree.flat[k].depth > tree.flat[i].depth; k++)
      ids.push(tree.flat[k].key)
  return ids
}
function subfolders() {
  return recursive ? descendantsOf(selected) : []
}
async function openFolder(key) {
  back()
  leaveRecent()
  selected = key
  $('#query').value = $('#tag').value = $('#folderQuery').value = ''
  if (compactLibrary.matches) toggleFolders(false)
  for (let n = tree.byId.get(key); n?.parent; n = tree.byId.get(n.parent)) collapsed.delete(n.parent)
  renderTree()
  await search()
}
function applyTree(data, wanted) {
  treeSignature = JSON.stringify(data)
  if (treeLibrary !== lib) collapsed.clear()
  treeLibrary = lib
  tree = collectionTree(data)
  const target = wanted ?? selected
  selected = tree.byId.has(target) ? target : ''
  if (wanted !== undefined) {
    for (let n = tree.byId.get(selected); n?.parent; n = tree.byId.get(n.parent))
      collapsed.delete(n.parent)
  }
  renderTree()
}
async function loadTree(wanted) {
  const id = ++epoch
  ready = false
  const data = await call('collections')
  if (id !== epoch) return false
  applyTree(data, wanted)
  ready = true
  return true
}
// Reconcile the tree and item list when returning from Zotero or remote writes, without interrupting reading.
let reconciling = false
let lastListSync = 0
async function syncTree() {
  if (!ready || reconciling || document.hidden || $('dialog[open]')) return
  const id = epoch
  reconciling = true
  try {
    const data = await call('collections')
    if (id !== epoch || $('dialog[open]')) return
    if (JSON.stringify(data) !== treeSignature) {
      applyTree(data, selected)
      await search()
      return
    }
    if (!$('#reader').hidden || Date.now() - lastListSync < 1500) return
    lastListSync = Date.now()
    const currentSearch = searchId
    const requested = table.visible()
    const result = await call('list', {
      enriched: true,
      columns: requested,
      start,
      collection: selected,
      descendants: subfolders(),
      search: $('#query').value.trim(),
      tag: $('#tag').value.trim(),
      sort: $('#sort').value,
      recent: recentOn,
      direction,
    })
    if (id !== epoch || currentSearch !== searchId || $('dialog[open]') || !$('#reader').hidden) return
    if (result.total !== total || JSON.stringify(result.items) !== JSON.stringify(rows)) {
      const top = $('#itemTable').scrollTop
      rows = result.items
      total = result.total
      if (!recentOn && !selected && !$('#query').value && !$('#tag').value && libraryTotal !== total) {
        libraryTotal = total
        renderTree()
      }
      view.tags(rows, result.scopedTags)
      renderRows()
      $('#itemTable').scrollTop = top
    }
  } catch (e) {
    if (id === epoch) report(tr('目录更新失败：', 'Could not refresh collections: ') + e.message)
  } finally {
    reconciling = false
  }
}
window.addEventListener('focus', syncTree)
document.addEventListener('visibilitychange', syncTree)
async function collections(wanted = '') {
  back()
  view.resetTags()
  searchId++
  if (treeLibrary !== lib) {
    pdf.clearCache()
    leaveRecent()
    view.reset()
    libraryTotal = null
    $('#folderQuery').value = ''
    selected = ''
    tree = collectionTree([])
    $('#items').replaceChildren()
    $('#collections').replaceChildren()
    $('#query').value = $('#tag').value = ''
  }
  if (await loadTree(wanted)) {
    $('#collections [aria-current=true]')?.scrollIntoView({ block: 'nearest' })
    await search()
  }
}
async function readItem(item) {
  if (record?.item.key !== item.key) await detail(item.key)
  if (record?.item.key !== item.key) return
  if (record.files.length) return pdf.open(record.files[0], 1, marks)
}
for (const [key] of columns) if (!unavailable.has(key)) $('#sort').add(new Option(columnLabel(key), key))
function appearance(lang, theme, persist = true) {
  if (theme) document.documentElement.dataset.theme = theme
  if (lang && lang !== document.documentElement.lang) {
    translateStatic(lang === 'en')
    document.dispatchEvent(new Event('languagechange'))
    for (const option of $('#sort').options) option.text = columnLabel(option.value)
    const own = $('#library option[value="users/0"]')
    if (own) own.text = tr('我的文库', 'My Library')
    for (const b of document.querySelectorAll('button[data-icon][title]'))
      b.setAttribute('aria-label', b.title)
    renderTree()
    if ($('#items').children.length) renderRows()
    if (record) {
      showInspector()
      annotations($('#marks'), marks)
      $('#markCount').textContent = marks.length
      pdf.update(marks)
    }
    if (persist) report('')
  }
  view.syncTheme()
  if (persist) saveColumns()
}
let saveTimer,
  columnsTimer,
  saved = Promise.resolve()
function saveColumns() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const preferences = {
      ...table.getPreferences(),
      display,
      spread,
      ...(railWidth ? { railWidth } : {}),
      recursive,
      hideUnmatched,
      onboardingDone,
      experimentalGraph,
      cacheDocs,
      cacheMiB,
      paper: document.documentElement.dataset.paper,
      sort: beforeRecent?.sort ?? $('#sort').value,
      direction: beforeRecent?.direction ?? direction,
      lang: document.documentElement.lang,
      theme: document.documentElement.dataset.theme,
    }
    saved = saved
      .then(() => call('saveColumns', { preferences }))
      .catch((e) => report(tr('设置未保存：', 'Settings not saved: ') + e.message))
  }, 180)
}
const table = createColumns({
  table: $('#itemTable table'),
  onSort: run((key) => sortBy(key, true)),
  onNative: run(async (native) => {
    applyLayout(await call('columns', { native }))
    saveColumns()
    await search()
  }),
  onChange: ({ visible }) => {
    saveColumns()
    const same =
      visible.join() ===
      Array.from(document.querySelectorAll('#itemTable th'), (th) => th.dataset.column).join()
    table.renderHeader($('#sort').value, direction)
    if (same) return
    if (!$('#items').children.length) return
    renderRows()
    if (rows.some((item) => visible.some((key) => !(key in item)))) {
      clearTimeout(columnsTimer)
      columnsTimer = setTimeout(
        run(() => search(start)),
        180,
      )
    }
  },
})
function applyLayout(prefs) {
  table.replace(prefs)
  $('#sort').value = columns.some(([id]) => id === prefs.sort) ? prefs.sort : 'dateAdded'
  direction = prefs.direction === 'asc' ? 'asc' : 'desc'
  table.renderHeader($('#sort').value, direction)
}
async function search(offset = 0) {
  clearTimeout(columnsTimer)
  clearTimeout(searchTimer)
  const id = ++searchId
  $('#viewCount').textContent = tr('正在读取文献…', 'Loading items…')
  start = Math.max(0, offset)
  $('#items').replaceChildren()
  $('#prev').disabled = $('#next').disabled = true
  $('#count').textContent = ''
  table.renderHeader($('#sort').value, direction)
  const requested = table.visible()
  const recent = recentOn
  const result = await call('list', {
    enriched: true,
    columns: requested,
    start,
    collection: selected,
    descendants: subfolders(),
    search: $('#query').value.trim(),
    tag: $('#tag').value.trim(),
    sort: $('#sort').value,
    recent,
    direction,
  })
  if (id !== searchId) return
  if (table.visible().some((key) => !requested.includes(key))) return search(start)
  rows = result.items
  total = result.total
  if (!recent && !selected && !$('#query').value && !$('#tag').value && libraryTotal !== total) {
    libraryTotal = total
    renderTree()
  }
  view.tags(rows, result.scopedTags)
  $('#itemTable').scrollTop = 0
  renderRows()
  report('')
}
function syncRowSelection() {
  $('#viewCount').textContent = tr(`此视图中有 ${total} 个条目`, `Items in this view: ${total}`)
  for (const row of document.querySelectorAll('#items tr[data-key]')) {
    const selectedRow = record?.item.key === row.dataset.key
    row.classList.toggle('active', selectedRow)
    row.setAttribute('aria-selected', String(selectedRow))
  }
}
function renderFileCell(cell, item) {
  cell.replaceChildren()
  if (!item.pdf) return
  const shortcut = button(
    cell,
    '',
    run(() => readItem(item)),
  )
  shortcut.append(icon('pdf'))
  shortcut.setAttribute('aria-label', tr('打开 PDF', 'Open PDF'))
  shortcut.className = 'pdfShortcut'
  shortcut.title = tr('打开 PDF', 'Open PDF')
}
function renderRows() {
  const list = $('#items')
  list.replaceChildren()
  for (const item of rows) {
    const row = put(list, 'tr')
    row.dataset.key = item.key
    row.classList.toggle('active', item.key === record?.item.key)
    const title = item.type === 'note' ? plain(item.title) : item.title
    const cite = () => citation(lib, { ...item, title })
    referenceDrag(row, cite)
    const cell = put(row, 'td'),
      btn = button(
        cell,
        title,
        run(() => detail(item.key)),
      )
    btn.prepend(icon(item.type === 'attachment' ? 'pdf' : item.type === 'note' ? 'note' : 'paper'))
    btn.className = 'itemTitle'
    referenceDrag(btn, cite)
    btn.dataset.type = item.type
    btn.title = title + '\n' + dragHint()
    const file = document.createElement('td')
    table.renderRow(row, item, cell, file)
    const read = run(() => readItem(item))
    renderFileCell(file, item)
    row.onclick = (e) => {
      if (!e.target.closest('button')) {
        btn.focus({ preventScroll: true })
        btn.onclick(e)
      }
    }
    row.ondblclick = (e) => {
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.target.closest('.pdfShortcut')) read()
    }
    btn.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        return read()
      }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
      e.preventDefault()
      const next = (
        e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
      )?.querySelector('.itemTitle')
      if (next) {
        next.focus()
        next.onclick(e)
      }
    }
  }
  syncRowSelection()
  if (!rows.length)
    put(put(list, 'tr'), 'td', tr('没有匹配的文献', 'No matching items')).colSpan =
      table.visible().length
  $('#count').textContent = rows.length ? `${start + 1}–${start + rows.length} / ${total}` : '0'
  $('#prev').disabled = start === 0
  $('#next').disabled = start + rows.length >= total
}
function annotations(container, data, file) {
  container.replaceChildren()
  for (const a of data) {
    const number = (a.position.pageIndex ?? 0) + 1
    const block = put(container, 'article')
    block.className = 'mark-card'
    block.dataset.page = number
    block.dataset.key = a.key
    block.style.setProperty('--color', a.color || '#9899aa')
    block.classList.toggle('open', openMarks.has(a.key))
    const isOpen = () => block.classList.contains('open')
    const setOpen = (on) => {
      block.classList.toggle('open', on)
      if (on) openMarks.add(a.key)
      else openMarks.delete(a.key)
    }

    const head = put(block, 'div')
    head.className = 'card-head'
    const left = put(head, 'div')
    left.className = 'card-head-left'
    const badge = put(left, a.external ? 'span' : 'button')
    badge.className = 'card-badge' + (a.type === 'underline' ? ' is-underline' : '')
    badge.textContent = 'A'
    if (!a.external) {
      badge.type = 'button'
      badge.title = tr('更改颜色', 'Change color')
      badge.setAttribute('aria-label', badge.title)
      badge.onclick = (e) => {
        e.stopPropagation()
        const existing = block.querySelector('.card-colors')
        if (existing) return existing.remove()
        const row = document.createElement('div')
        row.className = 'card-colors swatches'
        swatches(row, async (color) => {
          if (color.toLowerCase() === (a.color || '').toLowerCase()) return row.remove()
          for (const chip of row.children) chip.disabled = true
          try {
            await recolorMark(a, color)
          } catch (err) {
            report(err.message)
            for (const chip of row.children) chip.disabled = false
          }
        })
        for (const chip of row.children)
          chip.setAttribute('aria-pressed', String(chip.title.toLowerCase() === (a.color || '').toLowerCase()))
        head.after(row)
      }
    } else badge.setAttribute('aria-hidden', 'true')
    const pageBtn = button(left, '', () => pdf.open(file || a.file, number, marks, a))
    pageBtn.className = 'card-page-btn'
    pageBtn.title = dragHint()
    referenceDrag(pageBtn, () =>
      citation(lib, record?.item, {
        key: a.file.key,
        annotation: a.key,
        page: number - 1,
        label: a.label,
        text: [a.text, a.comment].filter(Boolean).join('\n'),
      }),
    )
    put(pageBtn, 'span', tr(`页 ${a.label || number}`, `p. ${a.label || number}`)).className =
      'card-page-label'
    if (!file && a.file?.title) put(pageBtn, 'small', a.file.title).className = 'card-file-label'

    const headActions = put(head, 'div')
    headActions.className = 'card-head-actions'
    if (a.text || a.comment) {
      for (const [label, action] of [
        [tr('翻译', 'Translate'), 'translate'],
        [tr('解释', 'Explain'), 'explain'],
      ]) {
        button(headActions, label, (e) => {
          e.stopPropagation()
          overwriteWithAI(a, number, action)
        })
      }
    }
    if (!a.external) {
      const remove = () => changeMarkState(a)
      const delBtn = button(headActions, tr('删除', 'Delete'), (e) => {
        e.stopPropagation()
        remove()
      })
      delBtn.className = 'deleteMark'
      block.onkeydown = (e) => {
        if (e.key === 'Delete' && !e.repeat && document.activeElement?.tagName !== 'TEXTAREA') {
          e.preventDefault()
          remove()
        }
      }
    }

    if (a.text) {
      const quoteBtn = button(block, '', () => {
        setOpen(!isOpen())
        pdf.open(file || a.file, number, marks, a)
      })
      quoteBtn.className = 'annotation annotation-quote-wrap'
      const quote = put(
        quoteBtn,
        'span',
        a.text.replace(/-\s*\r?\n\s*/g, '').replace(/\s+/g, ' ').trim(),
      )
      quote.className = 'annotation-quote'
      quote.title = a.text
    } else if (!a.comment) {
      const areaBtn = button(block, tr('查看标注区域', 'View area'), () =>
        pdf.open(file || a.file, number, marks, a),
      )
      areaBtn.className = 'annotation'
    }

    if (!a.external) {
      const commentSlot = put(block, 'div')
      commentSlot.className = 'card-comment-slot'
      const renderView = () => {
        commentSlot.replaceChildren()
        const view = document.createElement('div')
        view.className = 'card-comment-view' + (a.comment ? '' : ' is-empty')
        view.tabIndex = 0
        view.setAttribute('role', 'textbox')
        view.setAttribute('aria-label', tr('批注内容', 'Comment'))
        view.textContent = a.comment || tr('添加批注…', 'Add comment…')
        // First click opens (expands) the card; a second click enters editing.
        const activate = (e) => {
          e.stopPropagation()
          if (a.comment && !isOpen()) setOpen(true)
          else {
            setOpen(true)
            openEditor()
          }
        }
        view.onclick = activate
        view.onkeydown = (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            activate(e)
          }
        }
        commentSlot.append(view)
      }
      const openEditor = () => {
        commentSlot.replaceChildren()
        const box = document.createElement('textarea')
        box.className = 'card-comment-input'
        box.rows = 1
        box.value = a.comment || ''
        box.placeholder = tr('添加批注…', 'Add comment…')
        box.setAttribute('aria-label', tr('批注内容', 'Comment'))
        const autoSize = () => {
          box.style.height = '0px'
          if (box.scrollHeight > 0) box.style.height = Math.min(560, Math.max(24, box.scrollHeight)) + 'px'
        }
        box.oninput = autoSize
        box.onclick = (e) => e.stopPropagation()
        let saving = false
        let cancelled = false
        const commit = async () => {
          if (saving || cancelled) return
          const nextComment = box.value.replace(/\r\n/g, '\n')
          if (nextComment === (a.comment || '')) {
            renderView()
            return
          }
          if (!server) {
            report(needWriteSupport())
            renderView()
            return
          }
          saving = true
          box.disabled = true
          try {
            await call('comment', {
              key: a.key,
              file: a.file.key,
              version: a.version,
              comment: nextComment,
              server,
              confirm: true,
            })
            a.comment = nextComment
            await refreshMarks()
            headless.refreshStatus()
          } catch (err) {
            report(err.message)
            box.disabled = false
            saving = false
          }
        }
        box.onblur = () => {
          commit()
        }
        box.onkeydown = (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            box.blur()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            cancelled = true
            renderView()
          }
        }
        commentSlot.append(box)
        autoSize()
        requestAnimationFrame(autoSize)
        box.focus()
        box.setSelectionRange(box.value.length, box.value.length)
      }
      renderView()
      // Clicking the highlight in the PDF opens its card; clicking it again starts editing.
      block.addEventListener('mark-reveal', (e) => {
        const wasOpen = isOpen()
        setOpen(true)
        if (e.detail?.edit && (wasOpen || !a.comment) && !commentSlot.querySelector('textarea'))
          commentSlot.querySelector('.card-comment-view')?.click()
      })
    } else {
      block.addEventListener('mark-reveal', () => setOpen(true))
      if (a.comment) {
        const ro = put(block, 'div', a.comment)
        ro.className = 'card-comment-view is-readonly'
        ro.onclick = () => setOpen(!isOpen())
      }
    }

    if (a.tags.length || a.external) {
      const foot = put(block, 'div')
      foot.className = 'card-foot'
      if (a.tags.length) put(foot, 'span', a.tags.join(' · ')).className = 'card-tags'
      if (a.external) put(foot, 'small', tr('只读', 'Read only'))
    }
  }
  const removed = removedMarks.filter((m) => !file || m.file.key === file.key)
  if (removed.length) {
    const group = put(container, 'details')
    group.className = 'removedMarks'
    put(group, 'summary', tr('已删除的标注', 'Deleted Annotations') + ` (${removed.length})`)
    for (const a of removed) {
      const row = put(group, 'div'),
        preview = [a.text, a.comment, ...a.tags].filter(Boolean).join(' · ')
      row.style.setProperty('--color', a.color || '#9899aa')
      const title = put(
        row,
        'span',
        `p. ${a.label || a.position.pageIndex + 1} · ${preview || a.file.title}`,
      )
      title.title = [a.file.title, preview].join('\n')
      if (!a.external) button(row, tr('恢复', 'Restore'), () => changeMarkState(a, true))
    }
  }
}
async function refreshMarks() {
  const entry = record,
    load = ++markLoad
  if (!entry) return
  const all = [],
    removed = []
  for (const file of entry.files) {
    for (let start = 0; ; start += 50) {
      const batch = await call('annotations', { key: file.key, start, includeTrashed: true })
      if (entry !== record || load !== markLoad) return
      for (const m of batch.marks) all.push({ ...m, file })
      for (const m of batch.trashed || []) removed.push({ ...m, file })
      if (!batch.more) break
    }
  }
  removedMarks = removed
  const listItem = rows.find((r) => r.key === entry.item.key)
  if (listItem && Number.isInteger(listItem.annotationCount) && !$('#markdown').disabled) {
    listItem.annotationCount = Math.max(0, listItem.annotationCount + all.length - marks.length)
    table.update(listItem)
  }
  marks = all.sort(
    (a, b) =>
      a.file.key.localeCompare(b.file.key) ||
      a.position.pageIndex - b.position.pageIndex ||
      (a.order || '').localeCompare(b.order || ''),
  )
  annotations($('#marks'), marks)
  $('#markCount').textContent = marks.length
  pdf.update(marks)
  $('#markdown').disabled = false
}
async function detail(key) {
  clearTimeout(searchTimer)
  back()
  const id = detailId
  $('#viewCount').textContent = tr('正在读取条目…', 'Loading item…')
  const data = await call('detail', { key, enriched: true })
  if (id !== detailId) return
  record = data
  const listItem = rows.find((r) => r.key === data.item.key)
  if (listItem) {
    const hasPdf = Array.isArray(data.files) && data.files.length > 0
    const fileCell = document.querySelector(
      `#items tr[data-key="${listItem.key}"] td[data-column="pdf"]`,
    )
    if (listItem.pdf !== hasPdf || (fileCell && Boolean(fileCell.querySelector('.pdfShortcut')) !== hasPdf)) {
      listItem.pdf = hasPdf
      if (fileCell) renderFileCell(fileCell, listItem)
    }
  }
  $('#markdown').disabled = true
  $('#detail').hidden = false
  $('main').classList.add('chosen')
  syncRowSelection()
  showInspector()
  view.showDetail()
  report('')
  await refreshMarks()
}
function showInspector() {
  renderInspector({
    record,
    tree,
    libraryName: $('#library').selectedOptions[0]?.text,
    openPDF: (file) => pdf.open(file, 1, marks),
    citePDF: (file) => citation(lib, record?.item, { key: file.key, page: 0 }),
    openItem: run(detail),
    openCollection: run(openFolder),
    filterTag: run((tag) => {
      back()
      $('#tag').value = tag
      return search()
    }),
    openURL: (url) => orca.shell?.openExternal?.(url)?.catch((e) => report(e.message)),
    addAttachment: lib === 'users/0' && server ? () => attachPDF(record.item) : null,
  })
  $('#addTag').hidden = $('#modify').hidden
  const title = $('#title')
  title.tabIndex = 0
  title.title += '\n' + dragHint()
  referenceDrag(title, () => citation(lib, record?.item))
  for (const note of document.querySelectorAll('.inspector-note .inspector-row')) {
    note.tabIndex = 0
    note.title = dragHint()
    referenceDrag(note, () => citation(lib, record?.item, { text: note.nextElementSibling.textContent }))
  }
}
$('#addToCollection').onclick = () => $('#organize').click()
$('#addTag').onclick = () => {
  const d = record.item
  write(
    tr('编辑标签', 'Edit Tags'),
    'update',
    { key: d.key, version: d.version },
    [['tags', tr('标签（每行一个）', 'Tags (one per line)'), 'textarea', d.tags.join('\n')]],
    async () => {
      view.invalidateTags()
      await search(start)
      await detail(d.key)
    },
  )
}
function write(action, op, payload, fields, after, options = {}) {
  if (!server) {
    report(
      tr(
        '需要支持本地写入的 Zotero 10。请启动后刷新。',
        'Start Zotero 10 with local write support and refresh.',
      ),
    )
    return
  }
  const dialog = $('#writeDialog'),
    form = $('#write'),
    body = $('#fields'),
    context = lib,
    instance = server
  $('#action').textContent = action
  $('#warning').textContent = ''
  body.replaceChildren()
  const save = $('#save'),
    cancel = $('#cancel')
  save.textContent = options.label || tr('保存', 'Save')
  save.classList.toggle('danger', !!options.danger)
  if (options.description) put(body, 'p', options.description)
  if (options.preview) put(body, 'blockquote', options.preview)
  for (const [name, label, type, value] of fields) {
    const row = put(body, 'label', label)
    if (type === 'collections') {
      const menu = put(row, 'select')
      menu.multiple = true
      menu.size = 7
      menu.name = name
      const available = new Set()
      for (const folder of tree.flat) {
        menu.add(new Option(folder.path, folder.key, false, value.includes(folder.key)))
        available.add(folder.key)
      }
      for (const id of value) if (!available.has(id)) menu.add(new Option(id, id, true, true))
      continue
    }
    const input = put(row, type === 'textarea' ? 'textarea' : 'input')
    if (type !== 'textarea') input.type = type
    input.value = value || ''
    input.name = name
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if ($('#save').disabled || context !== lib || instance !== server) return
    save.disabled = cancel.disabled = true
    $('#warning').textContent = tr(
      '等待 Zotero 响应，请查看授权窗口。',
      'Waiting for Zotero. Check the authorization window.',
    )
    let saved
    try {
      const data = new FormData(form),
        changes = Object.fromEntries(data)
      for (const [name, value] of Object.entries(changes))
        if (typeof value === 'string') changes[name] = value.replace(/\r\n/g, '\n')
      if (op === 'update' || op === 'comment')
        for (const [name, , type, value] of fields) {
          if (type === 'collections') {
            const next = data.getAll(name),
              before = new Set(value)
            if (next.length === before.size && next.every((id) => before.has(id))) delete changes[name]
            else changes[name] = next
          } else if (changes[name] === String(value ?? '').replace(/\r\n/g, '\n')) delete changes[name]
        }
      const extra = options.beforeSend ? await options.beforeSend() : {}
      saved = await call(op, { ...payload, ...changes, ...extra, server: instance, confirm: true })
    } catch (err) {
      $('#warning').textContent = err.message
      return
    } finally {
      save.disabled = cancel.disabled = false
    }
    dialog.close()
    report(tr('已写入 Zotero', 'Saved to Zotero'))
    try {
      await after(saved)
    } catch (err) {
      report(tr('已保存，但刷新失败：', 'Saved, but refresh failed: ') + err.message)
    }
  }
  form.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !save.disabled) {
      e.preventDefault()
      form.requestSubmit()
    }
  }
  dialog.oncancel = (e) => {
    if ($('#save').disabled) e.preventDefault()
  }
  cancel.onclick = () => dialog.close()
  dialog.showModal()
  if (options.danger) cancel.focus()
  else form.querySelector('textarea, input[type="text"]')?.focus({ preventScroll: true })
}
$('#modify').onclick = () => {
  const d = record.item
  write(
    tr('编辑条目', 'Edit Item'),
    'update',
    { key: d.key, version: d.version },
    [
      ['title', tr('标题', 'Title'), 'text', d.title],
      ['abstract', tr('摘要', 'Abstract'), 'textarea', d.abstract],
      ['tags', tr('标签（每行一个）', 'Tags (one per line)'), 'textarea', d.tags.join('\n')],
    ],
    async () => {
      view.invalidateTags()
      await search(start)
      await detail(d.key)
    },
  )
}
async function stageFile(file, onProgress) {
  if (!file || !/\.pdf$/i.test(file.name) || !file.size)
    throw Error(tr('请选择有效的 PDF 文件。', 'Choose a valid PDF file.'))
  const bytes = new Uint8Array(await file.arrayBuffer())
  let id,
    offset = 0
  const step = 45 * 1024
  while (offset < bytes.length) {
    const slice = bytes.subarray(offset, offset + step)
    let bin = ''
    for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i])
    const res = await call('stagePDF', {
      ...(id ? { id } : { size: bytes.length }),
      offset,
      data: btoa(bin),
    })
    offset += slice.length
    onProgress?.(Math.min(100, Math.round((100 * offset) / bytes.length)))
    if (res.hash) return res
    id = res.id
  }
  throw Error(tr('附件暂存失败，请重试。', 'Could not stage PDF. Please try again.'))
}
function attachPDF(item) {
  if (!server)
    return report(
      tr(
        '需要支持本地写入的 Zotero 10。请启动后刷新。',
        'Start Zotero 10 with local write support and refresh.',
      ),
    )
  const picker = document.createElement('input')
  picker.type = 'file'
  picker.accept = '.pdf,application/pdf'
  picker.onchange = () => {
    const file = picker.files?.[0]
    if (!file) return
    if (!/\.pdf$/i.test(file.name) || !file.size)
      return report(tr('请选择有效的 PDF 文件。', 'Choose a valid PDF file.'))
    write(
      tr('添加 PDF 附件', 'Add PDF Attachment'),
      'attachPDF',
      { key: item.key },
      [],
      async () => {
        if (record?.item.key === item.key) await detail(item.key)
      },
      {
        description: tr(
          `将此本机 PDF 上传并附加到「${item.title}」？`,
          `Upload and attach this local PDF to “${item.title}”?`,
        ),
        preview: `${file.name} · ${Math.max(1, Math.round(file.size / 1024))} KiB`,
        label: tr('确认上传', 'Upload'),
        beforeSend: async () => ({
          pdf: await stageFile(file, (pct) => {
            $('#warning').textContent = tr(`正在上传 PDF ${pct}%…`, `Uploading PDF ${pct}%…`)
          }),
        }),
      },
    )
  }
  picker.click()
}
$('#article').onclick = () =>
  openImport({
    call,
    report,
    manual,
    selected,
    lib,
    server,
    stageFile,
    onImported: async (lastKey) => {
      await loadTree()
      await search()
      if (lastKey) await detail(lastKey)
    },
  })
const manual = () =>
  write(
    tr('新建期刊文章', 'New Journal Article'),
    'article',
    { parent: selected },
    [
      ['title', tr('标题', 'Title'), 'text', ''],
      [
        'authors',
        tr('作者（一行一位，按单字段录入）', 'Authors (one full name per line)'),
        'textarea',
        '',
      ],
      ['publication', tr('期刊', 'Journal'), 'text', ''],
      ['date', tr('日期', 'Date'), 'text', ''],
      ['doi', 'DOI', 'text', ''],
    ],
    async (result) => {
      await loadTree()
      await search()
      await detail(result.key)
    },
  )
$('#organize').onclick = () => {
  const d = record.item
  write(
    tr('修改所属分类', 'Edit Collections'),
    'update',
    { key: d.key, version: d.version },
    [
      [
        'collections',
        tr(
          '按 Ctrl 或 ⌘ 多选，保存会替换分类列表',
          'Ctrl/⌘ to select multiple. Saving replaces the list.',
        ),
        'collections',
        d.collections,
      ],
    ],
    async () => {
      await loadTree()
      await search(start)
      if (rows.some((row) => row.key === d.key)) await detail(d.key)
      else back()
    },
  )
}
$('#create').onclick = () =>
  write(
    tr('新建分类', 'New Collection'),
    'createCollection',
    { parent: selected },
    [
      [
        'name',
        tr(`分类名（创建于 ${$('#location').title}）`, `Collection name (in ${$('#location').title})`),
        'text',
        '',
      ],
    ],
    (result) => collections(result.key),
  )
function exportFile(format, data) {
  const name =
    record.item.title
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .slice(0, 80)
      .trim() || record.item.key
  return orca.files
    .saveAs({ suggestedName: name + '.' + format, mimeType: 'text/plain', data })
    .catch((e) => report(e.message))
}
$('#markdown').onclick = () => {
  const d = record.item,
    scope = lib === 'users/0' ? 'library' : lib
  const text = [
    `# ${d.title}`,
    d.authors,
    [d.publication, d.date, d.doi].filter(Boolean).join(' · '),
    `[Zotero](zotero://select/${scope}/items/${d.key})`,
    d.abstract || plain(d.note),
    plain(record.notes),
  ]
  for (const a of marks) {
    const page = (a.position.pageIndex ?? 0) + 1
    text.push(
      `### [p. ${a.label || page}](zotero://open-pdf/${scope}/items/${a.file.key}?page=${page}&annotation=${a.key})`,
      a.text && '> ' + a.text.replaceAll('\n', '\n> '),
      a.comment,
    )
  }
  exportFile('md', text.filter(Boolean).join('\n\n') + '\n')
}
for (const format of ['bibtex', 'ris'])
  $('#' + format).onclick = run(async () => {
    const entry = record,
      { text } = await call('export', { key: entry.item.key, format })
    if (record !== entry) return
    // A second, settled click supplies the gesture required by Orca's save dialog.
    const btn = $('#' + format),
      original = btn.onclick,
      label = btn.textContent
    btn.textContent = tr('保存 ', 'Save ') + label
    btn.onclick = () => {
      btn.textContent = label
      btn.onclick = original
      if (record === entry) exportFile(format === 'bibtex' ? 'bib' : 'ris', text)
      else report(tr('当前文献已变化，请重新导出', 'Item changed. Export again.'))
    }
  })
$('#library').onchange = run(() => {
  lib = $('#library').value
  return collections()
})
$('#refresh').onclick = run(async () => {
  try {
    await connect()
  } catch (e) {
    report(e.message)
    const hs = await headless.refreshStatus()
    if (hs?.apiDisabled) headless.showBanner('apiDisabled')
    else if (hs?.mode === 'stopped') headless.showBanner('disconnected')
  }
})
$('#reload').onclick = run(() => detail(record.item.key))
$('#back').onclick = back
let searchTimer
function submitSearch() {
  clearTimeout(searchTimer)
  back()
  run(() => search())()
}
$('#search').onsubmit = (e) => {
  e.preventDefault()
  submitSearch()
}
$('#query').oninput = () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(submitSearch, 300)
}
function sortBy(key, toggle) {
  direction =
    toggle && $('#sort').value === key
      ? direction === 'asc'
        ? 'desc'
        : 'asc'
      : [
            'date',
            'dateAdded',
            'dateModified',
            'year',
            'lastRead',
            'noteCount',
            'annotationCount',
            'rating',
            'pdf',
          ].includes(key)
        ? 'desc'
        : 'asc'
  $('#sort').value = key
  saveColumns()
  return search()
}
$('#sort').onchange = run(() => sortBy($('#sort').value, false))
$('#tag').onsearch = submitSearch
$('#prev').onclick = run(() => search(start - 40))
$('#next').onclick = run(() => search(start + 40))
if (orca.document) orca.document.get().catch((e) => report(e.message))
run(async () => {
  const prefs = await call('columns').catch(() => ({}))
  document.documentElement.dataset.paper = prefs.paper || 'original'
  display = normalizeDisplay(prefs.display)
  applyDisplay(display)
  spread = ['odd', 'even'].includes(prefs.spread) ? prefs.spread : 'single'
  pdf.setSpread(spread)
  railWidth = Number.isFinite(prefs.railWidth) ? prefs.railWidth : null
  pdf.setRailWidth(railWidth)
  recursive = prefs.recursive === true
  hideUnmatched = prefs.hideUnmatched !== false
  onboardingDone = prefs.onboardingDone === true
  experimentalGraph = prefs.experimentalGraph === true
  syncGraphToggle()
  if (Number.isInteger(prefs.cacheDocs)) cacheDocs = prefs.cacheDocs
  if (Number.isFinite(prefs.cacheMiB)) cacheMiB = prefs.cacheMiB
  pdf.setCacheLimits({ docs: cacheDocs, mib: cacheMiB })
  pdf.setHideUnmatched(hideUnmatched)
  applyLayout(prefs)
  appearance(prefs.lang, prefs.theme, false)
  try {
    const hs = await headless.refreshStatus()
    if (hs?.mode === 'stopped' && hs?.autoStart) {
      report(tr('正在后台无界面启动 Zotero…', 'Starting Zotero in headless mode…'))
      await call('headlessStart')
      await headless.refreshStatus()
    }
    await connect()
  } catch (e) {
    report(e.message)
    const hs = await headless.refreshStatus()
    if (hs?.apiDisabled) headless.showBanner('apiDisabled')
    else if (hs?.mode === 'stopped') headless.showBanner('disconnected')
  }
  if (!onboardingDone) {
    requestAnimationFrame(() =>
      tour.start({
        onFinish() {
          onboardingDone = true
          saveColumns()
        },
      }),
    )
  }
})()
