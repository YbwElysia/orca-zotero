// Plugin worker entrypoint: wires Zotero Local API, AI reading/translation,
// remote SSH bridge, headless Zotero management, and plugin permissions.
import { client } from './zotero/client.mjs'
import { styleSettings, saveStyleSettings } from './zotero/style.mjs'
import { createHeadlessManager, createAuthStore } from './zotero/headless.mjs'
import {
  analyzeGraphWithApi,
  buildAgentGraphPrompt,
  buildLocalGraph,
  clearAiGraph,
  graphScopeKey,
  loadAiGraph,
  saveAiGraph,
} from './zotero/graph.mjs'
import { listSshHosts, preferences as readingPrefs, readingBridge } from './ai/reading.mjs'
import { apiConfig } from './ai/api-translate.mjs'
import { importChat } from './ai/import-chat.mjs'
import { createBridgeController } from './ssh/control.mjs'
import { uploadCaptureOverSsh } from './ssh/ssh.mjs'
import { access, requireAllowed } from './config/permissions.mjs'
import { viewSettings } from './config/view-settings.mjs'

export default function activate(orca) {
  let activeWrites = 0
  const authStore = createAuthStore()
  const headless = createHeadlessManager({
    authStore,
    activeWrites: () => activeWrites,
  })
  const cleanupHeadless = () => headless.disposeSync()
  process.once('exit', cleanupHeadless)
  process.once('SIGTERM', cleanupHeadless)
  process.once('SIGINT', cleanupHeadless)

  const bridge = createBridgeController({ listHosts: listSshHosts })
  bridge.ensureLocalEntry()

  const ac = new AbortController()
  let bootTimer = null
  let retryTimer = null
  let pollTimer = null

  async function syncStatusBar() {
    if (ac.signal.aborted || !orca.host?.has?.('statusBar.update')) return
    try {
      const [hs, bs, remoteOn, prefs] = await Promise.all([
        headless.status().catch(() => null),
        bridge.handle({ op: 'bridgeStatus', includeHosts: false }).catch(() => null),
        requireAllowed(['remoteBridge'], 'en').then(
          () => true,
          () => false,
        ),
        viewSettings({ op: 'columns' }).catch(() => ({ lang: 'zh-CN' })),
      ])
      if (ac.signal.aborted) return
      const en = prefs?.lang === 'en'
      const L = (zh, eng) => (en ? eng : zh)
      const zoteroUp = Boolean(hs?.apiReachable)
      const headlessMode = hs?.mode === 'headless'
      const sshOnline = bs?.status === 'online'
      const sshFailed = remoteOn && bs?.config?.autoConnect && bs?.status === 'failed'
      const active = zoteroUp || hs?.autoStart || remoteOn || sshOnline

      if (!active) {
        await orca.host.call('statusBar.update', { id: 'zotero-status', visible: false })
        return
      }

      let text = 'Zotero'
      let tone = 'neutral'
      if (sshOnline) {
        text = headlessMode ? L('Zotero 后台 · SSH', 'Zotero Headless · SSH') : 'Zotero · SSH'
        tone = 'success'
      } else if (sshFailed) {
        text = L('Zotero · SSH 异常', 'Zotero · SSH Error')
        tone = 'warning'
      } else if (headlessMode) {
        text = L('Zotero 后台', 'Zotero Headless')
        tone = zoteroUp ? 'success' : 'neutral'
      } else if (!zoteroUp) {
        text = L('Zotero 未连接', 'Zotero Offline')
        tone = 'neutral'
      }

      const parts = [
        headlessMode
          ? L('Zotero 无界面后台运行中', 'Zotero running headless')
          : zoteroUp
            ? L('已连接 Zotero 桌面版', 'Connected to Zotero Desktop')
            : L('Zotero 未连接', 'Zotero offline'),
      ]
      if (sshOnline) {
        const host = bs.activeHost || bs.activeAlias
        parts.push(L(`远程 SSH 已连接 (${host})`, `Remote SSH online (${host})`))
      } else if (sshFailed) {
        parts.push(L(`远程 SSH 失败：${bs.error || '请检查远程 SSH 设置'}`, `Remote SSH failed: ${bs.error || 'check Remote SSH settings'}`))
      } else if (remoteOn && bs?.config?.sshAlias) {
        parts.push(L(`远程 SSH 未连接 (${bs.config.sshAlias})`, `Remote SSH offline (${bs.config.sshAlias})`))
      }

      await orca.host.call('statusBar.update', {
        id: 'zotero-status',
        visible: true,
        text,
        tone,
        tooltip: parts.join(' · ').slice(0, 256),
      })
    } catch {}
  }

  async function bootstrapBackground(signal) {
    if (signal.aborted) return
    const autoHeadless = async () => {
      const hs = await headless.status()
      if (!signal.aborted && hs?.autoStart && hs.mode === 'stopped' && !hs.apiDisabled) {
        await headless.startHeadless()
      }
    }
    await Promise.allSettled([autoHeadless(), bridge.maybeAutoConnect(signal)])
    await syncStatusBar()
  }

  bootTimer = setTimeout(() => {
    if (!ac.signal.aborted) void bootstrapBackground(ac.signal)
  }, 300)
  bootTimer.unref?.()

  retryTimer = setTimeout(() => {
    if (ac.signal.aborted) return
    void bridge.maybeAutoConnect(ac.signal).finally(() => syncStatusBar())
  }, 6000)
  retryTimer.unref?.()

  pollTimer = setInterval(() => {
    if (ac.signal.aborted) return
    void bridge.maybeAutoConnect(ac.signal).finally(() => syncStatusBar())
  }, 30000)
  pollTimer.unref?.()

  const dispatch = client(fetch, {
    authStore,
    isHeadless: () => headless.isManagedRunning(),
    onWriteChange: (delta) => {
      activeWrites = Math.max(0, activeWrites + delta)
    },
  })

  const reading = readingBridge({
    uploadRemoteCapture: async (envId, base64Png, signal) => {
      const alias = await bridge.resolveSshAliasForEnvironment(envId, signal)
      if (!alias)
        throw Error('未找到与该远程环境匹配的 SSH 主机，请在「设置 → 远程 SSH」选择对应 SSH 主机。')
      return uploadCaptureOverSsh(alias, base64Png, { signal })
    },
  })

  const apiStore = apiConfig()
  const readPrefs = readingPrefs()

  async function loadGraphPayload(q, caller) {
    const lib = q.lib || 'users/0'
    const collection = typeof q.collection === 'string' ? q.collection : ''
    const descendants = Array.isArray(q.descendants) ? q.descendants : []
    const scope = graphScopeKey(lib, collection)
    const [{ items }, cols, ai, apiView, rp] = await Promise.all([
      dispatch({ op: 'graphItems', lib, collection, descendants, limit: q.limit || 120 }, caller),
      dispatch({ op: 'collections', lib }, caller).catch(() => []),
      loadAiGraph(scope),
      apiStore.view().catch(() => ({ baseUrl: '', hasKey: false })),
      readPrefs.load().catch(() => null),
    ])
    const { nodes, edges } = buildLocalGraph(items, cols)
    const colName = collection ? cols.find((c) => c.key === collection)?.name || collection : ''
    const scopeName = q.scopeName || colName || (lib === 'users/0' ? '我的文库' : lib)
    const apiModel = rp?.translate?.agent === 'api' ? rp.translate.model : ''
    return {
      scope,
      scopeName,
      nodes,
      edges,
      ai,
      hasApi: Boolean(apiView.baseUrl && apiView.hasKey && apiModel),
      apiModel,
    }
  }

  orca.panels.handle('zotero', async (q, caller) => {
    try {
      const permission = await access(q, caller)
      if (permission !== undefined) {
        if (q.op === 'savePermissions') void syncStatusBar()
        return permission
      }
      if (q.op === 'importChat') return await importChat(q, caller)
      if (q.op === 'styleSettings') return await styleSettings()
      if (q.op === 'saveStyleSettings') return await saveStyleSettings(q)
      if (q.op?.startsWith('bridge')) {
        const res = await bridge.handle(q, caller)
        if (q.op !== 'bridgeStatus') void syncStatusBar()
        return res
      }
      if (q.op === 'headlessStatus') return await headless.status()
      if (q.op === 'headlessSave') {
        await headless.saveSettings(q.settings)
        const st = await headless.status()
        void syncStatusBar()
        return st
      }
      if (q.op === 'headlessStart') {
        const st = await headless.startHeadless()
        void syncStatusBar()
        return st
      }
      if (q.op === 'headlessStop') {
        const st = await headless.stopHeadless()
        void syncStatusBar()
        return st
      }
      if (q.op === 'headlessSwitchDesktop') {
        const st = await headless.switchToDesktop()
        void syncStatusBar()
        return st
      }
      if (q.op === 'headlessClearAuth') {
        await authStore.clear(q.server || undefined)
        return await headless.status()
      }
      if (q.op === 'columns' || q.op === 'saveColumns') {
        const res = await viewSettings(q)
        if (q.op === 'saveColumns') void syncStatusBar()
        return res
      }
      if (q.op === 'mark') {
        const { palette, tag } = await styleSettings()
        q = {
          ...q,
          colorName: tag ? palette.find((c) => c.color === q.color?.toLowerCase())?.name : undefined,
        }
      }
      if (q.op === 'graphData') return await loadGraphPayload(q, caller)
      if (q.op === 'graphClearAi') {
        const scope = graphScopeKey(q.lib || 'users/0', q.collection || '')
        return await clearAiGraph(scope)
      }
      if (q.op === 'graphAnalyze') {
        if (q.confirm !== true) throw Error('请在知识图谱中确认启动 AI 分析')
        const payload = await loadGraphPayload(q, caller)
        const [api, rp] = await Promise.all([apiStore.load(), readPrefs.load()])
        const model = rp?.translate?.agent === 'api' ? rp.translate.model : ''
        const ai = await analyzeGraphWithApi({
          nodes: payload.nodes,
          scopeName: payload.scopeName,
          lang: q.lang || 'zh-CN',
          api,
          model,
          signal: caller?.signal,
        })
        await saveAiGraph(
          payload.scope,
          ai,
          payload.nodes.map((n) => n.id),
        )
        return { ...payload, ai }
      }
      if (q.op === 'graphSendToChat') {
        if (q.confirm !== true) throw Error('请在知识图谱中确认发送到 Orca 对话')
        const payload = await loadGraphPayload(q, caller)
        const prompt = buildAgentGraphPrompt({
          lib: q.lib || 'users/0',
          collection: q.collection || '',
          scopeName: payload.scopeName,
          count: payload.nodes.length,
          lang: q.lang || 'zh-CN',
        })
        return await reading({ op: 'readingGraphPrompt', prompt, confirm: true }, caller)
      }
      if (q.op === 'connect') {
        const connected = await dispatch(q, caller)
        void bridge.maybeAutoConnect().finally(() => syncStatusBar())
        return connected
      }
      return q.op?.startsWith('reading') ? await reading(q, caller) : await dispatch(q, caller)
    } catch (e) {
      return {
        error:
          e.message === 'fetch failed'
            ? '未连接 Zotero。请启动桌面端，在设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」，然后点击刷新。'
            : e.message,
      }
    }
  })
  return () => {
    ac.abort()
    clearTimeout(bootTimer)
    clearTimeout(retryTimer)
    clearInterval(pollTimer)
    cleanupHeadless()
  }
}
