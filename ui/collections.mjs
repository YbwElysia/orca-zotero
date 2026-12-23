// Keep the server's title order among siblings. IDs, not labels, identify folders.
export function collectionTree(rows) {
  const byId = new Map(rows.map((row) => [row.key, { ...row, children: [] }]))
  const roots = []
  for (const node of byId.values()) {
    const parent = byId.get(node.parent)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const flat = []
  const seen = new Set()
  function visit(root) {
    const pending = [{ node: root, parent: null }]
    while (pending.length) {
      const { node, parent } = pending.pop()
      if (seen.has(node.key)) continue
      seen.add(node.key)
      node.parent = parent?.key || ''
      node.depth = parent ? parent.depth + 1 : 0
      node.path = parent ? `${parent.path} / ${node.name}` : node.name
      flat.push(node)
      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push({ node: node.children[i], parent: node })
      }
    }
  }
  for (const root of roots) visit(root)
  // Orphaned and cyclic metadata must not make a collection inaccessible.
  for (const node of byId.values()) if (!seen.has(node.key)) visit(node)
  return { byId, flat }
}
