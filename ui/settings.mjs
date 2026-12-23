import { t } from './locale.mjs'

const permissionOptions = [
  [
    'writeLibrary',
    '写入 Zotero 文库',
    'Write to the Zotero library',
    '创建或修改标注、条目、分类与标签。',
    'Create or change annotations, items, collections and tags.',
  ],
  [
    'uploadAttachments',
    '暂存及上传附件',
    'Stage and upload attachments',
    '导入论文时暂存本机 PDF 并上传为 Zotero 附件。',
    'Stage local PDFs and upload them as Zotero attachments when importing.',
  ],
  [
    'sendModelsAndChat',
    '向模型和 Orca 对话发送',
    'Send to models and Orca chats',
    '翻译、解释与截图解释会把选段发送到所选 Orca 对话或模型。',
    'Translations and explanations send the selected excerpt to your chosen Orca chat or model.',
  ],
  [
    'importChat',
    '预览指定对话的导入内容',
    'Preview imports from the selected chat',
    '读取所选对话最近的消息，提取 DOI / arXiv 作为导入候选。',
    'Read recent messages from the selected chat to find DOI / arXiv import candidates.',
  ],
]

const sections = [
  ['general', '阅读与缓存', 'Reading & Cache'],
  ['chat', '对话与模型', 'Chat & Models'],
  ['colors', '标注颜色', 'Annotation Colors'],
  ['headless', 'Zotero 后台', 'Zotero Headless'],
  ['permissions', '插件权限', 'Plugin Permissions'],
]

const memoryChoices = [64, 120, 256, 512, 1024]

function el(parent, tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  parent?.append(node)
  return node
}

export function createSettings({
  call,
  report,
  getCache,
  setCache,
  cacheStats,
  clearCache,
  openChat,
  openPalette,
  openHeadless,
}) {
  let dialog = null

  function row(pane, title, description, control) {
    const line = el(pane, 'div', 'sc-row')
    const text = el(line, 'div', 'sc-text')
    el(text, 'strong', '', title)
    if (description) el(text, 'small', '', description)
    if (control) {
      const slot = el(line, 'div', 'sc-control')
      slot.append(control)
    }
    return line
  }

  function actionButton(label, action) {
    const button = el(null, 'button', 'sc-button', label)
    button.type = 'button'
    button.onclick = action
    return button
  }

  function launcher(handler) {
    return () => {
      dialog?.close()
      handler()
    }
  }

  function renderGeneral(pane) {
    const cache = getCache()
    const docs = el(null, 'input', 'sc-input')
    docs.type = 'number'
    docs.min = '1'
    docs.max = '20'
    docs.step = '1'
    docs.value = String(cache.docs)
    docs.setAttribute('aria-label', t('保留最近打开的 PDF 篇数', 'Recent PDFs to keep in memory'))
    const stats = el(null, 'small', 'sc-stats')
    const refreshStats = () => {
      const s = cacheStats()
      stats.textContent = t(
        `当前已缓存 ${s.docs} 篇 · 约 ${(s.bytes / 1048576).toFixed(1)} MiB`,
        `Cached now: ${s.docs} · about ${(s.bytes / 1048576).toFixed(1)} MiB`,
      )
    }
    docs.onchange = () => {
      const value = Math.min(20, Math.max(1, Math.round(Number(docs.value)) || cache.docs))
      docs.value = String(value)
      setCache({ docs: value })
      refreshStats()
    }
    row(
      pane,
      t('缓存最近打开的 PDF', 'Keep recently opened PDFs'),
      t(
        '最近打开的 N 篇 PDF 保留在内存中，切换标签或重新打开时无需重新读取；其余自动释放。',
        'The last N PDFs stay in memory so switching tabs or reopening is instant. Older ones are released automatically.',
      ),
      docs,
    )

    const memory = el(null, 'select', 'sc-input')
    const choices = memoryChoices.includes(cache.mib)
      ? memoryChoices
      : [...memoryChoices, cache.mib].sort((a, b) => a - b)
    for (const mib of choices) memory.add(new Option(`${mib} MiB`, String(mib)))
    memory.value = String(cache.mib)
    memory.setAttribute('aria-label', t('缓存内存上限', 'Cache memory limit'))
    memory.onchange = () => {
      setCache({ mib: Number(memory.value) })
      refreshStats()
    }
    row(
      pane,
      t('缓存内存上限', 'Cache memory limit'),
      t(
        '按 PDF 文件大小累计，超过上限时自动释放最久未用的文档。已解析文档的实际占用通常为文件大小的 2–4 倍；只有当前阅读的文档会渲染页面。',
        'Counted by PDF file size; the least recently used documents are released beyond the limit. Parsed documents typically use 2–4× the file size, and only the open document renders pages.',
      ),
      memory,
    )

    const free = actionButton(t('立即释放', 'Release now'), () => {
      clearCache()
      refreshStats()
    })
    row(pane, t('当前占用', 'Current usage'), '', (() => {
      const box = el(null, 'div', 'sc-inline')
      box.append(stats, free)
      return box
    })())
    refreshStats()
  }

  function renderChat(pane) {
    row(
      pane,
      t('对话与模型', 'Chat and models'),
      t(
        '选择接收选段的 Orca 对话（本机或已配对的远程环境），分别配置翻译与解释使用的 Agent、模型和提示词，并可开启按论文单开专属对话页。',
        'Choose the Orca chat that receives excerpts (this device or a paired remote), configure the agent, model and prompt for translation and explanation, and enable a dedicated chat tab per paper.',
      ),
      actionButton(t('打开对话设置…', 'Open chat settings…'), launcher(openChat)),
    )
  }

  function renderColors(pane) {
    row(
      pane,
      t('标注颜色', 'Annotation colors'),
      t(
        '自由增删 1–24 种颜色、调整顺序、设置可选名称，并可让新标注自动附带颜色名标签；也可一键恢复默认。',
        'Add or remove 1–24 colors, reorder them, give them optional names, tag new annotations with the color name, or restore the defaults.',
      ),
      actionButton(t('自定义颜色…', 'Customize colors…'), launcher(openPalette)),
    )
  }

  function renderHeadless(pane) {
    row(
      pane,
      t('Zotero 后台托管', 'Zotero headless management'),
      t(
        '未检测到 Zotero 时以无界面（--headless）模式在后台启动，并可随时切换到桌面界面或停止后台进程。',
        'Start Zotero in the background with --headless when it is not running, and switch to the desktop window or stop it at any time.',
      ),
      actionButton(t('后台托管设置…', 'Headless settings…'), launcher(openHeadless)),
    )
  }

  async function renderPermissions(pane) {
    const note = el(
      pane,
      'p',
      'sc-note',
      t(
        '仅限制此插件的功能，不改变 Orca 系统权限或 Zotero 授权。更改立即生效。',
        'These settings only restrict this plugin. They do not change Orca system permissions or Zotero authorization. Changes apply immediately.',
      ),
    )
    const status = el(pane, 'p', 'sc-status', t('正在加载…', 'Loading…'))
    status.setAttribute('role', 'status')
    const lang = t('zh-CN', 'en')
    let permissions
    try {
      permissions = (await call('permissions', { lang })).permissions
    } catch (e) {
      status.textContent = e.message
      return
    }
    if (!pane.isConnected) return
    status.textContent = ''
    note.after(status)
    for (const [key, zh, en, descZh, descEn] of permissionOptions) {
      const input = el(null, 'input', 'sc-check')
      input.type = 'checkbox'
      input.checked = permissions[key] === true
      input.setAttribute('aria-label', t(zh, en))
      input.onchange = async () => {
        const wanted = input.checked
        input.disabled = true
        status.textContent = ''
        try {
          await call('savePermissions', { changes: { [key]: wanted }, confirm: true, lang })
          permissions[key] = wanted
          report?.(t('插件权限已保存。', 'Plugin permissions saved.'))
        } catch (e) {
          input.checked = !wanted
          status.textContent = e.message
        } finally {
          input.disabled = false
        }
      }
      const line = row(pane, t(zh, en), t(descZh, descEn), input)
      line.classList.add('sc-perm')
    }
  }

  async function open(section = 'general') {
    dialog?.remove()
    dialog = el(document.body, 'dialog')
    dialog.id = 'settingsCenter'
    dialog.setAttribute('aria-labelledby', 'settingsCenterTitle')
    const head = el(dialog, 'header', 'sc-head')
    const title = el(head, 'h2', '', t('设置', 'Settings'))
    title.id = 'settingsCenterTitle'
    const close = el(head, 'button', 'sc-close', '×')
    close.type = 'button'
    close.setAttribute('aria-label', t('关闭', 'Close'))
    close.onclick = () => dialog.close()
    const body = el(dialog, 'div', 'sc-body')
    const nav = el(body, 'nav', 'sc-nav')
    nav.setAttribute('role', 'tablist')
    const pane = el(body, 'section', 'sc-pane')
    pane.setAttribute('role', 'tabpanel')

    const buttons = new Map()
    let shown = 0
    async function show(id) {
      const token = ++shown
      for (const [key, button] of buttons) {
        button.classList.toggle('active', key === id)
        button.setAttribute('aria-selected', String(key === id))
      }
      pane.replaceChildren()
      const label = sections.find(([key]) => key === id)
      el(pane, 'h3', 'sc-title', t(label[1], label[2]))
      if (id === 'general') renderGeneral(pane)
      else if (id === 'chat') renderChat(pane)
      else if (id === 'colors') renderColors(pane)
      else if (id === 'headless') renderHeadless(pane)
      else if (id === 'permissions') {
        await renderPermissions(pane)
        if (token !== shown) return
      }
    }
    for (const [id, zh, en] of sections) {
      const button = el(nav, 'button', 'sc-tab', t(zh, en))
      button.type = 'button'
      button.dataset.section = id
      button.setAttribute('role', 'tab')
      button.onclick = () => show(id)
      buttons.set(id, button)
    }
    const current = dialog
    dialog.addEventListener('close', () => {
      current.remove()
      if (dialog === current) dialog = null
    })
    dialog.showModal()
    await show(buttons.has(section) ? section : 'general')
  }

  return { open }
}
