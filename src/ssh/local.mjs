// Local stdio RPC bridge for agents running on the same device as Zotero.
// Supports both single JSON requests and newline-delimited multi-request sessions (e.g. chunked PDF upload).
import { queries } from './queries.mjs'

const query = queries(undefined, undefined, undefined, 'local')
const MAX_LINE = 1536 * 1024

async function handleLine(line) {
  try {
    const data = await query(JSON.parse(line))
    process.stdout.write(JSON.stringify({ data }) + '\n')
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e?.message || 'Zotero query failed' }) + '\n')
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) {
  buffer += chunk
  if (buffer.length > MAX_LINE) {
    process.stdout.write(JSON.stringify({ error: 'Request exceeds size limit' }) + '\n')
    process.exit(1)
  }
  while (buffer.includes('\n')) {
    const nl = buffer.indexOf('\n')
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (line) await handleLine(line)
  }
}
if (buffer.trim()) await handleLine(buffer.trim())
