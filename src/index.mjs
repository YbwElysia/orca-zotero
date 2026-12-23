// Plugin worker entrypoint: wires Zotero Local API, AI reading/translation,
// remote SSH bridge, headless Zotero management, and plugin permissions.
import { client } from './zotero/client.mjs'
import { styleSettings, saveStyleSettings } from './zotero/style.mjs'
import { createHeadlessManager, createAuthStore } from './zotero/headless.mjs'
import { listSshHosts, readingBridge } from './ai/reading.mjs'
import { importChat } from './ai/import-chat.mjs'
import { createBridgeController } from './ssh/control.mjs'
import { uploadCaptureOverSsh } from './ssh/ssh.mjs'
import { access } from './config/permissions.mjs'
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

  orca.panels.handle('zotero', async (q, caller) => {
    try {
      const permission = await access(q, caller)
      if (permission !== undefined) return permission
      if (q.op === 'importChat') return await importChat(q, caller)
      if (q.op === 'styleSettings') return await styleSettings()
      if (q.op === 'saveStyleSettings') return await saveStyleSettings(q)
      if (q.op?.startsWith('bridge')) return await bridge.handle(q, caller)
      if (q.op === 'headlessStatus') return await headless.status()
      if (q.op === 'headlessSave') {
        await headless.saveSettings(q.settings)
        return await headless.status()
      }
      if (q.op === 'headlessStart') return await headless.startHeadless()
      if (q.op === 'headlessStop') return await headless.stopHeadless()
      if (q.op === 'headlessSwitchDesktop') return await headless.switchToDesktop()
      if (q.op === 'headlessClearAuth') {
        await authStore.clear(q.server || undefined)
        return await headless.status()
      }
      if (q.op === 'columns' || q.op === 'saveColumns') return await viewSettings(q)
      if (q.op === 'mark') {
        const { palette, tag } = await styleSettings()
        q = {
          ...q,
          colorName: tag ? palette.find((c) => c.color === q.color?.toLowerCase())?.name : undefined,
        }
      }
      if (q.op === 'connect') {
        const connected = await dispatch(q, caller)
        void bridge.maybeAutoConnect()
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
  return () => cleanupHeadless()
}
