// Static index.html copy only. Dynamic labels and user content belong to their renderers.
const english = new Map(
  Object.entries({
    文库菜单: 'Library menu',
    文件: 'File',
    查看: 'View',
    设置: 'Settings',
    主题: 'Theme',
    帮助: 'Help',
    我的文库: 'My Library',
    '已打开的 PDF': 'Open PDFs',
    已打开的标签页: 'Open tabs',
    对话设置: 'Chat settings',
    刷新文库: 'Refresh library',
    'Zotero 文库目录': 'Zotero library collections',
    新建分类: 'New collection',
    折叠全部分类: 'Collapse all collections',
    切换文库: 'Switch library',
    查找分类: 'Find collections',
    标签树: 'Tag tree',
    '最近阅读 ×': 'Recently Read ×',
    按标签筛选: 'Filter by tag',
    '按标签筛选，回车应用': 'Filter by tag; press Enter to apply',
    显示或隐藏分类: 'Toggle collections',
    导入: 'Import',
    搜索文献: 'Search items',
    '标题、作者、年份': 'Title, author, year',
    '搜索标题、作者、年份': 'Search by title, author or year',
    排序和筛选: 'Sort and filter',
    显示或隐藏条目详情: 'Toggle item details',
    清除标签过滤: 'Clear tag filter',
    排序方式: 'Sort by',
    按标签过滤: 'Filter by tag',
    输入完整标签: 'Enter full tag',
    应用: 'Apply',
    文献条目: 'Library items',
    上一页: 'Previous page',
    下一页: 'Next page',
    返回文献库: 'Back to library',
    查看翻译与解释历史: 'View translations and explanations',
    打开来源: 'Open source',
    更多条目操作: 'More item actions',
    更新详情: 'Refresh details',
    '编辑条目…': 'Edit item…',
    '修改所属分类…': 'Edit collections…',
    '导出 Markdown': 'Export Markdown',
    '导出 BibTeX': 'Export BibTeX',
    '导出 RIS': 'Export RIS',
    条目信息: 'Item info',
    摘要: 'Abstract',
    '0 个附件': '0 attachments',
    添加附件: 'Add attachment',
    '0 个笔记': '0 notes',
    添加子笔记: 'Add child note',
    文库和分类: 'Library and collections',
    修改所属分类: 'Edit collections',
    '0 个标签': '0 tags',
    编辑标签: 'Edit tags',
    '0 个相关': '0 related items',
    'PDF 标注 ·': 'PDF annotations ·',
    条目导航: 'Item navigation',
    附件: 'Attachments',
    笔记: 'Notes',
    标签: 'Tags',
    相关条目: 'Related items',
    'PDF 标注': 'PDF annotations',
    '← 详情': '← Details',
    标注: 'Annotations',
    页码: 'Page number',
    适宽: 'Fit width',
    拖动框选标注区域: 'Drag to capture area for AI explanation',
    框选: 'Capture area',
    全部标注: 'All annotations',
    收起标注: 'Hide annotations',
    '搜索标注、批注和标签': 'Search annotations, comments and tags',
    调整标注栏宽度: 'Resize annotations sidebar',
    '拖动调整标注栏宽度，双击重置': 'Drag to resize sidebar; double-click to reset',
    'PDF 连续阅读': 'Continuous PDF viewer',
    选段操作: 'Excerpt actions',
    高亮: 'Highlight',
    下划线: 'Underline',
    批注: 'Comment',
    翻译: 'Translate',
    解释: 'Explain',
    译文或解释: 'Translation or explanation',
    添加为批注: 'Add as comment',
    复制结果: 'Copy result',
    取消: 'Cancel',
    保存: 'Save',
    关闭: 'Close',
    对话所在主机: 'Chat host',
    本机: 'This device',
    接收选段的对话: 'Destination chat',
    '翻译可选「直连 API」，由插件直接请求你的模型接口，不经 Orca 转发，速度最快。解释走 Orca 对话；在批注卡片上翻译或解释，会直接覆盖该批注的内容。':
      'Translation can use a direct API: the plugin calls your model endpoint without Orca relaying it, which is fastest. Explanations go through an Orca chat. Translating or explaining from an annotation card overwrites that annotation’s comment.',
    '按论文单开独立对话页（同篇复用，首轮附摘要与当前页正文）':
      'Dedicated chat tab per paper (reused with abstract & nearby page context)',
    '开启后，首次解释或发送某篇论文选段时，会在目标项目下为该论文单开专属对话并复用，不混入当前主对话。':
      'When enabled, the first explanation or excerpt for a paper opens and reuses its own chat tab in the target workspace without cluttering your main chat.',
    保存设置: 'Save settings',
    本次阅读结果: 'Reading results',
  }),
)

const attributes = ['title', 'placeholder', 'aria-label', 'aria-description', 'alt']
let bindings

function capture() {
  const entries = []
  const bind = (node, read, write) => {
    const zh = read()
    const translated = english.get(zh?.trim())
    if (translated != null) {
      const en = zh.replace(/\S[\s\S]*\S|\S/, () => translated)
      entries.push({ node, read, write, zh, en, last: zh })
    }
  }
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node; (node = walk.nextNode()); ) {
    if (!node.parentElement?.closest('script, style'))
      bind(
        node,
        () => node.data,
        (v) => {
          node.data = v
        },
      )
  }
  for (const node of document.body.querySelectorAll(
    '[title], [placeholder], [aria-label], [aria-description], [alt]',
  )) {
    // The library view mirrors icon-button tooltips into accessible names on startup.
    if (node.matches('button[data-icon][title]:not([aria-label])') && english.has(node.title.trim())) {
      node.setAttribute('aria-label', node.title)
    }
    for (const name of attributes)
      bind(
        node,
        () => node.getAttribute(name),
        (v) => node.setAttribute(name, v),
      )
  }
  return entries
}

export function translateStatic(en) {
  bindings ??= capture()
  for (const entry of bindings) {
    // A renderer may replace original text nodes or take ownership of an attribute.
    if (!entry.node.isConnected || entry.read() !== entry.last) continue
    const value = en ? entry.en : entry.zh
    if (value !== entry.last) entry.write(value)
    entry.last = value
  }
  document.documentElement.lang = en ? 'en' : 'zh-CN'
}
