import { cli, preferences, host as validateHost } from './reading.mjs'

const chatID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const doiID = /^10\.\d{4,9}\/[a-z0-9][a-z0-9._;()/:+%-]{0,199}$/i
const arxivID = /^\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}(?:v[1-9]\d{0,3})?$/i
const maxRows = 16
const limit = 20
const maxText = 12000

function identifier(value, kind) {
  if (typeof value !== 'string') return
  const id = value
    .trim()
    .replace(
      kind === 'doi'
        ? /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i
        : /^(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)/i,
      '',
    )
  if (kind === 'doi') return doiID.test(id) ? id.toLowerCase() : undefined
  const a = id.replace(/\.pdf$/i, '')
  return arxivID.test(a) ? a.toLowerCase() : undefined
}

function field(value, max) {
  return typeof value === 'string' &&
    value.length <= max &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)
    ? value.trim()
    : ''
}

function structured(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const title = field(value.title, 400)
  const doi = identifier(value.doi ?? value.DOI, 'doi')
  const arxiv = identifier(value.arxiv, 'arxiv')
  if (value.action !== undefined && value.action !== 'add') return
  if (!/[\p{L}\p{N}]/u.test(title)) {
    if (doi || arxiv) return { ...(doi && { doi }), ...(arxiv && { arxiv }) }
    return
  }
  if (!doi && !arxiv && value.action !== 'add') return
  const publication = field(value.publication, 160)
  const date = field(value.date, 40)
  return {
    title,
    ...(doi && { doi }),
    ...(arxiv && { arxiv }),
    ...(publication && { publication }),
    ...(date && { date }),
  }
}

// Treat messages and pasted text as data. Paths, URLs and PDF handles are never
// imported here; only validated identifier tokens and allowlisted citation fields.
export function extractImportCandidates(texts) {
  const rows = []
  function add(row) {
    if (!row) return
    const existing = rows.findIndex(
      (r) =>
        (row.doi && r.doi === row.doi) ||
        (row.arxiv && r.arxiv?.replace(/v\d+$/, '') === row.arxiv.replace(/v\d+$/, '')) ||
        (!row.doi && !row.arxiv && r.title === row.title),
    )
    if (existing !== -1) {
      if (row.title && !rows[existing].title) rows[existing] = { ...rows[existing], ...row }
    } else if (rows.length < maxRows) rows.push(row)
  }
  for (const value of texts) {
    if (typeof value !== 'string') continue
    const text = value.slice(0, maxText)
    function readJSON(source) {
      try {
        const data = JSON.parse(source)
        if (!data || typeof data !== 'object') return false
        for (const entry of (Array.isArray(data) ? data : [data]).slice(0, 40)) add(structured(entry))
        return true
      } catch {
        return false
      }
    }
    if (readJSON(text)) continue
    const plain = text
      .replace(/```json[^\S\r\n]*\r?\n([\s\S]*?)```/gi, (_, body) => {
        readJSON(body)
        return ' '
      })
      .replace(/```[\s\S]*?```/g, ' ')
    for (const token of plain.matchAll(
      /(?:https?:\/\/(?:dx\.)?doi\.org\/|\bdoi:\s*|(?<![a-z0-9/:?=&#.@_-]))(10\.\d{4,9}\/[a-z0-9._;()/:+%-]+)(?![a-z0-9._;()/:+%=-])|(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|\barxiv:\s*)(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?(?![a-z0-9/_-]|\.[a-z0-9])/gi,
    )) {
      const raw = token[1]?.replace(/[.,;]+$/, '')
      const doi =
        raw &&
        identifier(
          raw.replace(/\)+$/, (tail) => {
            const surplus = (raw.match(/\)/g)?.length || 0) - (raw.match(/\(/g)?.length || 0)
            return tail.slice(0, Math.max(0, tail.length - surplus))
          }),
          'doi',
        )
      const arxiv = token[2] && identifier(token[2], 'arxiv')
      if (doi || arxiv) add(doi ? { doi } : { arxiv })
    }
    // A bare modern arXiv ID is accepted only as a whole line, not as a decimal embedded in prose.
    for (const line of plain.split('\n')) {
      const id = line.trim().toLowerCase()
      if (arxivID.test(id)) add({ arxiv: id })
    }
  }
  return rows
}

export function importChatHandler(run = cli, store = preferences()) {
  return async function importChat(q, caller = {}) {
    if (q?.confirm !== true || q.lib !== 'users/0')
      throw Error('Import requires confirmation and a personal library.')
    if (q.source === 'paste') {
      if (typeof q.text !== 'string' || q.text.length > maxText) throw Error('Invalid pasted text.')
      return { candidates: extractImportCandidates([q.text]) }
    }
    if (
      q.source !== 'chat' ||
      typeof q.host !== 'string' ||
      typeof q.chat !== 'string' ||
      !chatID.test(q.chat)
    )
      throw Error('Select a chat in Chat Settings first.')
    validateHost(q.host)
    const { host, chat } = await store.load()
    if (q.host !== host || q.chat !== chat)
      throw Error('The selected chat changed. Reopen Import and try again.')
    const history = await run(
      ['read', 'orca_session_id:' + chat, '--limit', String(limit)],
      caller.signal,
      host,
    )
    if (history?.kind !== 'chat' || history.orcaSessionId !== chat || !Array.isArray(history.entries))
      throw Error('Could not verify the selected chat.')
    return {
      candidates: extractImportCandidates(
        history.entries
          .slice(-limit)
          .reverse()
          .filter((m) => m?.kind === 'message' && ['user', 'assistant'].includes(m.role))
          .map((m) => m.text),
      ),
    }
  }
}

export const importChat = importChatHandler()
