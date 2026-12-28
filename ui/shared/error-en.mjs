// Translate only known plugin error strings, never document content or arbitrary error details.
const errors = new Map(
  Object.entries({
    '无效的 Zotero key': 'Invalid Zotero key.',
    无效文库: 'Invalid library.',
    字段过长或格式错误: 'A field is too long or invalid.',
    无效索引: 'Invalid index.',
    不支持的标注类型: 'Unsupported annotation type.',
    无效颜色: 'Invalid color.',
    请选择页面内的区域: 'Select an area within the page.',
    'Zotero 实例已切换，请重启插件后重试':
      'The Zotero instance changed. Restart the plugin and try again.',
    需要重新授权: 'Authorize again to continue.',
    授权被拒绝或库只读: 'Permission denied or library is read-only.',
    '请在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」':
      'Enable “Allow other applications on this computer to communicate with Zotero” in Zotero Settings → Advanced.',
    '数据或实例已变更，请刷新后再试': 'Zotero data or instance changed. Refresh and try again.',
    '数据版本校验失败，请刷新后再试': 'Version check failed. Refresh and try again.',
    '请求过于频繁，稍后再试': 'Too many requests. Try again shortly.',
    '请刷新文库，确认在同一 Zotero 10 实例中写入':
      'Refresh the library and confirm the write in the same Zotero 10 instance.',
    未获得本地写入授权: 'Local write permission was not granted.',
    'Zotero 拒绝了写入': 'Zotero rejected the write.',
    '无法确认写入结果，请刷新，不要重复提交':
      'Could not confirm the write. Refresh; do not submit again.',
    格式不支持: 'Unsupported format.',
    只支持本机附件: 'Only local attachments are supported.',
    '只允许读取 Zotero 返回的本地 PDF': 'Only local PDFs returned by Zotero can be read.',
    '无效 PDF 文件': 'Invalid PDF file.',
    '仅支持 100 MiB 以内的普通 PDF 文件': 'Only regular PDF files up to 100 MiB are supported.',
    '文件不是 PDF': 'The file is not a PDF.',
    '阅读会话失效，请重新打开': 'The reading session expired. Reopen the PDF.',
    'PDF 已变更，请重新打开': 'The PDF changed. Reopen it.',
    'PDF 已被截断': 'The PDF is truncated.',
    没有更改: 'No changes.',
    请确认删除这条标注: 'Confirm removal of this annotation.',
    标注只读或不属于此附件: 'This annotation is read-only or belongs to another attachment.',
    '标注已变更，请刷新后再试': 'Annotation changed. Refresh and try again.',
    仅高亮和下划线可互换: 'Only highlights and underlines are interchangeable.',
    仅区域标注可以重新框选: 'Only area annotations can be redrawn.',
    请输入分类名: 'Enter a collection name.',
    分类不存在: 'Collection not found.',
    '分类已更新，请刷新后重试': 'The collection changed. Refresh and try again.',
    不能将分类设为自己的子分类: 'A collection cannot be its own parent.',
    目标父分类不存在: 'Target parent collection not found.',
    不能将分类移动到其子分类下: 'Cannot move a collection into its own descendant.',
    请确认删除该分类: 'Confirm removal of this collection.',
    '分类或其子分类包含条目，请先移除条目或使用 --force 强制删除':
      'Collection or its subcollections contain items. Remove items first or pass --force.',
    请输入笔记: 'Enter a note.',
    只能编辑未删除的笔记条目: 'Only active note items can be edited.',
    请确认将笔记移入回收站: 'Confirm moving this note to Trash.',
    只能操作笔记条目: 'This operation only applies to note items.',
    '笔记状态已变更，请刷新后再试': 'Note state changed. Refresh and try again.',
    不能将条目与自身关联: 'Cannot relate an item to itself.',
    只能关联未删除的非标注条目: 'Only active non-annotation items can be related.',
    无法确定条目的文库关联标识: 'Could not resolve the library relation URI for this item.',
    标题不能为空: 'Title is required.',
    '条目已更新，请刷新后重试': 'The item changed. Refresh and try again.',
    需要分类列表: 'A collection list is required.',
    未知操作: 'Unknown operation.',
    '未连接 Zotero。请启动桌面端，在设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」，然后点击刷新。':
      'Zotero is not connected. Open the desktop app, enable “Allow other applications on this computer to communicate with Zotero” in Settings → Advanced, then refresh.',
    'Zotero 数据超出面板响应大小限制': 'The Zotero response is too large for the panel.',
    分类范围无效: 'Invalid collection scope.',
    '文本过长或无效，请缩短选段': 'The text is too long or invalid. Shorten the excerpt.',
    '请选择本机或已在 Orca 配对的远程环境': 'Select this device or a paired remote Orca environment.',
    '对话 ID 无效': 'Invalid chat ID.',
    '请选择有效的 Orca 模型': 'Select a valid Orca model.',
    '划词即译需要指定 Pi 供应商和模型': 'Select a Pi provider and model for instant translation.',
    '无法读取模型设置，请检查 ~/.orca-zotero/reading.json':
      'Could not read model settings. Check ~/.orca-zotero/reading.json.',
    '未找到 Orca CLI，请检查 ORCA_CLI_COMMAND': 'Orca CLI not found. Check ORCA_CLI_COMMAND.',
    无效的阅读操作: 'Invalid reading action.',
    '每次发送 1–16 个选段': 'Send 1–16 excerpts at a time.',
    文库无效: 'Invalid library.',
    选段来源无效: 'Invalid excerpt source.',
    选段不能为空: 'The excerpt is empty.',
    '选段过长，请拆分发送': 'The excerpts are too long. Send them in smaller batches.',
    '结果已过期，请在目标对话查看。': 'The result expired. Check the target chat.',
    '对话已切换，请在原对话查看。': 'The chat changed. Check the original chat.',
    '该 Agent 未安装': 'The selected agent is not installed.',
    '请选择目标主机已打开的 Orca 对话': 'Select an open Orca chat on the target host.',
    '该模型不在 Orca 列表内': 'The model is not listed in Orca.',
    仅在明确发送后提交选段: 'Confirm before sending the excerpts.',
    '目标设置已改变，请重新打开对话设置': 'The target settings changed. Reopen chat settings.',
    '请先开启划词即译。': 'Enable instant translation first.',
    '已有选段正在翻译，请稍后再试。': 'An excerpt is already being translated. Try again shortly.',
    '翻译模型已不可用，请重新选择。': 'The translation model is unavailable. Select another model.',
    '原对话已关闭，请在「对话设置」重新选择':
      'The original chat closed. Select another chat in chat settings.',
    '无法识别当前对话的 Agent，请在对话设置中指定解释模型':
      'Could not detect the agent for the selected chat. Select an agent in chat settings.',
    请刷新模型列表重新选择: 'Refresh the model list and select again.',
    'Orca 没有返回可确认的新聊天，未发送选段。请检查新标签页。':
      'Orca could not confirm the new chat. No excerpts were sent. Check the new tab.',
    'Orca 没有接受消息，请检查目标对话': 'Orca did not accept the message. Check the target chat.',
    '请选择 Pi 的供应商和具体模型': 'Select a Pi provider and a specific model.',
    '翻译超时，请缩短选段。': 'Translation timed out. Shorten the excerpt.',
    '实际模型与选择不符，已停止使用该结果。':
      'The model did not match your selection. Its result was discarded.',
    模型没有返回译文: 'The model returned no translation.',
    '暂存文件已改变': 'The staged file changed.',
    'PDF 与选择时不一致': 'The PDF changed before upload.',
    无效的本地上传凭据: 'Invalid local upload credentials.',
    '请一次选择一个不超过 100 MiB 的 PDF': 'Select one PDF at a time, up to 100 MiB.',
    附件暂存已过期或分块顺序错误: 'The staged attachment expired, or its chunks are out of order.',
    '请选择有效的 PDF': 'Select a valid PDF.',
    '仅支持个人文库导入': 'Import is only supported for your personal library.',
    '截图无效或超过 6 MiB': 'The screenshot is invalid or larger than 6 MiB.',
    '远程截图上传不可用，请先在「设置 → 远程 SSH」配置并连接对应的 SSH 主机':
      'Remote screenshot upload is unavailable. Configure and connect the SSH host under Settings → Remote SSH first.',
    '未找到与该远程环境匹配的 SSH 主机，请在「设置 → 远程 SSH」选择对应 SSH 主机。':
      'No SSH host matched this remote environment. Select the matching SSH host under Settings → Remote SSH.',
    'SSH 主机名无效，请检查 Orca 中配置的 SSH 别名':
      'Invalid SSH host alias. Check the SSH alias configured in Orca.',
    'SSH 主机指纹未确认，请先在终端手工 ssh 连接一次并信任主机密钥。':
      'SSH host key is not trusted yet. Connect once in a terminal to verify and save the host key.',
    'SSH 免密认证失败，请确认本机密钥可无密码登录该主机。':
      'SSH key authentication failed. Ensure passwordless SSH login works for this host.',
    'SSH 无法解析该主机名，请确认它与 ~/.ssh/config 中的 Host 别名一致。':
      'SSH could not resolve this host alias. Check that it matches a Host entry in ~/.ssh/config.',
    'SSH 连接超时或被拒绝，请检查网络或 Orca SSH 连接状态。':
      'SSH connection timed out or was refused. Check your network and Orca SSH status.',
    '远程主机缺少 python3，无法运行 Zotero 桥接技能。':
      'python3 is not available on the remote host to run the Zotero bridge skill.',
    'SSH 操作超时，请检查远程主机连接。': 'SSH operation timed out. Check the remote host connection.',
    'SSH 操作已取消。': 'SSH operation cancelled.',
    '正在处理远程 SSH 连接，请稍候…': 'Remote SSH action already in progress. Please wait…',
    '请确认连接远程 SSH 主机': 'Confirm connecting to the remote SSH host.',
    '请确认同步远程技能': 'Confirm syncing the remote skill.',
    '请确认卸载远程技能': 'Confirm removing the remote skill.',
    '请确认安装本机 Zotero 技能': 'Confirm installing the local Zotero skill.',
    '请确认卸载本机 Zotero 技能': 'Confirm removing the local Zotero skill.',
    '远程技能卸载返回格式异常': 'Unexpected response while removing remote skill.',
    '远程技能卸载未返回结果': 'Remote skill removal did not return a result.',
    '请在远程 SSH 设置中确认保存': 'Confirm saving in Remote SSH settings.',
    '远程截图上传失败': 'Failed to upload screenshot to the remote host.',
    '远程截图返回路径无效': 'Remote screenshot upload returned an invalid path.',
    '请至少保留 1 个有效颜色（最多 24 个）': 'Keep between 1 and 24 valid colors.',
    'Zotero 可执行文件路径无效，请选择 zotero 或 zotero.exe':
      'Invalid Zotero executable path. Select zotero or zotero.exe.',
    '指定的 Zotero 可执行文件不存在': 'The specified Zotero executable does not exist.',
    '未自动找到 Zotero 安装路径，请在「设置 → Zotero 后台托管」指定 zotero 可执行文件。':
      'Could not auto-detect Zotero. Set the Zotero executable path under Settings → Zotero Headless.',
    'Zotero 已在运行但未开启本地通讯。请在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。':
      'Zotero is running with local API disabled. Enable “Allow other applications on this computer to communicate with Zotero” in Zotero Settings → Advanced.',
    '后台 Zotero 已启动，但未开启本地通讯。请点「切换到桌面界面」，在 Zotero 设置 → 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。':
      'Headless Zotero started with local API disabled. Switch to Desktop and enable “Allow other applications on this computer to communicate with Zotero” in Settings → Advanced.',
    'Zotero 无界面后台进程已退出，可能已有 Zotero 桌面版正在运行或配置被占用。请点击刷新或检查 Zotero 状态。':
      'Headless Zotero exited early. Another Zotero instance may already be running or locking the profile.',
    'Zotero 后台启动超时，请尝试打开桌面版 Zotero 检查。':
      'Timed out starting headless Zotero. Try opening Zotero Desktop to inspect.',
    '后台无界面模式无法弹出 Zotero 写入授权窗。请先点「切换到桌面界面」并选择「始终允许」，之后无界面模式下也可直接写入。':
      'Headless mode cannot display Zotero’s write authorization dialog. Switch to Zotero Desktop once and choose Always Allow to enable headless writes.',
  }),
)

const patterns = [
  [
    /^当前筛选结果超过 ([1-9][0-9]{0,6}) 条，请缩小范围再排序$/,
    (_, count) => `More than ${count} results match. Narrow your filters before sorting.`,
  ],
  [
    /^已有相同标题或标识：([A-Z0-9]{8}) (（回收站）)?$/,
    (_, key, trash) =>
      `An item with the same title or identifier already exists: ${key}${trash ? ' (in trash)' : ''}.`,
  ],
  [
    /^Orca (list|installed|models|read|launch|send) 未返回结果，请检查 Orca 状态。发送后请先核对对话，不要重复提交。$/,
    (_, command) =>
      `Orca ${command} returned no result. Check Orca and verify the chat before sending again.`,
  ],
  [
    /^Orca (list|installed|models|read|launch|send) 失败 \(([A-Za-z0-9_.-]{1,60})\)，请检查对话、模型和登录状态。$/,
    (_, command, code) => `Orca ${command} failed (${code}). Check the chat, model, and sign-in.`,
  ],
  [
    /^无法使用 ([A-Za-z0-9_.:@+-]+\/[A-Za-z0-9_.:/@+-]+) 翻译，请检查 Pi 登录、额度及模型权限。$/,
    (_, model) => `Could not translate with ${model}. Check your Pi sign-in, quota, and model access.`,
  ],
]

function translate(message) {
  const direct = errors.get(message)
  if (direct !== undefined) return direct
  for (const [pattern, format] of patterns) {
    const match = pattern.exec(message)
    if (match?.[0] === message) return format(...match)
  }
}

export function englishError(message) {
  if (typeof message !== 'string') return message
  const direct = translate(message)
  if (direct !== undefined) return direct
  // The write review wrapper can contain arbitrary server text. Only translate known inner errors.
  const review = /^(?:条目 ([A-Z0-9]{8}) · )?([^\r\n]+)。请核对文库，不自动重试。$/.exec(message)
  if (review?.[0] === message) {
    const inner = translate(review[2])
    if (inner !== undefined)
      return `${review[1] ? `Item ${review[1]} · ` : ''}${inner} Check the library. No automatic retry.`
  }
  return message
}
