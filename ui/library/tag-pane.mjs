import { t } from '../shared/locale.mjs'
import { tagColor, branchColor } from './tag-colors.mjs'

// Branches are navigation only unless their exact tag really exists.
function tagTree(names) {
  const root = new Map()
  for (const tag of names) {
    const parts = tag.split('/')
    const segments = parts.every(Boolean) ? parts : [tag]
    let children = root
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]
      if (!children.has(segment)) children.set(segment, { children: new Map() })
      const node = children.get(segment)
      if (i === segments.length - 1) node.tag = tag
      children = node.children
    }
  }
  return root
}

export function tagPane({ call, filter }) {
  const box = document.getElementById('tagChoices')
  const input = document.getElementById('tag')
  const activeBox = document.getElementById('activeTag')
  const clear = activeBox.querySelector('button')
  clear.onclick = () => filter('')
  box.classList.add('zoteroTagPane')
  const expanded = new Set()
  let latest, loaded, pending

  function add(parent, name, text, className) {
    const el = document.createElement(name)
    if (text !== undefined) el.textContent = text
    if (className) el.className = className
    parent.append(el)
    return el
  }

  function render() {
    if (!latest) return
    const { tag, rows, scope } = latest
    const result = loaded?.scope === scope ? loaded : null
    // List results have an 80-character preview limit; never filter with a possibly clipped name.
    const names = new Set(
      result?.tags ||
        rows.flatMap((row) =>
          (row.tags || []).filter((name) => typeof name === 'string' && name && name.length < 80),
        ),
    )
    if (tag) names.add(tag)
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.tag : null
    const scroll = box.scrollTop
    const ordered = [...names].sort(new Intl.Collator(undefined, { numeric: true }).compare)
    box.replaceChildren()
    box.setAttribute('aria-label', t('标签树', 'Tag tree'))
    activeBox.hidden = !tag
    clear.textContent = tag ? `${tag} ×` : ''
    clear.title = t('清除标签筛选', 'Clear tag filter')
    if (tag) {
      clear.classList.add('tag-chip')
      clear.style.setProperty('--tag-c', tagColor(tag))
    } else {
      clear.classList.remove('tag-chip')
      clear.style.removeProperty('--tag-c')
    }
    let focusTarget
    function leaf(parent, value, caption) {
      const button = add(parent, 'button', caption, 'tag-chip')
      button.type = 'button'
      button.dataset.tag = value
      button.title = value
      button.style.setProperty('--tag-c', tagColor(value))
      button.classList.toggle('selected', value === tag)
      button.setAttribute('aria-pressed', String(value === tag))
      button.onclick = () => filter(value === tag ? '' : value)
      if (value === focused) focusTarget = button
    }
    function draw(parent, nodes, path = '') {
      let chipCloud = null
      const cloud = () => {
        if (!chipCloud) chipCloud = add(parent, 'div', undefined, 'zoteroTagChips')
        return chipCloud
      }
      for (const [segment, node] of nodes) {
        if (!node.children.size) {
          leaf(cloud(), node.tag, segment)
          continue
        }
        chipCloud = null
        const key = path ? `${path}/${segment}` : segment
        const group = add(parent, 'details', undefined, 'zoteroTagGroup')
        const open = expanded.has(key) || (tag && tag.startsWith(`${key}/`))
        group.open = Boolean(open)
        const summary = add(group, 'summary', segment)
        summary.style.setProperty('--tag-c', branchColor(key))
        group.addEventListener('toggle', () => {
          if (!group.isConnected) return
          if (group.open) expanded.add(key)
          else expanded.delete(key)
        })
        const branch = add(group, 'div', undefined, 'zoteroTagBranch')
        branch.style.setProperty('--tag-c', branchColor(key))
        if (node.tag) leaf(add(branch, 'div', undefined, 'zoteroTagChips'), node.tag, node.tag)
        draw(branch, node.children, key)
      }
    }
    draw(box, tagTree(ordered))
    if (!result) add(box, 'small', t('正在读取标签…', 'Loading tags…'))
    else if (!result.tags) add(box, 'small', t('仅显示本页标签', 'Showing current page tags only'))
    else if (result.truncated) add(box, 'small', t('仅显示部分标签', 'Showing a subset of tags'))
    else if (!names.size) add(box, 'small', t('没有标签', 'No tags'))
    box.scrollTop = scroll
    focusTarget?.focus({ preventScroll: true })
  }

  function refresh({
    collection = '',
    rows = [],
    lib = 'users/0',
    tag = input.value.trim(),
    scopedTags,
  }) {
    const scope = `${lib}:${collection}:${!!scopedTags}`
    if (scopedTags) {
      pending = undefined
      loaded = { scope, ...scopedTags, expires: Infinity }
    }
    latest = { scope, rows, tag }
    if (pending && pending.scope !== scope) pending = undefined
    if (loaded?.scope === scope && Date.now() < loaded.expires) {
      render()
      return Promise.resolve()
    }
    if (pending?.scope !== scope) {
      const task = { scope }
      pending = task
      task.promise = Promise.resolve()
        .then(() => call('libraryTags', { lib, collection }))
        .then((result) => {
          if (!Array.isArray(result?.tags)) throw new Error('Missing tag data')
          return { tags: result.tags, truncated: result.truncated, expires: Date.now() + 20_000 }
        })
        .catch(() => ({ expires: Date.now() + 3_000 }))
        .then((result) => {
          if (pending !== task) return
          pending = undefined
          loaded = { scope, ...result }
          render()
        })
    }
    render()
    return pending.promise
  }

  function invalidate() {
    loaded = pending = undefined
  }

  function reset() {
    latest = loaded = pending = undefined
    expanded.clear()
    box.replaceChildren()
    activeBox.hidden = true
    clear.textContent = ''
  }

  document.addEventListener('languagechange', render)
  return { refresh, invalidate, reset }
}
