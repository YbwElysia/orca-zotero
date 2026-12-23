import * as fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'
const id = () => randomBytes(8).toString('hex')
const keyPattern = /^[A-Z0-9]{8}$/
function requireValue(condition, message) {
  if (!condition) throw Error(message)
}

// Standalone, GET-only snapshot export. A plugin and its worker are never needed here.
async function snapshot(uri, scope, key, get) {
  const prefix = 'http://127.0.0.1:23119/api/' + (scope === 'library' ? 'users/0' : scope) + '/items/'
  async function read(route) {
    const res = await get(prefix + route, {
      redirect: 'error',
      headers: { 'Zotero-API-Version': '3' },
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) throw Error('Zotero: HTTP ' + res.status + ' (' + key + ')')
    return res.json()
  }
  async function children(k, annotations = false) {
    requireValue(keyPattern.test(k), '无效的附件 key')
    const out = []
    for (let start = 0; start < 5000; start += 100) {
      const rows = await read(`${k}/children?start=${start}&limit=100${annotations ? '&itemType=annotation' : ''}`)
      out.push(...rows.filter((r) => r.data.parentItem === k))
      if (rows.length < 100) return out
    }
    throw Error('子条目过多，未导入')
  }
  const item = await read(key),
    d = item.data
  const authors = (d.creators || [])
    .map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(' '))
    .join(', ')
  const parts = [
    '# ' + (d.title || d.filename || key),
    authors,
    [d.publicationTitle, d.date, d.DOI].filter(Boolean).join(' · '),
    `[Zotero](${uri})`,
    d.abstractNote && '## 摘要\n\n' + d.abstractNote,
  ]
  const files = d.itemType === 'attachment' ? [item] : await children(key)
  for (const f of files) {
    if (f.data.itemType !== 'attachment' || f.data.contentType !== 'application/pdf') continue
    for (const a of await children(f.key, true)) {
      if (a.data.itemType !== 'annotation' || !keyPattern.test(a.key)) continue
      const info = a.data
      let page
      try {
        const p =
          typeof info.annotationPosition === 'string'
            ? JSON.parse(info.annotationPosition)
            : info.annotationPosition
        if (Number.isInteger(p.pageIndex)) page = 1 + p.pageIndex
      } catch {}
      const target = `zotero://open-pdf/${scope}/items/${f.key}?${page ? 'page=' + page + '&' : ''}annotation=${a.key}`
      parts.push(
        `### [${info.annotationPageLabel || page || '标注'}](${target})`,
        info.annotationText && '> ' + info.annotationText.replaceAll('\n', '\n> '),
        info.annotationComment && '批注：' + info.annotationComment,
      )
    }
  }
  return parts.filter(Boolean).join('\n\n') + '\n'
}

export async function link(vault, name, inputs, get = fetch) {
  requireValue(
    vault && /^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*\.canvas$/i.test(name || '') && inputs.length > 0,
    '参数：知识库目录 新文件名.canvas 笔记.md [zotero://select/…]',
  )
  const root = await fs.realpath(vault),
    output = path.join(root, name)
  const existing = new Set((await fs.readdir(root)).map((n) => n.toLowerCase()))
  requireValue(!existing.has(name.toLowerCase()), '画布已存在，请使用新文件名')
  const notes = new Map(),
    create = new Map()
  for (const item of new Set(inputs)) {
    const uri = item.match(/^zotero:\/\/select\/(library|groups\/[1-9]\d*)\/items\/([A-Z0-9]{8})$/)
    if (uri) {
      const file = `${name.slice(0, -7)}-${uri[1].replace('/', '-')}-${uri[2]}.md`
      requireValue(!existing.has(file.toLowerCase()), '目标笔记已存在：' + file)
      const text = await snapshot(item, uri[1], uri[2], get)
      requireValue(Buffer.byteLength(text) <= 192 * 1024, '笔记超过 192 KiB，请拆分导入')
      create.set(file, text)
      notes.set(file, true)
    } else {
      const file = item.replaceAll('\\', '/')
      requireValue(
        /\.(md|markdown|mdown)$/i.test(file) &&
          !file
            .split('/')
            .some((x) => !x || x.startsWith('.') || x.includes(':') || x === 'node_modules'),
        '请输入库内相对 Markdown 路径',
      )
      let actual = root
      for (const part of file.split('/')) {
        actual = path.join(actual, part)
        requireValue(!(await fs.lstat(actual)).isSymbolicLink(), '不支持链接')
      }
      const stat = await fs.stat(actual)
      requireValue(stat.isFile() && stat.size <= 192 * 1024, '文件过大或不存在')
      notes.set(file, true)
    }
  }
  const title = {
    id: id(),
    type: 'text',
    text: '# ' + name.slice(0, -7),
    x: 0,
    y: 0,
    width: 350,
    height: 100,
    color: '6',
  }
  const cards = Array.from(notes.keys(), (file, i) => ({
    id: id(),
    type: 'file',
    file,
    x: (i % 3) * 410,
    y: 220 + Math.floor(i / 3) * 370,
    width: 360,
    height: 315,
  }))
  const edges = cards.map((n, i) => ({
    id: id(),
    fromNode: title.id,
    fromSide: 'bottom',
    toNode: n.id,
    toSide: 'top',
    label: '资料',
  }))
  for (const [file, text] of create) await fs.writeFile(path.join(root, file), text, { flag: 'wx' })
  await fs.writeFile(output, JSON.stringify({ nodes: [title, ...cards], edges }, null, 2) + '\n', {
    flag: 'wx',
  })
  return { output, files: [...notes.keys()] }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [vault, name, ...inputs] = process.argv.slice(2)
  link(vault, name, inputs)
    .then(console.log)
    .catch((e) => {
      console.error(e.message)
      process.exitCode = 1
    })
}
