/**
 * pool.ts — 媒体池：左侧那条「已导入素材」抽屉的界面文案。
 *
 * 前缀：`pool.*`。
 *
 * **为什么不并进 `media.*`**：那个域是**内置素材库**的命名（特效参数、
 * 算法生成器、混合模式、形状 —— 全是随程序发货的数据表），而这里是
 * **用户自己导进来的素材**的界面。两者唯一的共同点是中文里都叫「素材」，
 * 合并的话「改内置特效名」与「改媒体池界面」会落进同一个文件。
 *
 * 导入动作本身（含撤销标签）的文案在 `timeline.ts` 的 `tl.importImage*`
 * —— 菜单挂在时间轴上，与导入视频/音频是同一族。
 */

export const pool = {
  /* ------------------------------------------------ 抽屉本身（Rail 与头部） */
  'pool.title': '媒体池',
  'pool.openTip': '管理媒体池…',
  /* 头部那两个按钮：收起抽屉、拖宽热区（readonly 提示，给读屏用）。 */
  'pool.collapse': '收起媒体池',
  'pool.resizeWidth': '调整媒体池宽度',

  /* ------------------------------------------------ 分组标题 */
  /* 三个分组标题与时间轴菜单里的类型称呼一致（视频 / 图片 / 音频）。 */
  'pool.groupVideo': '视频',
  'pool.groupImage': '图片',
  'pool.groupAudio': '音频',

  /* ------------------------------------------------ 头部工具条 */
  /* 搜索：匹配展示名 / 原始文件名 / id，支持拼音与子序列（见 media-pool.ts）。 */
  'pool.search': '搜索素材',
  'pool.noMatch': '没有匹配的素材',
  /* 列表形态：两态图标按钮（缩略图 / 紧凑），同一时刻只有一个形态。 */
  'pool.viewThumbs': '缩略图列表',
  'pool.viewCompact': '紧凑列表',
  /* 排序：只决定分组内的顺序。方向写进标签，省掉「这是升还是降」的猜测。 */
  'pool.sort': '排序',
  'pool.sortAdded': '导入顺序',
  'pool.sortName': '名称',
  'pool.sortSize': '体积（大→小）',
  'pool.sortModified': '修改日期（新→旧）',
  'pool.sortDuration': '时间轴时长（长→短）',

  /* ------------------------------------------------ 条目 */
  'pool.insert': '插入到时间轴',
  /* 右键 / ⋯ 菜单里的改展示名；同时是这笔撤销的标签。
     只改 Artmatic 里的名字，磁盘文件名与路径不动。 */
  'pool.renameAsset': '重命名素材',
  'pool.renameHint': '只改显示名，文件名与路径不变',
  /* 视频条目单击 / ⋯ 菜单里的「预剪辑…」（弹窗见 `ui/preclip/`）。 */
  'pool.preclip': '预剪辑…',
  'pool.preclipTip': '单击视频打开预剪辑（入点 / 出点）',
  /* 排版编辑页里的媒体池：条目改成「置入画布」，文案与时间轴那边不同。 */
  'pool.placeOnCanvas': '置入画布',
  /* 工程里登记了这条素材，但字节不在仓里（打开工程时文件读不到）。 */
  'pool.missing': '素材缺失',
  /* 片段引用了**不存在的**素材时，画面上的占位符（暗红底 + 图标 + 这行字）。
     时间轴的图片 / 视频片段与排版画布的图片元素共用。 */
  'pool.offline': '脱机媒体',
  /* 条目右侧的 ⋯ 菜单（只有一个动作，但位置与轨道行的 ⋯ 一致）。 */
  'pool.menu': '素材操作',
  'pool.delete': '从媒体池移除',
  'pool.deleteTitle': '移除素材？',
  /* 没被任何片段引用时的确认语：说清「移除 ≠ 销毁文件」（保存不再删素材）。 */
  'pool.deleteMessage': '「{name}」会从媒体池移除，字节文件保留在 assets/（可在「素材检查」里看到）。',
  /* 被片段引用时多一句实话：画面会空出来（这一步不入撤销栈，撤不回来）。 */
  'pool.deleteUsedMessage':
    '「{name}」被 {n} 个片段引用，移除后这些片段将没有画面。字节文件保留在 assets/（可在「素材检查」里看到）。',
  'pool.deleteConfirm': '移除素材',
  'pool.deleted': '已移除素材「{name}」（文件保留，可在「工程」面板恢复）',
  /* 恢复的撤销标签（移除只是解除关联，字节一直都在）。 */
  'pool.restoreAsset': '恢复素材',
  /* 去重命中：内容相同就复用同一条，不再新建副本 / 不再复制文件。 */
  'pool.reusedAsset': '内容相同，已复用「{name}」',
  'pool.reusedRestored': '内容相同，已恢复「{name}」（不再新建副本）',
  /* 引用式素材：字节不在工程目录里，指向本机原文件。 */
  'pool.linked': '引用',
  'pool.linkedHint': '引用本机原文件，工程里不复制。打包工程或换机器前可「收集到工程」。',
  'pool.copyFilePath': '复制文件路径',
  'pool.collect': '收集到工程',
  'pool.collectPending': '已标记为收集：保存工程时会把文件复制进 assets/',
  'pool.collected': '已收集到工程（assets/ 里现在有一份副本）',
  'pool.relink': '重新链接…',
  /* 素材宽度超过本机上传上限（`limits.maxUploadWidth`）：画面按上限采样，只是变糊。
     用 tooltip 挂一个 info 图标，不占行宽（硬约束 1.6）。 */
  'pool.downscaledHint': '宽度超过本机上限 {edge}px，画面按 {edge}px 宽采样',
  'pool.relinkMismatch': '选择的文件内容与这条素材不一致，已取消（要换内容请作为新素材导入）',
  'pool.relinkUnsupported': '当前环境仅支持重新链接图片 / 音频 / 带文件句柄的视频',
  'pool.relinked': '「{name}」已重新链接',
  /*
   * 单条图片 / 音频超过容量预算（`capacity.inlineAssetMB`）时的确认。
   * 这两类素材没法流式解码（`decodeAudioData` / `createImageBitmap` 要整块
   * buffer），所以「整份进内存」是固有代价 —— 这里只把代价说出来，并给出
   * 唯一能少一份东西的选择：工程里不存副本。
   */
  'pool.bigAssetTitle': '大素材：{name}',
  'pool.bigAssetBody': '{size} 已整份读进内存。改成引用本机文件后，工程目录里不再存这份副本。',
  'pool.bigAssetLink': '引用本机文件…',
  'pool.bigAssetKeep': '保持复制',
  'pool.stale': '源已变化',
  'pool.staleHint': '本机原文件在本次会话里变过。画面仍用打开时冻结的那份，重新链接或收集到工程可更新。',
  'pool.sourceChanged': '「{name}」的本机原文件已变化，画面仍用打开时的版本',
  'pool.hint': '双击条目，或点右侧的 + 插入到播放头；条目也能直接拖到时间轴上',
  'pool.hintTypo': '双击条目置入画布中心；图片也能直接拖到画布上',

  /* ------------------------------------------------ 粘贴素材 */
  /* 时间轴视图里粘到素材时弹的询问（排版页不弹，直接按类型落地）。 */
  'pool.pasteTitle': '粘贴素材',
  'pool.pasteMessage': '剪贴板里有 {n} 个素材。要放到播放头，还是先加入媒体池？',
  'pool.pasteToTimeline': '放到播放头',
  'pool.pasteToPool': '仅加入媒体池',
  /* 只进池子（没建片段）时的回执；排版页粘到视频/音频时也用它。 */
  'pool.pastedToPool': '{n} 个素材已加入媒体池',
  /* 剪贴板来的字节没有文件名时的兜底名（生成于导入那一刻，之后不随语言变）。 */
  'pool.clipboardImage': '剪贴板图片',
  'pool.clipboardVideo': '剪贴板视频',
  'pool.clipboardAudio': '剪贴板音频',
  /* 往排版画布拖了视频/音频时的提示。 */
  'pool.canvasImageOnly': '画布只能放图片素材',

  /* ------------------------------------------------ 拖拽落点 */
  /* 从系统文件夹里把文件拖到抽屉上时，盖在列表上的那块提示。 */
  'pool.dropHint': '松开鼠标，导入为本工程的素材',

  /* ------------------------------------------------ 空状态 */
  'pool.empty': '工程尚无素材',
  'pool.emptyHint': '把视频 / 图片 / 音频拖进来，或在时间轴上右键导入。',
} as const;
