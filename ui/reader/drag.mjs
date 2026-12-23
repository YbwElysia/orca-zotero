// Browser text drops create an editable draft, never an agent call or a file transfer.
import { t } from '../shared/locale.mjs'
const single = (value) =>
  String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
export function citation(lib, item, passage) {
  const scope = lib === 'users/0' ? 'library' : lib
  if (!item || !/^(library|groups\/\d+)$/.test(scope) || !/^[A-Z0-9]{8}$/.test(item.key)) return ''
  const title = single(item.title) || item.key
  const source = [title, single(item.creator || item.authors), single(item.year || item.date)]
    .filter(Boolean)
    .join(' · ')
  let url = `zotero://select/${scope}/items/${item.key}`
  const page = passage?.page
  if (passage && /^[A-Z0-9]{8}$/.test(passage.key) && Number.isInteger(page) && page >= 0) {
    url = `zotero://open-pdf/${scope}/items/${passage.key}?page=${page + 1}`
    if (/^[A-Z0-9]{8}$/.test(passage.annotation)) url += '&annotation=' + passage.annotation
  }
  const text = passage?.text?.trim()
  const label = Number.isInteger(page) ? ` · p. ${single(passage.label) || page + 1}` : ''
  return [text ? text.replace(/^/gm, '> ') : '', source + label, url].filter(Boolean).join('\n')
}
export function referenceDrag(el, getText) {
  el.draggable = true
  el.ondragstart = (e) => {
    if (!e.ctrlKey && !e.metaKey) return e.preventDefault()
    const text = getText()
    if (!text || !e.dataTransfer) return e.preventDefault()
    e.dataTransfer.clearData()
    e.dataTransfer.setData('text/plain', text + '\n')
    e.dataTransfer.effectAllowed = 'copy'
    e.stopPropagation()
  }
  el.oncopy = (e) => {
    if (!e.clipboardData || !getSelection().isCollapsed) return
    const text = getText()
    if (!text) return
    e.stopPropagation()
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
  }
}
export const dragHint = () =>
  t(
    '按住 Ctrl 拖到对话框，或按 Ctrl+C 复制引用',
    'Ctrl-drag into chat, or press Ctrl+C to copy the citation',
  )
