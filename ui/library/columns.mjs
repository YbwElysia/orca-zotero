import { t } from '../shared/locale.mjs'
import { hashTagEntries, plainTagEntries } from './tag-colors.mjs'

// Canonical display order; the optional attachment column stays at the right edge.
export const columns = Object.freeze(
  [
    ['title', '标题', 204],
    ['creator', '创建者', 124],
    ['type', '条目类型', 105],
    ['date', '日期', 144],
    ['year', '年', 63],
    ['publisher', '出版社', 134],
    ['publication', '出版物', 158],
    ['dateAdded', '添加日期', 144],
    ['dateModified', '修改日期', 144],
    ['lastRead', '最后阅读时间', 144],
    ['extra', '其他', 130],
    ['noteCount', '笔记', 64],
    ['feed', '订阅', 110],
    ['tags', '标签', 150],
    ['tagCount', '#标签', 150],
    ['impactFactor', '影响因子', 84],
    ['status', '状态', 86],
    ['rating', '评级', 67],
    ['brief', '简记', 154],
    ['annotationCount', '标注', 68],
    ['readingTime', '阅读时间', 95],
    ['journalTags', '期刊标签', 128],
    ['titleTranslation', '标题翻译', 184],
    ['pdf', '附件', 64],
  ].map(Object.freeze),
)

const englishColumns = {
  title: 'Title',
  creator: 'Creator',
  type: 'Item Type',
  date: 'Date',
  year: 'Year',
  publisher: 'Publisher',
  publication: 'Publication',
  dateAdded: 'Date Added',
  dateModified: 'Date Modified',
  lastRead: 'Last Read',
  extra: 'Extra',
  noteCount: 'Notes',
  feed: 'Feed',
  tags: 'Tags',
  tagCount: '# Tags',
  impactFactor: 'Impact Factor',
  status: 'Status',
  rating: 'Rating',
  brief: 'Brief Note',
  annotationCount: 'Annotations',
  readingTime: 'Reading Time',
  journalTags: 'Journal Tags',
  titleTranslation: 'Title Translation',
  pdf: 'Attachments',
}

export function columnLabel(id) {
  const entry = columns.find(([key]) => key === id)
  return entry ? t(entry[1], englishColumns[id]) : id
}

const itemTypes = {
  annotation: ['标注', 'Annotation'],
  artwork: ['艺术品', 'Artwork'],
  attachment: ['附件', 'Attachment'],
  audioRecording: ['音频', 'Audio Recording'],
  bill: ['法案', 'Bill'],
  blogPost: ['博客文章', 'Blog Post'],
  book: ['图书', 'Book'],
  bookSection: ['图书章节', 'Book Section'],
  case: ['判例', 'Case'],
  computerProgram: ['计算机程序', 'Computer Program'],
  conferencePaper: ['会议论文', 'Conference Paper'],
  dataset: ['数据集', 'Dataset'],
  dictionaryEntry: ['词典条目', 'Dictionary Entry'],
  document: ['文档', 'Document'],
  email: ['电子邮件', 'Email'],
  encyclopediaArticle: ['百科全书条目', 'Encyclopedia Article'],
  film: ['电影', 'Film'],
  forumPost: ['论坛帖子', 'Forum Post'],
  hearing: ['听证会', 'Hearing'],
  instantMessage: ['即时消息', 'Instant Message'],
  interview: ['访谈', 'Interview'],
  journalArticle: ['期刊文章', 'Journal Article'],
  letter: ['信件', 'Letter'],
  magazineArticle: ['杂志文章', 'Magazine Article'],
  manuscript: ['手稿', 'Manuscript'],
  map: ['地图', 'Map'],
  newspaperArticle: ['报纸文章', 'Newspaper Article'],
  note: ['笔记', 'Note'],
  patent: ['专利', 'Patent'],
  podcast: ['播客', 'Podcast'],
  preprint: ['预印本', 'Preprint'],
  presentation: ['演讲', 'Presentation'],
  radioBroadcast: ['广播节目', 'Radio Broadcast'],
  report: ['报告', 'Report'],
  standard: ['标准', 'Standard'],
  statute: ['法规', 'Statute'],
  thesis: ['学位论文', 'Thesis'],
  tvBroadcast: ['电视节目', 'TV Broadcast'],
  videoRecording: ['视频', 'Video Recording'],
  webpage: ['网页', 'Web Page'],
}

export function itemTypeLabel(type) {
  return Object.hasOwn(itemTypes, type) ? t(...itemTypes[type]) : type
}

export const unavailable = new Set(['impactFactor', 'status', 'readingTime', 'journalTags'])
const defaultVisible = ['title', 'creator', 'lastRead', 'pdf']
const minWidth = (id) => (id === 'title' ? 104 : id === 'pdf' ? 54 : 52)
const maxWidth = 1600
const clampWidth = (id, width) => Math.max(minWidth(id), Math.min(maxWidth, Math.round(width)))

// Persist only recognized column IDs and explicitly overridden widths, in pixels.
export function normalizeColumnPreferences(saved) {
  const selected = new Set(Array.isArray(saved?.visible) ? saved.visible : defaultVisible)
  return {
    visible: columns.flatMap(([id]) => (id === 'title' || selected.has(id) ? [id] : [])),
    widths: Object.fromEntries(
      columns.flatMap(([id]) => {
        const width = saved?.widths?.[id]
        return Number.isFinite(width) ? [[id, clampWidth(id, width)]] : []
      }),
    ),
  }
}

const text = (value) => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (Array.isArray(value))
    return value.filter((part) => typeof part === 'string' && part).join(t('、', ', '))
  return ''
}

export function columnText(id, item) {
  if (id === 'creator') return text(item.creator) || text(item.authors)
  if (id === 'type') return text(itemTypeLabel(item.type))
  if (id === 'tagCount') return text(item.hashTags)
  const value = text(item[id])
  if (!['date', 'dateAdded', 'dateModified', 'lastRead'].includes(id) || !value) return value
  // Bibliographic dates may be partial or free-form. A date without a time
  // does not have a timezone or a known time of day.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (day) return `${day[1]}/${Number(day[2])}/${Number(day[3])}`
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
    const local = new Date(value)
    if (Number.isFinite(local.getTime())) {
      const pad = (n) => String(n).padStart(2, '0')
      return `${String(local.getFullYear()).padStart(4, '0')}/${local.getMonth() + 1}/${local.getDate()} ${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`
    }
  }
  return id === 'date' ? value : ''
}

let menuCount = 0
export function createColumns({ table, preferences, onChange, onSort, onNative }) {
  const document = table.ownerDocument
  const window = document.defaultView
  const scroller = table.parentElement
  let prefs = normalizeColumnPreferences(preferences)
  const visible = () => [...prefs.visible]
  const getPreferences = () => ({ visible: visible(), widths: { ...prefs.widths } })
  const head = table.tHead || table.createTHead()
  const group = document.createElement('colgroup')
  const previousGroup = table.querySelector(':scope > colgroup')
  if (previousGroup) previousGroup.replaceWith(group)
  else table.insertBefore(group, head)
  table.classList.add('zoteroColumns')

  const colElements = new Map()
  const headings = new Map()
  const rowKeys = new WeakMap()
  const checks = new Map()
  const menuLabels = new Map()
  let menuButton,
    anchorId,
    anchorX,
    fromToggle,
    externalAnchor,
    menuOpen = false
  let currentSort, currentDirection

  function element(tag, className, value) {
    const el = document.createElement(tag)
    if (className) el.className = className
    if (value !== undefined) el.textContent = value
    return el
  }

  const menu = element('div', 'zoteroColumnMenu')
  menu.id = `zotero-column-menu-${++menuCount}`
  menu.setAttribute('popover', 'manual')
  menu.setAttribute('role', 'group')
  const list = element('div', 'zoteroColumnChoices')
  menu.append(list)
  const menuOrder = columns.flatMap((entry) =>
    entry[0] === 'pdf' ? [] : entry[0] === 'extra' ? [entry, columns.at(-1)] : [entry],
  )
  for (const [id] of menuOrder) {
    const line = element('label')
    const check = element('input')
    check.type = 'checkbox'
    check.disabled = id === 'title' || unavailable.has(id)
    check.value = id
    check.addEventListener('change', () => {
      const selection = new Set(prefs.visible)
      if (check.checked) selection.add(id)
      else selection.delete(id)
      prefs = normalizeColumnPreferences({ visible: [...selection], widths: prefs.widths })
      changed()
    })
    checks.set(id, check)
    const caption = element('span')
    menuLabels.set(id, { line, caption })
    line.append(check, caption)
    list.append(line)
  }
  const reset = element('button', 'zoteroColumnReset')
  reset.type = 'button'
  reset.addEventListener('click', () => {
    prefs = normalizeColumnPreferences()
    changed()
  })
  const nativeButtons = []
  if (onNative)
    for (const [key, zh, en] of [
      ['default', '沿用 Zotero 文库布局', 'Use Zotero Library Layout'],
      ['recent', '沿用 Zotero 最近阅读布局', 'Use Zotero Recent Reads Layout'],
    ]) {
      const apply = element('button', 'zoteroColumnReset')
      apply.type = 'button'
      apply.onclick = () => {
        closeMenu(false)
        onNative(key)
      }
      nativeButtons.push({ apply, zh, en })
      menu.append(apply)
    }
  menu.append(reset)
  document.body.append(menu)

  function localizeMenu() {
    menu.setAttribute('aria-label', t('显示的列', 'Visible Columns'))
    reset.textContent = t('恢复默认', 'Restore Defaults')
    for (const { apply, zh, en } of nativeButtons) apply.textContent = t(zh, en)
    for (const [id, { line, caption }] of menuLabels) {
      caption.textContent =
        columnLabel(id) + (unavailable.has(id) ? t(' · 未开放', ' · Unavailable') : '')
      if (unavailable.has(id))
        line.title = t(
          'Zotero Style 未通过本地 API 提供此数据',
          'Zotero Style does not expose this data through the local API',
        )
      if (id === 'tagCount') line.title = t('Zotero Style 的 #标签文本', 'Zotero Style # tag text')
      if (id === 'annotationCount')
        line.title = t('附件的标注总数，不含笔记', 'Total attachment annotations, excluding notes')
    }
  }
  localizeMenu()
  document.addEventListener('languagechange', () => {
    localizeMenu()
    renderHeader(currentSort, currentDirection)
  })

  function changed() {
    syncChecks()
    // Keep the menu (and its focus) independent of the rows and thead that
    // the host redraws when it receives these preferences.
    onChange?.(getPreferences())
  }

  function syncChecks() {
    for (const [id, check] of checks) check.checked = prefs.visible.includes(id)
  }
  syncChecks()

  function placeMenu() {
    if (!menuOpen) return
    const anchor = externalAnchor || (fromToggle ? menuButton : headings.get(anchorId)) || menuButton
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const area = scroller.getBoundingClientRect()
    const w = document.documentElement.clientWidth
    const h = document.documentElement.clientHeight
    const top = Math.max(4, Math.min(rect.bottom + 2, h - 64))
    menu.style.maxHeight = `${Math.max(0, h - top - 4)}px`
    const x = anchorX ?? (anchor === menuButton ? rect.right - menu.offsetWidth : rect.left)
    const paneX = externalAnchor ? x : Math.min(area.right, Math.max(area.left, x))
    menu.style.left = `${Math.max(4, Math.min(paneX, w - menu.offsetWidth - 4))}px`
    menu.style.top = `${top}px`
  }

  function openMenu(id, x, toggle = false, anchor) {
    externalAnchor = anchor
    anchorId = id
    anchorX = x
    fromToggle = toggle
    if (!menuOpen) {
      menu.showPopover()
      list.scrollTop = 0
      menuOpen = true
      document.addEventListener('pointerdown', outside, true)
      document.addEventListener('keydown', escape, true)
      window.addEventListener('resize', placeMenu)
      window.addEventListener('scroll', placeMenu, true)
    }
    menuButton?.setAttribute('aria-expanded', String(!externalAnchor))
    placeMenu()
    checks.get('creator').focus({ preventScroll: true })
  }

  function closeMenu(restoreFocus) {
    menu.hidePopover()
    menuOpen = false
    menuButton?.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('keydown', escape, true)
    window.removeEventListener('resize', placeMenu)
    window.removeEventListener('scroll', placeMenu, true)
    if (restoreFocus) {
      const button = fromToggle ? menuButton : headings.get(anchorId)?.querySelector('.zoteroColumnSort')
      const target = externalAnchor || button || menuButton
      target?.focus({ preventScroll: true })
    }
  }

  function outside(event) {
    if (
      !menu.contains(event.target) &&
      !menuButton?.contains(event.target) &&
      !externalAnchor?.contains(event.target)
    )
      closeMenu(false)
  }

  function escape(event) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
  }

  function applyWidths() {
    let total = 0
    for (const [id, , standard] of columns) {
      const col = colElements.get(id)
      if (!col) continue
      const width = prefs.widths[id] ?? standard
      // An untouched title column absorbs extra room; all other widths stay fixed.
      col.style.width = id === 'title' && prefs.widths.title === undefined ? '' : `${width}px`
      headings.get(id).querySelector('.zoteroColumnResize').setAttribute('aria-valuenow', String(width))
      total += width
    }
    table.style.width = prefs.widths.title === undefined ? `max(100%, ${total}px)` : `${total}px`
  }

  function resizeHandle(id, th) {
    const handle = element('div', 'zoteroColumnResize')
    handle.tabIndex = 0
    handle.setAttribute('role', 'separator')
    handle.setAttribute('aria-orientation', 'vertical')
    handle.setAttribute('aria-valuemin', String(minWidth(id)))
    handle.setAttribute('aria-valuemax', String(maxWidth))
    const syncValue = () => {
      const width = th.getBoundingClientRect().width
      handle.setAttribute('aria-valuenow', String(clampWidth(id, width)))
    }
    handle.addEventListener('focus', syncValue)
    function setWidth(width) {
      prefs.widths[id] = clampWidth(id, width)
      applyWidths()
      syncValue()
    }
    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      setWidth(th.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? -10 : 10))
      changed()
    })
    let drag
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return
      event.preventDefault()
      drag = {
        pointerId: event.pointerId,
        x: event.clientX,
        width: th.getBoundingClientRect().width,
        prior: prefs.widths[id],
        moved: false,
      }
      handle.setPointerCapture(event.pointerId)
    })
    handle.addEventListener('pointermove', (event) => {
      if (drag?.pointerId !== event.pointerId) return
      const dx = event.clientX - drag.x
      if (!drag.moved && Math.abs(dx) < 2) return
      drag.moved = true
      setWidth(drag.width + dx)
    })
    function finish(event) {
      if (drag?.pointerId !== event.pointerId) return
      const { moved, prior } = drag
      drag = undefined
      if (!moved) return
      if (event.type === 'pointerup') changed()
      else {
        if (prior === undefined) delete prefs.widths[id]
        else prefs.widths[id] = prior
        applyWidths()
      }
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      handle.addEventListener(type, finish)
    return handle
  }

  function renderHeader(sort, direction) {
    currentSort = sort
    currentDirection = direction
    if ([...headings.keys()].join() !== prefs.visible.join()) {
      const row = element('tr')
      group.replaceChildren()
      headings.clear()
      colElements.clear()
      // Keep a keyboard-accessible column chooser when attachments are hidden.
      const menuId = prefs.visible.includes('pdf') ? 'pdf' : prefs.visible.at(-1)
      for (const [id] of columns) {
        if (!prefs.visible.includes(id)) continue
        const col = element('col')
        colElements.set(id, col)
        group.append(col)
        const th = element('th')
        th.scope = 'col'
        th.dataset.column = id
        const controls = element('div', 'zoteroColumnHead')
        const button = element('button', 'zoteroColumnSort')
        button.append(element('span'))
        button.type = 'button'
        button.dataset.sort = id
        button.onclick = () => onSort?.(id)
        controls.append(button)
        if (id === menuId) {
          menuButton = element('button', 'zoteroColumnToggle')
          menuButton.type = 'button'
          menuButton.setAttribute('aria-controls', menu.id)
          menuButton.setAttribute('aria-expanded', String(menuOpen && !externalAnchor))
          menuButton.addEventListener('click', () =>
            menuOpen ? closeMenu(true) : openMenu(id, undefined, true),
          )
          controls.append(menuButton)
        }
        th.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          openMenu(id, event.clientX || undefined)
        })
        th.addEventListener('keydown', (event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
          event.preventDefault()
          event.stopPropagation()
          openMenu(id)
        })
        th.append(controls, resizeHandle(id, th))
        row.append(th)
        headings.set(id, th)
      }
      head.replaceChildren(row)
    }
    const toggleLabel = t('选择列', 'Choose Columns')
    menuButton.title = toggleLabel
    menuButton.setAttribute('aria-label', toggleLabel)
    for (const [id, th] of headings) {
      const label = columnLabel(id)
      const button = th.querySelector('.zoteroColumnSort')
      button.firstElementChild.textContent = label
      button.title = t(`按${label}排序`, `Sort by ${label}`)
      th.querySelector('.zoteroColumnResize').setAttribute(
        'aria-label',
        t(`${label}列宽`, `${label} column width`),
      )
      if (id === sort) th.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending')
      else th.removeAttribute('aria-sort')
    }
    applyWidths()
    placeMenu()
  }

  function fillCell(td, id, item) {
    const display = columnText(id, item)
    if (id === 'tagCount' || id === 'tags') {
      const entries = id === 'tagCount' ? hashTagEntries(item) : plainTagEntries(item)
      td.replaceChildren()
      if (entries.length) {
        const row = element('span', 'tag-chip-row')
        for (const entry of entries) {
          const chip = element('span', 'tag-chip', entry.label)
          chip.style.setProperty('--tag-c', entry.color)
          chip.title = entry.raw
          row.append(chip)
        }
        td.append(row)
        td.title = entries.map((e) => e.raw).join(t('、', ', '))
        return
      }
    }
    td.textContent = display
    td.title = id === 'creator' ? text(item.authors) || display : display
  }

  function renderRow(tr, item, titleCell, fileCell) {
    rowKeys.set(tr, item.key)
    for (const id of prefs.visible) {
      const td = id === 'title' ? titleCell : id === 'pdf' ? fileCell : element('td')
      td.dataset.column = id
      if (id !== 'title' && id !== 'pdf') fillCell(td, id, item)
      tr.append(td)
    }
  }

  function update(item) {
    if (!item?.key) return
    for (const body of table.tBodies) {
      for (const tr of body.rows) {
        if (rowKeys.get(tr) !== item.key) continue
        for (const td of tr.cells) {
          const id = td.dataset.column
          // Allow a partial enrichment patch without clearing fields it omitted.
          if (
            id &&
            id !== 'title' &&
            id !== 'pdf' &&
            (Object.hasOwn(item, id) ||
              (id === 'creator' && Object.hasOwn(item, 'authors')) ||
              (id === 'tagCount' && Object.hasOwn(item, 'hashTags')))
          )
            fillCell(td, id, item)
        }
      }
    }
  }

  return {
    renderHeader,
    openChooser(anchor) {
      openMenu(undefined, undefined, false, anchor)
    },
    renderRow,
    update,
    getPreferences,
    visible,
    replace(saved) {
      prefs = normalizeColumnPreferences(saved)
      syncChecks()
    },
  }
}
