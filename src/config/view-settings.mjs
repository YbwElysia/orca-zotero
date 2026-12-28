import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { profileFile } from '../zotero/style.mjs'
import { normalizeDisplay } from '../../ui/shared/display.mjs'
import { columns, normalizeColumnPreferences, unavailable } from '../../ui/library/columns.mjs'

const keys = new Set(columns.map(([id]) => id).filter((id) => !unavailable.has(id)))
const nativeNames = {
  firstCreator: 'creator',
  itemType: 'type',
  publicationTitle: 'publication',
  hasAttachment: 'pdf',
  numNotes: 'noteCount',
  'zoterostyle-tags': 'tags',
  'zoterostyle-textTags': 'tagCount',
  'zoterostyle-IF': 'impactFactor',
  'zoterostyle-status': 'status',
  'zoterostyle-rating': 'rating',
  'zoterostyle-remark': 'brief',
  'zoterostyle-annotation': 'annotationCount',
  'zoterostyle-readTime': 'readingTime',
  'zoterostyle-publicationTags': 'journalTags',
  'zoterostyle-titleTranslation': 'titleTranslation',
}
export function layout(prefs = {}) {
  const clean = normalizeColumnPreferences(prefs)
  clean.visible = clean.visible.filter((key) => keys.has(key))
  const sort = keys.has(prefs?.sort) ? prefs.sort : 'dateAdded'
  const railWidth = Number.isFinite(prefs?.railWidth)
    ? Math.round(Math.min(560, Math.max(180, prefs.railWidth)))
    : null
  return {
    ...clean,
    display: normalizeDisplay(prefs?.display),
    paper: ['sepia', 'night'].includes(prefs?.paper) ? prefs.paper : 'original',
    spread: ['odd', 'even'].includes(prefs?.spread) ? prefs.spread : 'single',
    ...(railWidth ? { railWidth } : {}),
    recursive: prefs?.recursive === true,
    hideUnmatched: prefs?.hideUnmatched !== false,
    onboardingDone: prefs?.onboardingDone === true,
    experimentalGraph: prefs?.experimentalGraph === true,
    cacheDocs: Number.isFinite(prefs?.cacheDocs)
      ? Math.round(Math.min(20, Math.max(1, prefs.cacheDocs)))
      : 6,
    cacheMiB: Number.isFinite(prefs?.cacheMiB)
      ? Math.round(Math.min(2048, Math.max(32, prefs.cacheMiB)))
      : 120,
    sort,
    direction: prefs?.direction === 'asc' ? 'asc' : 'desc',
    lang: prefs?.lang === 'en' ? 'en' : 'zh-CN',
    theme: ['dark', 'light'].includes(prefs?.theme) ? prefs.theme : 'auto',
  }
}
export function nativeLayout(json, mode = 'default') {
  const raw = json?.['item-tree-main-' + mode]
  if (!raw?.title) return layout()
  const visible = [],
    widths = {}
  let sort, direction
  for (const [key, prop] of Object.entries(raw)) {
    const id = Object.hasOwn(nativeNames, key) ? nativeNames[key] : key
    if (!keys.has(id) || prop?.hidden !== false) continue
    visible.push(id)
    if (prop.sortDirection === 1 || prop.sortDirection === -1) {
      sort = id
      direction = prop.sortDirection === 1 ? 'asc' : 'desc'
    }
    // Zotero stores desktop pixels. Scale other fields against the title to fit the Orca pane.
    if (id !== 'title' && id !== 'pdf' && prop.width > 0 && raw.title.width > 0) {
      const base = columns.find(([name]) => name === id)[2]
      widths[id] = Math.round(Math.min(base * 1.6, Math.max(base, (prop.width * 400) / raw.title.width)))
    }
  }
  return visible.length ? layout({ visible, widths, sort, direction }) : layout()
}
const folder = join(homedir(), '.orca-zotero'),
  file = join(folder, 'columns.json')
export async function viewSettings(q) {
  if (q.op === 'saveColumns') {
    const settings = layout(q.preferences)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const temp = file + '.' + randomUUID()
    await writeFile(temp, JSON.stringify(settings), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
    return { ok: true }
  }
  if (!q.native) {
    try {
      return layout(JSON.parse(await readFile(file, 'utf8')))
    } catch {
      /* First use. */
    }
  }
  try {
    return nativeLayout(
      JSON.parse(await profileFile('treePrefs.json')),
      q.native === 'recent' ? 'recentlyRead' : 'default',
    )
  } catch {
    return layout()
  }
}
