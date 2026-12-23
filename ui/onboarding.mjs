import { t } from './locale.mjs'

const $ = (s) => document.querySelector(s)

function librarySteps() {
  return [
    {
      targets: ['#refresh'],
      title: t('连接本地 Zotero 10', 'Connect Zotero 10'),
      body: t(
        '在 Zotero「设置 → 高级」勾选「允许此计算机上的其他应用程序与 Zotero 通讯」，再点这里同步；也可以在「设置 → Zotero 后台托管」开启无界面自动启动，免去手动打开 Zotero。',
        'Enable “Allow other applications on this computer to communicate with Zotero” in Zotero Settings → Advanced, then sync here — or enable auto --headless startup under Settings → Zotero Headless.',
      ),
    },
    {
      targets: ['[data-menu="settings"]'],
      title: t('绑定 AI 对话、配色与权限', 'Bind AI Chat, Colors & Permissions'),
      body: t(
        '在「设置 → 对话」选择本机或 Orca 已配对的远程对话，支持按论文单开专属对话页；也可在设置里自定义标注颜色数量与插件权限。',
        'Open Settings → Chat to bind a local or paired remote Orca chat with per-paper tabs, customize your annotation colors, and manage plugin permissions.',
      ),
    },
    {
      targets: ['#article'],
      title: t('从 AI 对话或本机 PDF 导入', 'Import from AI Chat or Local PDF'),
      body: t(
        '一键从所选 AI 对话最近消息或粘贴文字提取 DOI / arXiv，或选择本机 PDF 核对信息后直接写入个人文库。',
        'Extract DOI/arXiv papers from your selected AI chat or pasted text, or pick a local PDF to confirm and import directly into Zotero.',
      ),
    },
    {
      targets: ['#items tr:first-child', '#itemTable'],
      title: t('引用入聊 & PDF AI 阅读', 'Cite in Chat & AI PDF Reading'),
      body: t(
        '按住 Ctrl 将条目、笔记或选段拖入 Orca 对话框发送引用（或按 Ctrl+C）；双击打开 PDF 可划词 AI 翻译/解释、悬停预览引用，或框选图表截图给 AI 解释。',
        'Ctrl-drag items, notes, or excerpts into Orca chat (or press Ctrl+C). Double-click a PDF for AI translate/explain, citation hover previews, and area screenshot explanations.',
      ),
    },
  ]
}

function readerSteps() {
  return [
    {
      targets: ['#readerPaperChat'],
      title: t('本文单开专属 AI 对话页', 'Dedicated AI Chat for This Paper'),
      body: t(
        '在目标工作区为当前论文单开并复用专属对话页，首轮自动附上摘要与当前页附近正文，不混入当前主对话。',
        'Open and reuse a dedicated chat tab in your target workspace with the paper abstract and nearby page text attached on the first turn.',
      ),
    },
    {
      targets: ['#region'],
      title: t('框选图表 / 公式给 AI 解释', 'Capture Figure or Equation for AI'),
      body: t(
        '点击后在 PDF 上拖选图表、公式或表格区域，直接截取清晰 PNG 发送给本机 AI 对话解释，并可一键存为笔记。',
        'Drag across any figure, equation, or table to send a crisp screenshot straight to your local AI chat and save the answer as a note.',
      ),
    },
    {
      targets: ['#readerColor'],
      title: t('自定义标注颜色 & 划词 AI', 'Custom Colors & Selection AI'),
      body: t(
        '点此切换或自定义任意数量的标注颜色；正文划词即可调用 AI 翻译/解释，按住 Ctrl 还能直接把选段拖入对话。',
        'Pick or customize any number of annotation colors here. Select text to translate or explain with AI, or Ctrl-drag excerpts directly into chat.',
      ),
    },
  ]
}

function findTarget(selectors) {
  for (const selector of selectors) {
    const el = $(selector)
    if (!el) continue
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return { el, rect: r }
  }
  return null
}

function clampSpotlightRect(rect) {
  const pad = 6
  const left = Math.max(4, rect.left - pad)
  const top = Math.max(4, rect.top - pad)
  const maxW = Math.min(innerWidth - left - 4, Math.max(rect.width + pad * 2, 28))
  const width = rect.width > 520 ? Math.min(maxW, 460) : maxW
  const rawH = Math.min(innerHeight - top - 4, Math.max(rect.height + pad * 2, 28))
  const height = rect.height > 180 ? Math.min(rawH, 110) : rawH
  return { left, top, width, height, right: left + width, bottom: top + height }
}

export function createOnboarding() {
  let overlay = null
  let ring = null
  let bubble = null
  let arrow = null
  let activeSteps = []
  let index = 0
  let finishCallback = null
  let lastFocus = null

  function cleanup() {
    window.removeEventListener('resize', place)
    document.removeEventListener('keydown', onKeyDown, true)
    overlay?.remove()
    overlay = ring = bubble = arrow = null
    activeSteps = []
    index = 0
    const restore = lastFocus
    lastFocus = null
    restore?.focus?.({ preventScroll: true })
  }

  function finish() {
    const cb = finishCallback
    finishCallback = null
    cleanup()
    cb?.()
  }

  function onKeyDown(e) {
    if (!overlay) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish()
    } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      if (document.activeElement?.id === 'onboardingSkip' && e.key === 'Enter') return
      if (document.activeElement?.id === 'onboardingPrev' && e.key === 'Enter') return
      e.preventDefault()
      e.stopPropagation()
      if (index + 1 < activeSteps.length) {
        index++
        renderStep()
      } else finish()
    } else if (e.key === 'ArrowLeft') {
      if (index > 0) {
        e.preventDefault()
        e.stopPropagation()
        index--
        renderStep()
      }
    }
  }

  function place() {
    if (!overlay || !activeSteps.length) return
    const step = activeSteps[index]
    const hit = findTarget(step.targets)
    if (!hit) {
      ring.style.display = 'none'
      arrow.hidden = true
      bubble.style.left = Math.max(12, Math.round((innerWidth - bubble.offsetWidth) / 2)) + 'px'
      bubble.style.top = Math.max(12, Math.round((innerHeight - bubble.offsetHeight) / 2)) + 'px'
      return
    }
    const box = clampSpotlightRect(hit.rect)
    ring.style.display = ''
    ring.style.left = Math.round(box.left) + 'px'
    ring.style.top = Math.round(box.top) + 'px'
    ring.style.width = Math.round(box.width) + 'px'
    ring.style.height = Math.round(box.height) + 'px'

    const bw = bubble.offsetWidth
    const bh = bubble.offsetHeight
    const cx = box.left + box.width / 2
    const left = Math.max(10, Math.min(innerWidth - bw - 10, Math.round(cx - bw / 2)))
    const spaceBelow = innerHeight - box.bottom - 14
    const spaceAbove = box.top - 14
    const placeBelow = spaceBelow >= bh || spaceBelow >= spaceAbove
    const top = placeBelow
      ? Math.min(innerHeight - bh - 10, Math.round(box.bottom + 12))
      : Math.max(10, Math.round(box.top - bh - 12))

    bubble.style.left = left + 'px'
    bubble.style.top = top + 'px'
    bubble.dataset.side = placeBelow ? 'below' : 'above'
    arrow.hidden = false
    const arrowLeft = Math.max(16, Math.min(bw - 16, Math.round(cx - left)))
    arrow.style.left = arrowLeft + 'px'
  }

  function renderStep() {
    const step = activeSteps[index]
    const hit = findTarget(step.targets)
    hit?.el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })

    bubble.replaceChildren()
    arrow = document.createElement('div')
    arrow.className = 'onboarding-arrow'
    bubble.append(arrow)

    const head = document.createElement('div')
    head.className = 'onboarding-head'
    const badge = document.createElement('span')
    badge.className = 'onboarding-step'
    badge.textContent = `${index + 1} / ${activeSteps.length}`
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'onboarding-close'
    close.textContent = '×'
    close.setAttribute('aria-label', t('跳过引导', 'Skip tour'))
    close.onclick = finish
    head.append(badge, close)

    const h3 = document.createElement('h3')
    h3.textContent = step.title
    const p = document.createElement('p')
    p.textContent = step.body

    const foot = document.createElement('div')
    foot.className = 'onboarding-actions'
    const skip = document.createElement('button')
    skip.type = 'button'
    skip.id = 'onboardingSkip'
    skip.className = 'onboarding-skip'
    skip.textContent = t('跳过', 'Skip')
    skip.onclick = finish

    const nav = document.createElement('div')
    nav.className = 'onboarding-nav'
    if (index > 0) {
      const prev = document.createElement('button')
      prev.type = 'button'
      prev.id = 'onboardingPrev'
      prev.textContent = t('上一步', 'Back')
      prev.onclick = () => {
        index--
        renderStep()
      }
      nav.append(prev)
    }
    const next = document.createElement('button')
    next.type = 'button'
    next.id = 'onboardingNext'
    next.className = 'accent'
    next.textContent =
      index + 1 < activeSteps.length ? t('下一步', 'Next') : t('开始使用', 'Done')
    next.onclick = () => {
      if (index + 1 < activeSteps.length) {
        index++
        renderStep()
      } else finish()
    }
    nav.append(next)
    foot.append(skip, nav)
    bubble.append(head, h3, p, foot)
    place()
    next.focus({ preventScroll: true })
  }

  function start({ onFinish } = {}) {
    if (overlay) cleanup()
    const inReader = !$('#reader')?.hidden
    const raw = inReader ? readerSteps() : librarySteps()
    const visible = raw.filter((s) => findTarget(s.targets))
    if (!visible.length) {
      onFinish?.()
      return
    }
    lastFocus = document.activeElement
    activeSteps = visible
    index = 0
    finishCallback = onFinish || null

    overlay = document.createElement('div')
    overlay.id = 'onboardingOverlay'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', t('新手指引', 'Getting Started'))

    ring = document.createElement('div')
    ring.className = 'onboarding-ring'
    bubble = document.createElement('div')
    bubble.className = 'onboarding-bubble'

    overlay.append(ring, bubble)
    document.body.append(overlay)
    window.addEventListener('resize', place)
    document.addEventListener('keydown', onKeyDown, true)
    renderStep()
  }

  return {
    start,
    isOpen: () => Boolean(overlay),
    close: finish,
  }
}
