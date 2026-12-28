import { t } from '../shared/locale.mjs'

const $ = (s) => document.querySelector(s)

export function createHeadlessUI({ call, report, onReconnected }) {
  const pill = $('#headlessPill')
  const banner = $('#headlessBanner')
  const pop = $('#headlessMenu')
  let state = null
  let busy = false

  function renderPill() {
    if (!pill) return
    const running = state?.mode === 'headless' && state?.managed
    pill.hidden = !running
    if (!running) {
      if (pop?.matches(':popover-open')) pop.hidePopover()
      return
    }
    const label = pill.querySelector('span')
    if (label) label.textContent = t('后台运行', 'Headless')
    pill.title = state.hasSavedAuth
      ? t('Zotero 无界面后台运行中（已记住写入授权）', 'Zotero running headless (write auth saved)')
      : t('Zotero 无界面后台运行中（只读，写入需切桌面授权）', 'Zotero running headless (read-only until desktop auth)')
    pill.setAttribute('aria-label', pill.title)
  }

  function clearBanner() {
    if (!banner) return
    banner.hidden = true
    banner.replaceChildren()
  }

  function showBanner(kind) {
    if (!banner) return
    banner.replaceChildren()
    const addBtn = (label, fn, accent = false) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      if (accent) btn.className = 'accent'
      btn.disabled = busy
      btn.onclick = fn
      banner.append(btn)
      return btn
    }
    if (kind === 'disconnected') {
      addBtn(
        t('后台无界面启动 Zotero', 'Start Zotero Headless'),
        () => perform('start'),
        true,
      )
      addBtn(t('开启自动后台启动', 'Enable Auto Headless'), () => perform('enableAndStart'))
      addBtn(t('打开桌面版 Zotero', 'Open Zotero Desktop'), () => perform('desktop'))
    } else if (kind === 'needDesktopAuth') {
      addBtn(
        t('切换到桌面界面完成授权', 'Switch to Desktop to Authorize'),
        () => perform('desktop'),
        true,
      )
      addBtn(t('停止后台 Zotero', 'Stop Headless Zotero'), () => perform('stop'))
    } else if (kind === 'apiDisabled') {
      addBtn(
        t('切换到桌面界面开启通讯', 'Switch to Desktop to Enable API'),
        () => perform('desktop'),
        true,
      )
    } else {
      banner.hidden = true
      return
    }
    banner.hidden = false
  }

  async function refreshStatus() {
    try {
      state = await call('headlessStatus')
      renderPill()
      return state
    } catch {
      return state
    }
  }

  async function perform(action) {
    if (busy) return
    busy = true
    renderPill()
    for (const b of banner?.querySelectorAll('button') || []) b.disabled = true
    try {
      if (action === 'enableAndStart') {
        report(t('正在开启自动后台托管并启动 Zotero…', 'Enabling auto-headless and starting Zotero…'))
        await call('headlessSave', { settings: { autoStart: true } })
        state = await call('headlessStart')
        clearBanner()
        renderPill()
        await onReconnected()
        report(t('已无界面后台启动 Zotero 并开启自动启动', 'Started Zotero headless and enabled auto-start'))
      } else if (action === 'start') {
        report(t('正在无界面后台启动 Zotero…', 'Starting Zotero in headless mode…'))
        state = await call('headlessStart')
        clearBanner()
        renderPill()
        await onReconnected()
        report(t('Zotero 已在后台无界面运行', 'Zotero is running headless'))
      } else if (action === 'stop') {
        report(t('正在停止后台 Zotero…', 'Stopping headless Zotero…'))
        state = await call('headlessStop')
        renderPill()
        showBanner('disconnected')
        report(t('已停止后台 Zotero，现在可直接打开桌面端', 'Stopped headless Zotero'))
      } else if (action === 'desktop') {
        report(t('正在安全关闭后台并切换到 Zotero 桌面界面…', 'Switching to Zotero Desktop…'))
        state = await call('headlessSwitchDesktop')
        clearBanner()
        renderPill()
        await onReconnected()
        report(t('已切换到 Zotero 桌面界面', 'Switched to Zotero Desktop'))
      }
    } catch (e) {
      report(e.message)
      await refreshStatus()
      if (e.message.includes('未开启本地通讯')) showBanner('apiDisabled')
    } finally {
      busy = false
      renderPill()
      for (const b of banner?.querySelectorAll('button') || []) b.disabled = false
    }
  }

  function renderPopover() {
    if (!pop) return
    pop.replaceChildren()
    const info = document.createElement('div')
    info.className = 'headless-pop-info'
    const title = document.createElement('strong')
    title.textContent = t(
      `Zotero 后台无界面运行中${state?.pid ? ` (PID ${state.pid})` : ''}`,
      `Zotero running headless${state?.pid ? ` (PID ${state.pid})` : ''}`,
    )
    const sub = document.createElement('small')
    sub.textContent = state?.hasSavedAuth
      ? t(
          '已记住长期写入授权，可直接标注、加笔记与导入。',
          'Persistent write authorization saved. Annotations and imports work directly.',
        )
      : t(
          '当前未保存长期写入授权：浏览/阅读/AI 正常；首次写入前请先切换桌面界面并点「始终允许」。',
          'No saved write token yet: reading & AI work; switch to desktop once and pick Always Allow to write.',
        )
    info.append(title, sub)
    pop.append(info)

    const addItem = (label, fn, danger = false) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      if (danger) btn.className = 'deleteMark'
      btn.disabled = busy
      btn.onclick = () => {
        pop.hidePopover()
        fn()
      }
      pop.append(btn)
    }
    addItem(t('切换到 Zotero 桌面界面', 'Switch to Zotero Desktop'), () => perform('desktop'))
    addItem(t('停止后台 Zotero', 'Stop Headless Zotero'), () => perform('stop'), true)
    pop.append(document.createElement('hr'))
    addItem(t('后台托管设置…', 'Headless Settings…'), () => openDialog())
  }

  if (pill && pop) {
    pill.onclick = () => {
      if (pop.matches(':popover-open')) {
        pop.hidePopover()
        return
      }
      renderPopover()
      pop.showPopover()
      const r = pill.getBoundingClientRect()
      pop.style.left = Math.max(6, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 6)) + 'px'
      pop.style.top = Math.min(innerHeight - pop.offsetHeight - 6, r.bottom + 4) + 'px'
    }
  }

  async function openDialog() {
    document.getElementById('headlessDialog')?.remove()
    await refreshStatus()
    const dialog = document.createElement('dialog')
    dialog.id = 'headlessDialog'
    const form = document.createElement('form')

    const h3 = document.createElement('h3')
    h3.textContent = t('Zotero 后台托管（--headless）', 'Zotero Headless Management')

    const statusLine = document.createElement('div')
    statusLine.className = 'headless-status-card'
    const dot = document.createElement('span')
    dot.className = 'headless-dot ' + (state?.mode || 'stopped')
    const statusText = document.createElement('span')
    const modeLabel =
      state?.mode === 'headless'
        ? t('无界面后台运行中（由本插件托管）', 'Running headless (managed by plugin)')
        : state?.mode === 'external'
          ? t('已连接桌面版 Zotero（外部运行）', 'Connected to Zotero Desktop')
          : t('Zotero 当前未运行', 'Zotero is not running')
    statusText.textContent = modeLabel
    statusLine.append(dot, statusText)

    const quickRow = document.createElement('div')
    quickRow.className = 'headless-quick-actions'
    const makeAction = (id, label, fn, accent = false, danger = false) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.id = id
      b.textContent = label
      if (accent) b.className = 'accent'
      if (danger) b.className = 'deleteMark'
      b.onclick = async () => {
        dialog.close()
        await fn()
      }
      quickRow.append(b)
    }
    if (state?.mode === 'headless') {
      makeAction('headlessSwitchBtn', t('切换到桌面界面', 'Switch to Desktop'), () => perform('desktop'), true)
      makeAction('headlessStopBtn', t('停止后台 Zotero', 'Stop Headless'), () => perform('stop'), false, true)
    } else if (state?.mode === 'stopped') {
      makeAction('headlessStartBtn', t('后台无界面启动 Zotero', 'Start Headless'), () => perform('start'), true)
      makeAction('headlessDesktopBtn', t('打开桌面版 Zotero', 'Open Desktop'), () => perform('desktop'))
    }

    const autoLabel = document.createElement('label')
    autoLabel.className = 'autoLabel'
    const autoCheck = document.createElement('input')
    autoCheck.type = 'checkbox'
    autoCheck.id = 'headlessAutoStart'
    autoCheck.checked = Boolean(state?.autoStart)
    autoLabel.append(
      autoCheck,
      document.createTextNode(
        t(
          ' 启动 Orca 时若未检测到 Zotero，自动以无界面后台（--headless）启动',
          ' Auto-start Zotero in --headless mode on Orca startup when not running',
        ),
      ),
    )

    const pathLabel = document.createElement('label')
    pathLabel.textContent = t('Zotero 可执行文件路径（留空则自动检测）', 'Zotero executable path (blank = auto-detect)')
    const pathInput = document.createElement('input')
    pathInput.type = 'text'
    pathInput.id = 'headlessExecPath'
    pathInput.value = state?.executablePath || ''
    pathInput.placeholder =
      state?.executable || t('例如 C:\\Program Files\\Zotero\\zotero.exe', 'e.g. /Applications/Zotero.app/Contents/MacOS/zotero')
    pathLabel.append(pathInput)

    const note = document.createElement('p')
    note.textContent = t(
      '仅管理本插件启动的后台进程，不会关闭你手动打开的桌面版 Zotero；退出 Orca 时会自动释放后台进程。若需在无界面模式下写入标注/笔记/导入，请先切到桌面界面在 Zotero 弹窗选一次「始终允许」。',
      'Only manages the headless process started by this plugin and cleans it up when Orca closes. To write annotations or imports in headless mode, switch to desktop once and choose Always Allow in Zotero.',
    )

    const authRow = document.createElement('div')
    authRow.className = 'headless-auth-row'
    if (state?.hasSavedAuth) {
      const clearAuth = document.createElement('button')
      clearAuth.type = 'button'
      clearAuth.id = 'headlessClearAuth'
      clearAuth.textContent = t('清除已记住的本地写入令牌', 'Clear saved write token')
      clearAuth.onclick = async () => {
        clearAuth.disabled = true
        try {
          state = await call('headlessClearAuth', { server: state.serverId })
          renderPill()
          clearAuth.remove()
          report(t('已清除本地缓存的写入令牌', 'Cleared saved write token'))
        } catch (e) {
          errLine.textContent = e.message
          clearAuth.disabled = false
        }
      }
      authRow.append(clearAuth)
    }

    const errLine = document.createElement('p')
    errLine.id = 'headlessDialogStatus'
    errLine.setAttribute('role', 'status')

    const footer = document.createElement('footer')
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = t('取消', 'Cancel')
    cancel.onclick = () => dialog.close()
    const save = document.createElement('button')
    save.type = 'submit'
    save.id = 'saveHeadlessSettings'
    save.className = 'accent'
    save.textContent = t('保存', 'Save')
    footer.append(cancel, save)

    form.append(h3, statusLine)
    if (quickRow.children.length) form.append(quickRow)
    form.append(autoLabel, pathLabel, note)
    if (authRow.children.length) form.append(authRow)
    form.append(errLine, footer)
    dialog.append(form)

    form.onsubmit = async (e) => {
      e.preventDefault()
      save.disabled = cancel.disabled = true
      errLine.textContent = ''
      try {
        state = await call('headlessSave', {
          settings: { autoStart: autoCheck.checked, executablePath: pathInput.value.trim() },
        })
        renderPill()
        dialog.close()
        report(t('已保存 Zotero 后台托管设置', 'Saved Zotero headless settings'))
      } catch (err) {
        errLine.textContent = err.message
      } finally {
        save.disabled = cancel.disabled = false
      }
    }
    dialog.onclose = () => dialog.remove()
    document.body.append(dialog)
    dialog.showModal()
  }

  document.addEventListener('languagechange', renderPill)

  return {
    refreshStatus,
    openDialog,
    showBanner,
    clearBanner,
    perform,
    getState: () => state,
  }
}
