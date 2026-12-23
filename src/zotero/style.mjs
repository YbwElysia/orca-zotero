// Only parse allowlisted Zotero preferences as data, never executable code.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const defaultPalette = Object.freeze(
  ['#ffd400', '#ff6666', '#5fb236', '#2ea8e5', '#a28ae5', '#e56eee', '#f19837', '#aaaaaa'].map(
    (color) => Object.freeze({ name: '', color }),
  ),
)

export function normalizePalette(entries) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 24)
    throw Error('请至少保留 1 个有效颜色（最多 24 个）')
  const palette = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') throw Error('请至少保留 1 个有效颜色（最多 24 个）')
    const color = typeof entry.color === 'string' ? entry.color.trim().toLowerCase() : ''
    if (!/^#[0-9a-f]{6}$/.test(color)) throw Error('无效颜色')
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 32) : ''
    palette.push({ name, color })
  }
  return palette
}

export function parseStyle(source) {
  const match = source.match(
    /^user_pref\("extensions\.zotero\.zoterostyle\.annotationColors",\s*(".*")\);\s*$/m,
  )
  const palette = []
  if (match) {
    const entries = JSON.parse(JSON.parse(match[1]))
    if (Array.isArray(entries))
      for (const pair of entries) {
        if (!Array.isArray(pair)) continue
        const [name, color] = pair
        if (
          typeof name !== 'string' ||
          !name.trim() ||
          name.length > 60 ||
          typeof color !== 'string' ||
          !/^#[a-f0-9]{6}$/i.test(color)
        )
          continue
        palette.push({ name: name.trim(), color: color.toLowerCase() })
        if (palette.length === 32) break
      }
  }
  const tag =
    /^user_pref\("extensions\.zotero\.zoterostyle\.function\.addColorNameTag\.enable",\s*true\);\s*$/m.test(
      source,
    )
  return { palette, tag }
}
export async function profileFile(name) {
  if (!['prefs.js', 'treePrefs.json'].includes(name)) throw Error('未知的 Zotero 配置文件')
  try {
    const home = homedir()
    const base =
      process.platform === 'win32'
        ? join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Zotero', 'Zotero')
        : process.platform === 'darwin'
          ? join(home, 'Library', 'Application Support', 'Zotero')
          : join(home, '.zotero', 'zotero')
    const ini = await readFile(join(base, 'profiles.ini'), 'utf8')
    const sections = ini.split(/(?=^\[)/m).filter((s) => /^\[Profile\d+\]/.test(s))
    const active =
      sections.find((s) => /^Default=1\s*$/m.test(s)) || (sections.length === 1 ? sections[0] : '')
    const path = active
      .match(/^Path=(.+)$/m)?.[1]
      .trim()
      .replaceAll('\\', '/')
    if (path && /^(?:Profiles\/)?[\w.-]+$/.test(path) && !path.includes('..'))
      return await readFile(join(base, path, name), 'utf8')
  } catch {
    /* Profile not available. */
  }
  return ''
}

const defaultDir = join(homedir(), '.orca-zotero')

export async function styleSettings(dir = defaultDir) {
  try {
    const saved = JSON.parse(await readFile(join(dir, 'palette.json'), 'utf8'))
    if (Array.isArray(saved?.palette) && saved.palette.length >= 1) {
      return {
        palette: normalizePalette(saved.palette),
        tag: saved.tag === true,
        custom: true,
      }
    }
  } catch {
    /* Fall back to Zotero Style prefs.js */
  }
  try {
    return { ...parseStyle(await profileFile('prefs.js')), custom: false }
  } catch {
    return { palette: [], tag: false, custom: false }
  }
}

export async function saveStyleSettings(q, dir = defaultDir) {
  const file = join(dir, 'palette.json')
  if (q?.reset === true) {
    await rm(file, { force: true }).catch(() => {})
    return styleSettings(dir)
  }
  const palette = normalizePalette(q?.palette)
  const tag = q?.tag === true
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID()
  await writeFile(temp, JSON.stringify({ palette, tag }), { flag: 'wx', mode: 0o600 })
  await rename(temp, file)
  return { palette, tag, custom: true }
}
