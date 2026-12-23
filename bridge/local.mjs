// Local stdio RPC bridge for agents running on the same device as Zotero.
import { queries } from './queries.mjs'

let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) {
  raw += chunk
  if (raw.length > 1536 * 1024) break
}
const query = queries(undefined, undefined, undefined, 'local')
try {
  const data = await query(JSON.parse(raw))
  process.stdout.write(JSON.stringify({ data }) + '\n')
} catch (e) {
  process.stdout.write(JSON.stringify({ error: e?.message || 'Zotero query failed' }) + '\n')
}
