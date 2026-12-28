import { t } from '../shared/locale.mjs'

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
  [
    'remoteBridge',
    '允许远程 SSH 访问文库',
    'Allow remote SSH library access',
    '允许已连接的 Orca SSH 主机上的 Agent 检索本机 Zotero 文库、阅读 PDF 正文与标注，以及在远程对话中使用截图解释。',
    'Allow agents on your connected Orca SSH host to access your local Zotero library, PDF text and annotations, and upload area screenshots to remote chats.',
  ],
  [
    'remoteWrite',
    '允许远程 SSH 写入文库',
    'Allow remote SSH library writes',
    '允许远程 SSH 上的 Agent 创建分类文件夹、添加或修改论文条目、上传 PDF 附件及管理标注（关闭则远程仅只读）。',
    'Allow agents on your connected Orca SSH host to create collections, add or edit items, attach PDFs, and manage annotations (disable for read-only remote access).',
  ],
]

const sections = [
  ['general', '阅读与缓存', 'Reading & Cache'],
  ['chat', '对话与模型', 'Chat & Models'],
  ['remote', '远程 SSH', 'Remote SSH'],
  ['colors', '标注颜色', 'Annotation Colors'],
  ['headless', 'Zotero 后台', 'Zotero Headless'],
  ['labs', '实验功能', 'Labs'],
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
  getExperimentalGraph,
  setExperimentalGraph,
  openGraph,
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

  function skillPaths(parent, lead, items) {
    const box = el(parent, 'div', 'sc-paths-box')
    el(box, 'div', 'sc-paths-lead', lead)
    const list = el(box, 'div', 'sc-paths')
    for (const item of items) el(list, 'code', 'sc-path', item)
    return box
  }

  function stackBlock(parent, { title, badge, description, pathsLead, paths, actions }) {
    const block = el(parent, 'div', 'sc-row is-stack')
    const head = el(block, 'div', 'sc-stack-head')
    el(head, 'strong', '', title)
    if (badge) el(head, 'span', `sc-meta-badge${badge.tone ? ' is-' + badge.tone : ''}`, badge.text)
    if (description) el(block, 'small', 'sc-stack-desc', description)
    if (paths?.length) skillPaths(block, pathsLead, paths)
    if (actions) {
      actions.classList.add('sc-actions')
      block.append(actions)
    }
    return block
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
        '选择接收选段的 Orca 对话（本机或已配对的远程环境），配置直连 API 翻译或指定模型与提示词；所有翻译与解释复用同一个阅读对话窗口，不再反复新开标签页。',
        'Choose the Orca chat that receives excerpts (this device or a paired remote), configure Direct API translation or model overrides and prompts; translations and explanations reuse one reading chat window across papers.',
      ),
      actionButton(t('打开对话设置…', 'Open chat settings…'), launcher(openChat)),
    )
  }

  async function renderRemote(pane) {
    const note = el(
      pane,
      'p',
      'sc-note',
      t(
        '可选功能（默认关闭）：启用后，可通过本机 SSH 桥接把本地 Zotero 同步给 Orca 匹配的远程 SSH 主机，无需 Zotero 云端。',
        'Optional (disabled by default): when enabled, bridges your local Zotero to an Orca-matched SSH host over OpenSSH—no Zotero Cloud required.',
      ),
    )
    const status = el(pane, 'p', 'sc-status', t('正在读取 Orca SSH 主机…', 'Loading Orca SSH hosts…'))
    status.setAttribute('role', 'status')
    const content = el(pane, 'div', 'sc-remote-body')
    let cachedHosts = []
    let perms = { remoteBridge: false, remoteWrite: false }

    const formatHostLabel = (h) => {
      const parts = [h.name]
      if (h.platform) parts.push(h.platform)
      if (h.environmentId) parts.push(t('Orca 已配对', 'Orca paired'))
      parts.push(h.connected ? t('已连接', 'connected') : t('未连接', 'offline'))
      return parts.join(' · ')
    }

    const paint = (data) => {
      if (!pane.isConnected) return
      content.replaceChildren()
      if (Array.isArray(data.hosts) && data.hosts.length) cachedHosts = data.hosts
      const hosts = cachedHosts
      const cfg = data.config || {}
      const state = data.status || 'offline'
      const bridgeEnabled = perms.remoteBridge === true
      const writeEnabled = bridgeEnabled && perms.remoteWrite === true

      const togglePerm = async (key, checked) => {
        status.textContent = ''
        for (const btn of content.querySelectorAll('button, input, select')) btn.disabled = true
        try {
          const lang = t('zh-CN', 'en')
          const saved = await call('savePermissions', { changes: { [key]: checked }, confirm: true, lang })
          if (saved?.permissions) perms = saved.permissions
          else perms[key] = checked
          if (key === 'remoteBridge' && !checked && (state === 'online' || state === 'connecting')) {
            const stopped = await call('bridgeStop')
            paint(stopped)
            return
          }
          paint(data)
        } catch (e) {
          status.textContent = e.message
          paint(data)
        }
      }

      const bridgeCard = el(content, 'div', 'sc-card')

      const badge = el(null, 'span', `sc-pill is-${state}`)
      badge.textContent =
        state === 'online'
          ? t(`已连接 · ${data.activeHost || data.activeAlias}`, `Online · ${data.activeHost || data.activeAlias}`)
          : state === 'connecting'
            ? t('正在连接…', 'Connecting…')
            : state === 'failed'
              ? t('连接失败', 'Failed')
              : t('未连接', 'Offline')
      const refreshBtn = actionButton(t('刷新', 'Refresh'), () => load())
      const topControls = el(null, 'div', 'sc-inline')
      topControls.append(badge, refreshBtn)
      row(
        bridgeCard,
        t('桥接状态', 'Bridge status'),
        data.error ||
          (!bridgeEnabled
            ? t(
                '远程 SSH 当前未启用，请先开启下方「启用远程 SSH 桥接」开关。',
                'Remote SSH is disabled. Turn on “Enable Remote SSH bridge” below first.',
              )
            : state === 'online'
              ? writeEnabled
                ? t(
                    '远程主机上的 Agent 可通过 zotero-local 技能读写本机 Zotero。',
                    'Agents on this SSH host can read and write your local Zotero via zotero-local.',
                  )
                : t(
                    '远程主机上的 Agent 可通过 zotero-local 技能只读访问本机 Zotero。',
                    'Agents on this SSH host have read-only access to your local Zotero via zotero-local.',
                  )
              : t(
                  '仅在本机与所选主机间建立私有 SSH stdio 通道，不转发端口，不上传 Zotero 密钥。',
                  'Establishes a private SSH stdio channel; no port forwarding or Zotero tokens are shared.',
                )),
        topControls,
      )

      const optInBox = el(null, 'input', 'sc-check')
      optInBox.id = 'remoteBridgeOptIn'
      optInBox.type = 'checkbox'
      optInBox.checked = bridgeEnabled
      optInBox.setAttribute('aria-label', t('启用远程 SSH 桥接', 'Enable Remote SSH bridge'))
      optInBox.onchange = () => togglePerm('remoteBridge', optInBox.checked)
      row(
        bridgeCard,
        t('启用远程 SSH 桥接', 'Enable Remote SSH bridge'),
        t(
          '默认关闭。开启后才允许运行 SSH 桥接、同步/移除远程技能以及上传远程截图。',
          'Off by default. Turn on to allow SSH bridge connections, remote skill sync/removal, and remote area screenshots.',
        ),
        optInBox,
      )

      const writeBox = el(null, 'input', 'sc-check')
      writeBox.id = 'remoteWriteOptIn'
      writeBox.type = 'checkbox'
      writeBox.checked = perms.remoteWrite === true
      writeBox.disabled = !bridgeEnabled
      writeBox.setAttribute('aria-label', t('允许远程 SSH 写入文库', 'Allow remote SSH library writes'))
      writeBox.onchange = () => togglePerm('remoteWrite', writeBox.checked)
      row(
        bridgeCard,
        t('允许远程 SSH 写入文库', 'Allow remote SSH library writes'),
        t(
          '默认关闭（仅只读）。开启后，远程 Agent 才可创建分类、添加/修改条目、上传 PDF 与管理标注。',
          'Off by default (read-only). Turn on to let remote agents create collections, add/edit items, attach PDFs, and manage annotations.',
        ),
        writeBox,
      )

      const hostCard = el(content, 'div', 'sc-card')

      const select = el(null, 'select', 'sc-input sc-wide')
      select.id = 'remoteSshSelect'
      select.setAttribute('aria-label', t('Orca 匹配的 SSH 主机', 'Orca-matched SSH host'))
      select.add(
        new Option(
          hosts.length
            ? t('选择 Orca SSH 主机…', 'Select an Orca SSH host…')
            : t('未检测到 Orca SSH 主机（可下方手填别名）', 'No Orca SSH hosts found (enter alias below)'),
          '',
        ),
      )
      for (const h of hosts) select.add(new Option(formatHostLabel(h), h.id))

      const matched =
        hosts.find((h) => cfg.hostId && h.id === cfg.hostId) ||
        hosts.find((h) => cfg.sshAlias && h.name === cfg.sshAlias) ||
        hosts.find((h) => h.connected && h.environmentId) ||
        hosts.find((h) => h.connected) ||
        hosts[0] ||
        null
      if (matched) select.value = matched.id

      const aliasInput = el(null, 'input', 'sc-input sc-wide')
      aliasInput.id = 'remoteSshAlias'
      aliasInput.type = 'text'
      aliasInput.spellcheck = false
      aliasInput.autocomplete = 'off'
      aliasInput.placeholder = t('例如 ~/.ssh/config 中的 Host 别名', 'Host alias in ~/.ssh/config')
      aliasInput.setAttribute('aria-label', t('SSH 主机别名', 'SSH host alias'))
      aliasInput.value = cfg.sshAlias || matched?.name || ''

      const currentTarget = () => {
        const chosen = hosts.find((h) => h.id === select.value) || null
        return {
          hostId: chosen?.id || '',
          hostName: chosen?.name || aliasInput.value.trim(),
          sshAlias: aliasInput.value.trim() || chosen?.name || '',
          environmentId: chosen?.environmentId || '',
        }
      }

      const routeChatBtn = actionButton(t('用于对话与解释', 'Use for Chat & Explain'), () => {
        const target = currentTarget()
        dialog?.close()
        openChat(target.environmentId || undefined)
      })
      const syncRouteBtn = () => {
        const chosen = hosts.find((h) => h.id === select.value)
        routeChatBtn.hidden = !chosen?.environmentId
      }

      select.onchange = () => {
        const chosen = hosts.find((h) => h.id === select.value)
        if (chosen) aliasInput.value = chosen.name
        syncRouteBtn()
      }
      syncRouteBtn()

      row(
        hostCard,
        t('Orca 匹配的 SSH 主机', 'Orca-matched SSH host'),
        t(
          '自动同步当前在 Orca 中配置的 SSH 目标，优先显示已配对且在线的主机。',
          'Discovered dynamically from Orca’s configured SSH targets, with connected paired hosts first.',
        ),
        select,
      )

      row(
        hostCard,
        t('SSH 主机别名', 'SSH host alias'),
        t(
          '默认与所选 Orca SSH 名称一致；若与 ~/.ssh/config 的 Host 别名不同可手动修改。',
          'Defaults to the selected Orca SSH name; edit if your ~/.ssh/config Host alias differs.',
        ),
        aliasInput,
      )

      const runBridge = async (op, extra = {}, busyText = '') => {
        status.textContent = busyText
        for (const btn of content.querySelectorAll('button, input, select')) btn.disabled = true
        try {
          const next = await call(op, extra)
          status.textContent = ''
          paint(next)
          if (op === 'bridgeStart' && next.status === 'online')
            report?.(
              t(
                `已连接远程 SSH：${next.activeHost || next.activeAlias}`,
                `Connected remote SSH: ${next.activeHost || next.activeAlias}`,
              ),
            )
          else if (op === 'bridgeSyncSkill')
            report?.(t('已同步远程 zotero-local 技能。', 'Synced remote zotero-local skill.'))
          else if (op === 'bridgeRemoveRemoteSkill')
            report?.(t('已移除远程 zotero-local 技能目录。', 'Removed remote zotero-local skill directories.'))
          else if (op === 'bridgeInstallLocalSkill')
            report?.(t('已安装/更新本机 zotero-local 技能。', 'Installed/updated local zotero-local skill.'))
          else if (op === 'bridgeUninstallLocalSkill')
            report?.(
              t(
                '已移除本机 zotero-local 技能目录与 bridge-entry.txt。',
                'Removed local zotero-local skill directories and bridge-entry.txt.',
              ),
            )
        } catch (e) {
          status.textContent = e.message
          paint(data)
        }
      }

      const autoBox = el(null, 'input', 'sc-check')
      autoBox.id = 'remoteAutoConnect'
      autoBox.type = 'checkbox'
      autoBox.checked = cfg.autoConnect === true
      autoBox.disabled = !bridgeEnabled
      autoBox.setAttribute('aria-label', t('启动时自动连接所选 SSH 主机', 'Auto-connect selected SSH host'))
      autoBox.onchange = () =>
        runBridge('bridgeSave', {
          config: { ...currentTarget(), autoConnect: autoBox.checked },
          confirm: true,
        })
      row(
        hostCard,
        t('启动 Orca 时自动连接', 'Auto-connect on startup'),
        t(
          '若已启用远程 SSH 且所选主机在 Orca 中在线，启动 Orca 或打开插件时自动建立并保持连接（无需手动打开 Zotero 面板）。',
          'Automatically connect and keep the bridge online when Orca starts and the selected SSH host is connected (no need to open the Zotero panel).',
        ),
        autoBox,
      )

      const actions = el(null, 'div', '')
      if (state === 'online' || state === 'connecting') {
        const stopBtn = actionButton(t('断开连接', 'Disconnect'), () =>
          runBridge('bridgeStop', {}, t('正在断开远程 SSH…', 'Disconnecting remote SSH…')),
        )
        actions.append(stopBtn)
      } else {
        const startBtn = actionButton(t('连接并同步技能', 'Connect & sync skill'), () =>
          runBridge(
            'bridgeStart',
            { ...currentTarget(), syncSkill: true, confirm: true },
            t('正在同步远程技能并建立 SSH 桥接…', 'Syncing remote skill and connecting over SSH…'),
          ),
        )
        startBtn.classList.add('accent')
        startBtn.disabled = !bridgeEnabled
        actions.append(startBtn)
      }
      const syncBtn = actionButton(t('同步远程技能', 'Sync remote skill'), () =>
        runBridge(
          'bridgeSyncSkill',
          { ...currentTarget(), confirm: true },
          t('正在向远程主机同步 zotero-local 技能…', 'Syncing zotero-local skill to remote host…'),
        ),
      )
      syncBtn.disabled = !bridgeEnabled
      const removeRemoteBtn = actionButton(t('移除远程技能', 'Remove remote skill'), () =>
        runBridge(
          'bridgeRemoveRemoteSkill',
          { ...currentTarget(), confirm: true },
          t('正在从远程主机移除 zotero-local 技能目录…', 'Removing zotero-local skill directories from remote host…'),
        ),
      )
      removeRemoteBtn.id = 'removeRemoteSkillBtn'
      removeRemoteBtn.classList.add('is-danger', 'sc-push-right')
      removeRemoteBtn.disabled = !bridgeEnabled
      actions.append(syncBtn, routeChatBtn, removeRemoteBtn)

      const skillDirs = [
        '~/.agents/skills/zotero-local',
        '~/.claude/skills/zotero-local',
        '~/.codex/skills/zotero-local',
        '~/.gemini/config/skills/zotero-local',
        '~/.gemini/antigravity/skills/zotero-local',
      ]

      stackBlock(hostCard, {
        title: t('连接与远程技能', 'Connection & remote skill'),
        badge: cfg.installedPaths?.length
          ? { text: t(`已同步 ${cfg.installedPaths.length} 个目录`, `Synced ${cfg.installedPaths.length} dir(s)`), tone: 'ok' }
          : { text: t('未同步', 'Not synced') },
        description: t(
          '将 SKILL.md 与 zotero.py 同步到远程主机，可随时点「移除远程技能」完全清理。',
          'Syncs SKILL.md and zotero.py to the remote host. Click Remove remote skill at any time to undo all writes.',
        ),
        pathsLead: t(
          '写入路径（除 ~/.agents 外，其余仅在对应目录已存在时写入）：',
          'Target directories (others written only if their parent folder exists):',
        ),
        paths: skillDirs,
        actions,
      })

      const localCard = el(content, 'div', 'sc-card')
      const localInstalled = data.localSkill?.installed === true
      const localRemovable = localInstalled || data.localSkill?.hasEntry === true
      const localBtn = actionButton(
        localInstalled ? t('更新本机技能', 'Update local skill') : t('安装本机技能', 'Install local skill'),
        () =>
          runBridge(
            'bridgeInstallLocalSkill',
            { confirm: true },
            t('正在安装本机 zotero-local 技能…', 'Installing local zotero-local skill…'),
          ),
      )
      localBtn.id = 'installLocalSkillBtn'
      const removeLocalBtn = actionButton(t('移除本机技能', 'Remove local skill'), () =>
        runBridge(
          'bridgeUninstallLocalSkill',
          { confirm: true },
          t('正在移除本机 zotero-local 技能…', 'Removing local zotero-local skill…'),
        ),
      )
      removeLocalBtn.id = 'removeLocalSkillBtn'
      removeLocalBtn.classList.add('is-danger', 'sc-push-right')
      removeLocalBtn.disabled = !localRemovable
      const localControls = el(null, 'div', '')
      localControls.append(localBtn, removeLocalBtn)

      stackBlock(localCard, {
        title: t('本机 Agent 技能', 'Local agent skill'),
        badge: localInstalled
          ? { text: t('已安装', 'Installed'), tone: 'ok' }
          : { text: t('未安装', 'Not installed') },
        description: t(
          '为本机对话安装 zotero-local 技能并写入桥接入口；点「移除本机技能」可全部清理。',
          'Installs zotero-local for local agent chats and registers the bridge entry. Click Remove local skill to completely undo these writes.',
        ),
        pathsLead: t(
          '写入路径（其余 Agent 目录仅在已存在时写入）：',
          'Target paths (other agent folders written only if they exist):',
        ),
        paths: [...skillDirs, '~/.orca-zotero/bridge-entry.txt'],
        actions: localControls,
      })
    }

    async function load() {
      status.textContent = t('正在读取 Orca SSH 主机…', 'Loading Orca SSH hosts…')
      try {
        const lang = t('zh-CN', 'en')
        const [data, permRes] = await Promise.all([
          call('bridgeStatus'),
          call('permissions', { lang }).catch(() => null),
        ])
        if (!pane.isConnected) return
        if (permRes?.permissions) perms = permRes.permissions
        status.textContent = ''
        note.after(status)
        paint(data)
      } catch (e) {
        if (pane.isConnected) status.textContent = e.message
      }
    }

    await load()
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

  function renderLabs(pane) {
    el(
      pane,
      'p',
      'sc-note',
      t(
        '实验性功能默认关闭，可随时一键开启或关闭；关闭后完全隐藏入口，不影响常规阅读与检索体验。',
        'Experimental features are off by default and can be toggled with one click at any time.',
      ),
    )
    const card = el(pane, 'div', 'sc-card')
    const toggle = el(null, 'input', 'sc-check')
    toggle.id = 'experimentalGraphToggle'
    toggle.type = 'checkbox'
    toggle.checked = Boolean(getExperimentalGraph?.())
    toggle.setAttribute('aria-label', t('启用论文知识图谱（实验性）', 'Enable Paper Knowledge Graph (Experimental)'))
    const openBtn = actionButton(t('打开当前分类图谱', 'Open Graph'), () => {
      dialog?.close()
      openGraph?.()
    })
    openBtn.classList.add('accent')
    openBtn.hidden = !toggle.checked
    toggle.onchange = () => {
      const enabled = toggle.checked
      setExperimentalGraph?.(enabled)
      openBtn.hidden = !enabled
      report?.(
        enabled
          ? t('已开启实验功能：论文知识图谱。', 'Enabled experimental Paper Knowledge Graph.')
          : t('已关闭论文知识图谱。', 'Disabled Paper Knowledge Graph.'),
      )
    }
    const ctrl = el(null, 'div', 'sc-inline')
    ctrl.append(openBtn, toggle)
    row(
      card,
      t('论文知识图谱（实验性）', 'Paper Knowledge Graph (Experimental)'),
      t(
        '开启后在顶栏显示「知识图谱」按钮：离线展示当前分类/文库的 Related、共同标签、共同作者与分类关联图谱，支持一键按文件夹 / 按标签 / 按年份分簇分类与筛选；并支持一键用直连 API 或交给 Orca 对话中的 GPT / Agent（经 zotero-local 技能）深度分析研究脉络、主题聚类与缺失论文。',
        'Shows a “Knowledge Graph” button in the top bar: instant offline graph with one-click By Folder / By Tag / By Year clustering and legend filters, plus one-click AI lineage analysis via Direct API or your Orca GPT/agent chat via zotero-local.',
      ),
      ctrl,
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
      else if (id === 'remote') {
        await renderRemote(pane)
        if (token !== shown) return
      } else if (id === 'colors') renderColors(pane)
      else if (id === 'headless') renderHeadless(pane)
      else if (id === 'labs') renderLabs(pane)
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
