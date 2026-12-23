import { t } from '../shared/locale.mjs'

function add(parent, tag, label) {
  const node = document.createElement(tag)
  if (label) node.textContent = label
  parent.append(node)
  return node
}

export function openImport({ call, report, manual, selected, lib, server, stageFile, onImported }) {
  if (lib !== 'users/0')
    return report(t('仅可导入个人文库。', 'Import is only available for the personal library.'))
  if (document.getElementById('importDialog')) return
  const dialog = add(document.body, 'dialog')
  dialog.id = 'importDialog'
  dialog.setAttribute('aria-labelledby', 'importHeading')
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  add(dialog, 'h2', t('导入文献', 'Import papers')).id = 'importHeading'
  function button(parent, label, action) {
    const b = add(parent, 'button', label)
    b.type = 'button'
    b.onclick = action
    return b
  }
  function leave(action) {
    dialog.close()
    action()
  }
  const actions = add(dialog, 'div')
  actions.className = 'row'
  button(actions, t('手动填写', 'Enter manually'), () => leave(manual))
  button(actions, t('关闭', 'Close'), () => dialog.close())

  const source = add(dialog, 'section')
  add(source, 'h3', t('从对话或粘贴文字提取', 'Extract from a chat or pasted text'))
  add(
    source,
    'p',
    t(
      '只提取 DOI、arXiv 编号或结构化文献，不下载链接、不读取对话中的文件路径。',
      'Extracts DOI, arXiv IDs, or structured papers only. Links are not downloaded and paths in chat are not opened.',
    ),
  )
  const read = button(
    source,
    t('读取所选对话的最近 20 条消息', 'Read the last 20 messages from this chat'),
    readChat,
  )
  read.disabled = true
  const targetLabel = add(source, 'p', t('读取对话设置…', 'Loading Chat Settings…'))
  const pasted = add(source, 'textarea')
  pasted.maxLength = 12000
  pasted.rows = 4
  pasted.placeholder = t('粘贴 DOI、arXiv 链接或文献 JSON', 'Paste DOIs, arXiv links, or paper JSON')
  pasted.setAttribute('aria-label', pasted.placeholder)
  const parse = button(source, t('从粘贴内容提取', 'Extract from pasted text'), () => {
    if (pasted.value.trim()) return scan({ source: 'paste', text: pasted.value })
  })
  const status = add(dialog, 'p')
  status.setAttribute('role', 'status')
  const results = add(dialog, 'section')
  let target,
    busy = false,
    readDone = false,
    rows = []
  const abort = new AbortController()
  dialog.addEventListener('close', () => abort.abort(), { once: true })
  function readChat() {
    if (target && !readDone) return scan({ source: 'chat', ...target })
  }
  async function scan(query) {
    if (busy || !dialog.open) return
    busy = read.disabled = parse.disabled = submit.disabled = true
    if (query.source !== 'chat') readDone = false
    rows = []
    results.replaceChildren()
    status.textContent = t('正在提取候选…', 'Extracting candidates…')
    try {
      const { candidates } = await call(
        'importChat',
        { ...query, confirm: true, lib },
        { signal: abort.signal },
      )
      if (!dialog.open) return
      if (query.source === 'chat') readDone = true
      rows = candidates.map((candidate) => {
        const row = add(results, 'div')
        row.className = 'row'
        const label = add(row, 'label')
        const check = add(label, 'input')
        check.type = 'checkbox'
        check.checked = true
        const id = [candidate.doi, candidate.arxiv && `arXiv:${candidate.arxiv}`]
          .filter(Boolean)
          .join(' · ')
        add(label, 'span', id || t('文献', 'Paper'))
        const title = add(row, 'input')
        title.value = candidate.title || ''
        title.placeholder = t('填写文献标题', 'Enter the paper title')
        title.setAttribute('aria-label', id ? `${title.placeholder} · ${id}` : title.placeholder)
        title.maxLength = 500
        return { candidate, check, title }
      })
      status.textContent = candidates.length
        ? t(
            `找到 ${candidates.length} 项候选，请核对标题后导入。`,
            `Found ${candidates.length} candidates. Check titles before importing.`,
          )
        : t('未找到可导入的文献候选。', 'No importable candidates found.')
    } catch (e) {
      if (dialog.open)
        status.textContent = /插件权限|plugin permissions/i.test(e.message)
          ? e.message
          : t(
              '无法提取候选。请检查所选对话或尝试粘贴文字。',
              'Could not extract candidates. Check the selected chat or paste text instead.',
            )
    } finally {
      busy = parse.disabled = submit.disabled = false
      read.disabled = !target || readDone
    }
  }

  const pdf = add(dialog, 'section')
  add(pdf, 'h3', t('本机 PDF（可选）', 'Local PDF (optional)'))
  const fileLabel = add(
    pdf,
    'label',
    t('选择一个 PDF，或拖放到此窗口。', 'Choose a PDF or drop it on this dialog.'),
  )
  const picker = add(fileLabel, 'input')
  picker.type = 'file'
  picker.accept = '.pdf,application/pdf'
  const fileName = add(pdf, 'p')
  const pdfTitle = add(pdf, 'input')
  pdfTitle.placeholder = t('仅导入 PDF 时的文献标题', 'Paper title for PDF-only import')
  pdfTitle.setAttribute('aria-label', pdfTitle.placeholder)
  pdfTitle.maxLength = 500
  pdfTitle.hidden = true
  let file
  function pick(next) {
    if (next && (!/\.pdf$/i.test(next.name) || !next.size || next.size > 100 * 1024 ** 2)) {
      status.textContent = t('请选择不超过 100 MiB 的 PDF。', 'Choose a PDF no larger than 100 MiB.')
      return
    }
    file = next
    fileName.textContent = file?.name || ''
    pdfTitle.hidden = !file
    pdfTitle.value = file?.name.replace(/\.pdf$/i, '').slice(0, 500) || ''
  }
  button(pdf, t('清除 PDF', 'Clear PDF'), () => {
    picker.value = ''
    pick()
  })
  picker.onchange = () => pick(picker.files?.[0])
  dialog.ondragover = (event) => event.preventDefault()
  dialog.ondrop = (event) => {
    event.preventDefault()
    if (event.dataTransfer.files.length !== 1) {
      status.textContent = t('请一次拖放一个本机 PDF。', 'Drop one local PDF at a time.')
      return
    }
    picker.value = ''
    pick(event.dataTransfer.files[0])
  }

  const submit = button(dialog, t('确认导入到 Zotero', 'Import to Zotero'), async () => {
    if (busy) return
    if (!server) {
      status.textContent = t(
        '需要支持本地写入的 Zotero 10。请启动后刷新。',
        'Start Zotero 10 with local write support and refresh.',
      )
      return
    }
    const requests = rows
      .filter((r) => r.check.checked)
      .map(({ candidate, title }) => ({
        ...candidate,
        title: title.value.trim(),
        ...(selected && { collection: selected }),
      }))
    if (file && requests.length > 1) {
      status.textContent = t(
        '若附加 PDF，请只勾选一项候选。',
        'Select only one candidate when attaching a PDF.',
      )
      return
    }
    if (file && !requests.length)
      requests.push({
        title: pdfTitle.value.trim(),
        ...(selected && { collection: selected }),
      })
    if (!requests.length || requests.some(({ title }) => !/[\p{L}\p{N}]/u.test(title))) {
      status.textContent = t(
        '请选择候选或 PDF，并填写有效标题。',
        'Select a candidate or PDF and enter a valid title.',
      )
      return
    }
    busy = read.disabled = parse.disabled = submit.disabled = true
    try {
      let staged
      if (file) {
        status.textContent = t('正在准备 PDF…', 'Preparing PDF…')
        staged = await stageFile(file, (pct) => {
          if (dialog.open) status.textContent = t(`准备 PDF ${pct}%…`, `Preparing PDF ${pct}%…`)
        })
      }
      let lastKey
      for (const [i, paper] of requests.entries()) {
        if (dialog.open)
          status.textContent = t(
            `正在写入 Zotero (${i + 1}/${requests.length})，请查看授权窗口…`,
            `Saving to Zotero (${i + 1}/${requests.length}). Check the authorization window…`,
          )
        const saved = await call('importPaper', {
          paper,
          ...(staged && i === 0 ? { pdf: staged } : {}),
          server,
          confirm: true,
        })
        lastKey = saved.key
      }
      dialog.close()
      report(t('已写入 Zotero', 'Saved to Zotero'))
      await onImported?.(lastKey)
    } catch (e) {
      if (dialog.open) status.textContent = e.message
    } finally {
      busy = parse.disabled = submit.disabled = false
      read.disabled = !target || readDone
    }
  })
  submit.className = 'accent'
  dialog.oncancel = (event) => {
    if (busy) event.preventDefault()
  }
  dialog.showModal()
  Promise.resolve()
    .then(() => call('readingPreferences', {}, { signal: abort.signal }))
    .then(({ host, chat }) => {
      if (!dialog.open) return
      if (chat && host) {
        target = { host, chat }
        targetLabel.textContent = `${host === 'local' ? t('本机', 'Local') : host} · ${chat.slice(0, 8)}`
        read.disabled = busy
      } else
        targetLabel.textContent = t(
          '请先在对话设置中选择对话。',
          'Select a chat in Chat Settings first.',
        )
    })
    .catch(() => {
      if (dialog.open) targetLabel.textContent = t('无法读取对话设置。', 'Could not load Chat Settings.')
    })
}
