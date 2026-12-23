import { t } from './locale.mjs'

const $ = (s) => document.querySelector(s)
const names = (action) =>
  ({
    translate: t('翻译', 'Translate'),
    explain: t('解释', 'Explain'),
  })[action]
const modes = ['translate', 'explain']
function add(parent, tag, label = '') {
  const el = document.createElement(tag)
  el.textContent = label
  parent.append(el)
  return el
}
function hostOptionLabel(h) {
  if (h.local || h.id === 'local') return t('本机', 'This device')
  const parts = [h.name || h.id]
  if (h.platform) parts.push(h.platform)
  const suffix = h.ssh ? ' (SSH)' : ''
  const offline = h.connected === false ? t(' · 未连接', ' · offline') : ''
  return parts.join(' · ') + suffix + offline
}
export function readingChat(call) {
  const settings = $('#settingsDialog'),
    target = $('#chatTarget'),
    host = $('#chatHost')
  let prefs,
    targets = [],
    loading = 0
  host.onchange = () => openSettings(host.value)
  async function openSettings(requested) {
    const token = ++loading
    if (!settings.open) settings.showModal()
    $('#saveSettings').disabled = true
    $('#settingsStatus').textContent = t('读取 Orca 对话与模型…', 'Loading Orca chats and models…')
    $('#routes').replaceChildren()
    target.replaceChildren()
    try {
      const data = await call('readingPreferences')
      if (token !== loading) return
      const wantedHost = typeof requested === 'string' ? requested : data.host || 'local'
      const catalog = await call('readingTargets', {
        host: wantedHost,
        fallbackLocal: typeof requested !== 'string',
      })
      if (token !== loading) return
      const hosts =
        Array.isArray(catalog.hosts) && catalog.hosts.length
          ? catalog.hosts
          : [{ id: 'local', name: 'local', local: true }]
      host.replaceChildren()
      for (const h of hosts) host.add(new Option(hostOptionLabel(h), h.id))
      const activeHost = catalog.host || (hosts.some((h) => h.id === wantedHost) ? wantedHost : 'local')
      host.value = activeHost
      prefs = data
      $('#paperChat').checked = !!prefs.paperChat
      targets = catalog.targets
      target.add(new Option(t('选择对话…', 'Select a chat…'), ''))
      for (const item of targets) target.add(new Option(item.name, item.id))
      const savedMatchesHost =
        activeHost === (prefs.host || 'local') ||
        hosts.some((h) => h.id === activeHost && h.name === prefs.host)
      target.value = savedMatchesHost && targets.some((item) => item.id === prefs.chat) ? prefs.chat : ''
      const apiInfo = (await call('readingApiGet').catch(() => null)) || { baseUrl: '', hasKey: false }
      if (token !== loading) return
      const jobs = modes.map(async (action) => {
        const group = add($('#routes'), 'fieldset')
        add(group, 'legend', names(action))
        const row = add(group, 'div')
        row.className = 'row'
        const agent = add(row, 'select'),
          provider = add(row, 'select'),
          model = add(group, 'select'),
          instruction = add(group, 'textarea')
        agent.id = action + 'Agent'
        provider.id = action + 'Provider'
        model.id = action + 'Model'
        instruction.id = action + 'Prompt'
        for (const [control, label] of [
          [agent, 'Agent'],
          [provider, t('供应商', 'Provider')],
          [model, t('模型', 'Model')],
          [instruction, t('提示词', 'Prompt')],
        ])
          control.setAttribute('aria-label', t(`${names(action)}${label}`, `${names(action)}: ${label}`))
        let apiBox = null
        if (action === 'translate') {
          apiBox = document.createElement('div')
          apiBox.className = 'api-fields'
          const field = (id, label, type, value, placeholder) => {
            const wrap = add(apiBox, 'label', label)
            const input = add(wrap, 'input')
            input.id = id
            input.type = type
            input.value = value
            input.placeholder = placeholder
            input.autocomplete = 'off'
            input.spellcheck = false
            return input
          }
          field(
            'translateApiUrl',
            t('API 地址（OpenAI 兼容）', 'API base URL (OpenAI-compatible)'),
            'url',
            apiInfo.baseUrl || '',
            'https://api.deepseek.com/v1',
          )
          field(
            'translateApiKey',
            t('API 密钥', 'API key'),
            'password',
            '',
            apiInfo.hasKey ? t('已保存 · 留空则保持不变', 'Saved · leave blank to keep') : 'sk-…',
          )
          field(
            'translateApiModel',
            t('模型名称', 'Model name'),
            'text',
            prefs.translate.agent === 'api' ? prefs.translate.model : '',
            'deepseek-chat',
          )
          add(
            apiBox,
            'small',
            t(
              '密钥只保存在本机 ~/.orca-zotero，直接由插件请求该地址，不经 Orca 转发，也不会发送给页面。',
              'The key stays in ~/.orca-zotero on this device. The plugin calls this endpoint directly, not through Orca, and the page never sees the key.',
            ),
          )
          group.insertBefore(apiBox, instruction)
        }
        instruction.maxLength = 1200
        instruction.value = prefs[action].instruction
        agent.add(new Option(t('跟随所选对话', 'Use the selected chat'), ''))
        const localPi = host.value !== 'local' && action === 'translate'
        if (action === 'translate')
          agent.add(new Option(t('直连 API（最快）', 'Direct API (fastest)'), 'api'))
        if (localPi) agent.add(new Option(t('Pi · 本机直译', 'Pi · Local translation'), 'pi'))
        for (const a of catalog.agents)
          if (!localPi || a.id !== 'pi') agent.add(new Option(a.name, a.id))
        const old =
          savedMatchesHost ||
          (action === 'translate' && ['pi', 'api'].includes(prefs.translate.agent))
            ? prefs[action]
            : { agent: '', model: '' }
        agent.title = 'Orca Agent'
        provider.title = t('供应商', 'Provider')
        model.title = t('模型 ID', 'Model ID')
        if (old.agent && !Array.from(agent.options).some((a) => a.value === old.agent))
          agent.add(new Option(t(`${old.agent}（不可用）`, `${old.agent} (unavailable)`), old.agent))
        agent.value = old.agent
        let revision = 0
        async function refresh() {
          const rev = ++revision,
            source = agent.value,
            direct = action === 'translate' && source === 'api'
          if (apiBox) {
            apiBox.hidden = !direct
            for (const input of apiBox.querySelectorAll('input')) input.required = false
            if (direct) {
              $('#translateApiUrl').required = $('#translateApiModel').required = true
              $('#translateApiKey').required = !apiInfo.hasKey
            }
          }
          provider.hidden = model.hidden = !source || direct
          provider.required = model.required = !!source && !direct
          provider.replaceChildren()
          model.replaceChildren()
          if (!source || direct) return
          model.add(new Option(t('正在读取…', 'Loading…'), ''))
          try {
            const { models } = await call('readingModels', {
              agent: source,
              host: action === 'translate' && source === 'pi' ? 'local' : host.value,
            })
            if (rev !== revision) return
            const vendor = (m) => m.provider || (m.id.includes('/') ? m.id.split('/')[0] : source)
            const vendors = [...new Set(models.map(vendor))]
            for (const id of vendors)
              provider.add(new Option(t(`供应商 · ${id}`, `Provider · ${id}`), id))
            const selected = old.agent === source && models.find((m) => m.id === old.model)
            if (selected) provider.value = vendor(selected)
            provider.onchange = () => {
              model.replaceChildren(
                new Option(
                  models.length
                    ? t('选择具体模型…', 'Select a model…')
                    : t('暂无可用模型', 'No models available'),
                  '',
                ),
              )
              for (const m of models.filter((m) => vendor(m) === provider.value))
                model.add(new Option(m.label === m.id ? m.id : `${m.id} · ${m.label}`, m.id))
              if (selected && vendor(selected) === provider.value) model.value = selected.id
            }
            provider.onchange()
          } catch (e) {
            if (rev === revision) model.replaceChildren(new Option(e.message, ''))
          }
        }
        agent.onchange = refresh
        await refresh()
      })
      await Promise.all(jobs)
      if (token !== loading) return
      $('#settingsStatus').textContent = targets.length
        ? ''
        : t(
            '目标主机没有可用对话，请先在 Orca 打开聊天。',
            'No chats are available on the target host. Open a chat in Orca first.',
          )
      $('#saveSettings').disabled = !targets.length
    } catch (e) {
      if (token === loading)
        $('#settingsStatus').textContent = t(
          `${e.message} 可切换回本机重试。`,
          `${e.message} Try switching back to the local host.`,
        )
    }
  }
  $('#readingSettings').onsubmit = async (e) => {
    e.preventDefault()
    const data = {
      chat: target.value,
      host: host.value,
      paperChat: $('#paperChat').checked,
      autoTranslate: false,
    }
    for (const key of modes)
      data[key] = {
        agent: $('#' + key + 'Agent').value,
        model: $('#' + key + 'Model').value,
        instruction: $('#' + key + 'Prompt').value,
      }
    const direct = data.translate.agent === 'api'
    if (direct) data.translate.model = $('#translateApiModel').value.trim()
    $('#saveSettings').disabled = true
    host.disabled = $('#dismissSettings').disabled = true
    $('#settingsStatus').textContent = t('核对目标…', 'Checking the destination…')
    try {
      if (direct)
        await call('readingApiSave', {
          baseUrl: $('#translateApiUrl').value.trim(),
          apiKey: $('#translateApiKey').value,
          confirm: true,
        })
      prefs = await call('readingSave', { prefs: data })
      settings.close()
      document.dispatchEvent(new CustomEvent('reading-settings', { detail: prefs }))
    } catch (e) {
      $('#settingsStatus').textContent = e.message
    } finally {
      $('#saveSettings').disabled = false
      host.disabled = $('#dismissSettings').disabled = false
    }
  }
  settings.oncancel = (e) => {
    if ($('#dismissSettings').disabled) e.preventDefault()
  }
  $('#dismissSettings').onclick = () => settings.close()
  $('#settingsButton').onclick = () => openSettings()
  return { open: openSettings }
}
