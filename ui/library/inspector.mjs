import { icon } from './library-view.js'
import { referenceDrag } from '../reader/drag.mjs'
import { itemTypeLabel } from './columns.mjs'
import { tagColor } from './tag-colors.mjs'
import { t } from '../shared/locale.mjs'

const $ = (id) => document.getElementById(id)
const ownItem = (item) => ['note', 'attachment'].includes(item.type)

// These labels come from metadata.mjs. Look up the labels only, never the field values.
const metadataLabels = {
  条目类型: 'Item Type',
  作者: 'Author',
  出版物: 'Publication',
  题名: 'Title',
  短标题: 'Short Title',
  摘要: 'Abstract',
  日期: 'Date',
  期刊: 'Journal',
  书名: 'Book Title',
  会议论文集标题: 'Proceedings Title',
  会议名称: 'Meeting Name',
  系列: 'Series',
  系列标题: 'Series Title',
  系列编号: 'Series Number',
  系列文本: 'Series Text',
  出版社: 'Publisher',
  出版地: 'Place',
  卷: 'Volume',
  期: 'Issue',
  版次: 'Edition',
  页码: 'Pages',
  总页数: 'Number of Pages',
  卷数: 'Number of Volumes',
  语言: 'Language',
  期刊简称: 'Journal Abbreviation',
  网址: 'URL',
  访问日期: 'Access Date',
  档案: 'Archive',
  档案位置: 'Archive Location',
  文库编目: 'Library Catalog',
  索书号: 'Call Number',
  版权: 'Rights',
  其他: 'Extra',
  添加日期: 'Date Added',
  修改日期: 'Date Modified',
  大学: 'University',
  机构: 'Institution',
  院系: 'Department',
  学位论文类型: 'Thesis Type',
  报告类型: 'Report Type',
  报告编号: 'Report Number',
  百科全书名称: 'Encyclopedia Title',
  词典名称: 'Dictionary Title',
  网站标题: 'Website Title',
  网站类型: 'Website Type',
  博客标题: 'Blog Title',
  论坛标题: 'Forum Title',
  帖子类型: 'Post Type',
  存储库: 'Repository',
  存储库位置: 'Repository Location',
  版本号: 'Version Number',
  编程语言: 'Programming Language',
  引用键: 'Citation Key',
  原始日期: 'Original Date',
  原出版者: 'Original Publisher',
  原出版地: 'Original Place',
  判决日期: 'Date Decided',
  颁布日期: 'Date Enacted',
  发行日期: 'Issue Date',
  会议届次: 'Session Title',
  节目标题: 'Program Title',
  公司: 'Company',
  发行商: 'Distributor',
  广播网络: 'Network',
  厂牌: 'Label',
  制作公司: 'Studio',
  媒介: 'Medium',
  时长: 'Running Time',
  类型: 'Genre',
  格式: 'Format',
  国家: 'Country',
  法院: 'Court',
  案卷号: 'Docket Number',
  专利号: 'Patent Number',
  法律状态: 'Legal Status',
  主管机关: 'Authority',
  申请号: 'Application Number',
  申请日期: 'Filing Date',
  优先权号: 'Priority Numbers',
  受让人: 'Assignee',
  参考文献: 'References',
  历史: 'History',
  章节: 'Section',
  作品尺寸: 'Artwork Size',
  作品媒介: 'Artwork Medium',
  地图类型: 'Map Type',
  比例尺: 'Scale',
  演讲类型: 'Presentation Type',
  手稿类型: 'Manuscript Type',
  编号: 'Number',
  系统: 'System',
}

const countLabel = (count, zh, en, plural = `${en}s`) =>
  t(`${count} 个${zh}`, `${count} ${count === 1 ? en : plural}`)

export function sourceURL(item) {
  const value = String(item.url || '').trim()
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (!url.username && !url.password) return url.href
    } catch {}
  }
  const doi = String(item.doi || '').trim()
  return /^10\.\d+\/\S+$/i.test(doi) ? 'https://doi.org/' + doi.replace(/[?#]/g, encodeURIComponent) : ''
}

export function attachmentRows({ attachments = [], files = [] }) {
  // `files` is the legacy PDF list and carries the object expected by the reader.
  const pdfs = new Map(files.map((file) => [file.key, file]))
  const rows = new Map()
  for (const file of attachments) {
    const readerFile = pdfs.get(file.key)
    const pdf = file.pdf ?? Boolean(readerFile)
    rows.set(file.key, { file, pdf, readerFile: readerFile || file })
  }
  for (const file of files)
    if (!rows.has(file.key)) rows.set(file.key, { file, pdf: true, readerFile: file })
  return [...rows.values()]
}

export function metadataRows(item) {
  const details = new Map()
  const add = (label, value) => {
    if (label && value != null && String(value).trim() && !details.has(label)) details.set(label, value)
  }
  add('条目类型', itemTypeLabel(item.type))
  add('作者', item.authors || item.creator)
  for (const { label, value } of item.fields || []) {
    // The abstract belongs exclusively in its own readable section.
    if (label !== '摘要') add(label, value)
  }
  if (!['期刊', '书名', '会议名称'].some((label) => details.get(label) === item.publication))
    add('出版物', item.publication)
  add('日期', item.date || item.year)
  add('DOI', item.doi)
  add('网址', item.url)
  return [...details].map(([label, value]) => [
    Object.hasOwn(metadataLabels, label) ? t(label, metadataLabels[label]) : label,
    value,
  ])
}

export function noteText(html, doc = document) {
  // Template contents are inert; never attach parsed nodes to the document.
  const template = doc.createElement('template')
  template.innerHTML = String(html ?? '')
  const blocks = /^(P|DIV|LI|UL|OL|BLOCKQUOTE|PRE|H[1-6]|TR|SECTION)$/
  const skip = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|IFRAME|OBJECT|EMBED)$/
  const text = []
  let pendingBreak = false
  // Use an explicit stack so deeply nested notes cannot exhaust the JS stack.
  const stack = [...template.content.childNodes].reverse()
  while (stack.length) {
    const node = stack.pop()
    if (!node) {
      pendingBreak = true
      continue
    }
    if (node.nodeType === 3) {
      if (pendingBreak && text.length) text.push('\n')
      pendingBreak = false
      text.push(node.data)
    } else if (
      node.nodeType === 1 &&
      node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      !skip.test(node.tagName)
    ) {
      if (node.tagName === 'BR') {
        if (pendingBreak) text.push('\n')
        pendingBreak = true
        continue
      }
      if (blocks.test(node.tagName)) {
        pendingBreak = true
        stack.push(null)
      }
      for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child)
    }
  }
  return text
    .join('')
    .replace(/\n[\t ]*\n[\t \n]*/g, '\n\n')
    .trim()
}

function put(parent, tag, text = '', className) {
  const el = document.createElement(tag)
  el.textContent = text
  if (className) el.className = className
  parent.append(el)
  return el
}

function row(parent, name, title, action) {
  const el = put(parent, action ? 'button' : 'div', '', 'inspector-row')
  el.append(icon(name), document.createTextNode(title))
  if (action) el.onclick = action
  return el
}

export function renderInspector({
  record,
  tree,
  libraryName,
  openPDF,
  citePDF,
  openItem,
  openCollection,
  filterTag,
  openURL,
  addAttachment,
}) {
  const { item } = record
  const actions = $('inspectorActions')
  if (actions.matches(':popover-open')) actions.hidePopover()
  const title = $('title'),
    authors = $('authors'),
    body = $('inspectorBody')
  if (body.dataset.item !== item.key) {
    body.dataset.item = item.key
    body.scrollTop = 0
  }
  const name = item.type === 'note' ? t('笔记', 'Note') : item.title || t('未命名条目', 'Untitled Item')
  title.title = title.textContent = name
  const creator = item.creator || item.authors
  const year = item.year || String(item.date || '').match(/\d{4}/)?.[0]
  authors.title = authors.textContent =
    creator && year ? t(`${creator}（${year}）`, `${creator} (${year})`) : creator || year || ''
  authors.hidden = !authors.textContent

  const meta = $('meta')
  meta.replaceChildren()
  for (const [label, value] of metadataRows(item)) {
    put(meta, 'dt', label)
    put(meta, 'dd', value)
  }
  const abstract = $('abstract'),
    abstractSection = $('entryAbstract')
  abstract.textContent = item.type === 'note' ? noteText(item.note) : String(item.abstract || '').trim()
  abstractSection.hidden = !abstract.textContent
  $('abstractLabel').textContent =
    item.type === 'note' ? t('笔记正文', 'Note Text') : t('摘要', 'Abstract')

  const url = sourceURL(item),
    source = $('source')
  source.hidden = !(url && openURL)
  source.onclick = source.hidden ? null : () => openURL(url)
  $('modify').hidden = ownItem(item)
  if ($('addNote')) $('addNote').hidden = true
  const add = $('addAttachment')
  add.hidden = ownItem(item) || !addAttachment
  add.onclick = add.hidden ? null : () => addAttachment()

  const attachments = attachmentRows(record),
    files = $('files')
  files.replaceChildren()
  $('fileCount').textContent = countLabel(attachments.length, '附件', 'attachment')
  for (const { file, pdf, readerFile } of attachments) {
    const label = file.title || file.filename || (pdf ? 'PDF' : t('附件', 'Attachment'))
    const el = row(files, pdf ? 'pdf' : 'clip', label, pdf && openPDF ? () => openPDF(readerFile) : null)
    if (pdf && citePDF) referenceDrag(el, () => citePDF(readerFile))
    if (pdf && openPDF) el.title = t(`阅读 PDF · ${label}`, `Read PDF · ${label}`)
  }

  const noteItems = $('noteItems')
  if (noteItems) {
    const notes = record.noteItems ?? (record.notes ? [{ note: record.notes }] : [])
    noteItems.replaceChildren()
    if ($('noteCount')) $('noteCount').textContent = countLabel(notes.length, '笔记', 'note')
    for (const note of notes) {
      const card = put(noteItems, 'div', '', 'inspector-note')
      row(card, 'note', note.title || t('笔记', 'Note'))
      put(card, 'p', noteText(note.note))
    }
    if (!notes.length) put(noteItems, 'p').hidden = true
  }

  const collections = $('entryCollectionItems')
  collections.replaceChildren()
  if (libraryName) row(collections, 'library', libraryName)
  for (const key of item.collections || []) {
    const folder = tree?.byId?.get(key)
    row(
      collections,
      'folder',
      folder?.path || folder?.name || key,
      folder && openCollection ? () => openCollection(key) : null,
    )
  }

  const tags = $('tags'),
    itemTags = item.tags || []
  tags.replaceChildren()
  $('tagCount').textContent = countLabel(itemTags.length, '标签', 'tag')
  for (const tag of itemTags) {
    const chip = put(tags, filterTag ? 'button' : 'span', tag, 'tag-chip')
    if (filterTag) {
      chip.type = 'button'
      chip.onclick = () => filterTag(tag)
    }
    chip.title = tag
    chip.style.setProperty('--tag-c', tagColor(tag))
  }

  const related = record.related || [],
    relatedItems = $('relatedItems')
  relatedItems.replaceChildren()
  $('relatedCount').textContent = countLabel(related.length, '相关', 'related item')
  for (const { key, title } of related)
    row(relatedItems, 'paper', title || key, key && openItem ? () => openItem(key) : null)

  $('marks').replaceChildren()
  $('markCount').textContent = '…'
}
