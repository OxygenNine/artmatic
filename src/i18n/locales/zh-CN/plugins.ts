/**
 * plugins.ts — 插件系统的文案。前缀 `pl.`。
 *
 * ## 为什么「问题码」的句子在这里，而不是在 `src/plugins/` 里拼
 *
 * 校验器与宿主只产出**机器可读的 `code` + 非文案细节**（见 `plugins/manifest.ts`
 * 的文件头）：它们是纯数据层，不该依赖 i18n 的运行期模块（`tr` 住在
 * `.svelte.ts` 里），而且 `src/` 下不许出现面向用户的中文字面量
 * （`i18n.test.ts` 守卫）。句子在这里按 code 查表，是本项目一贯的做法
 * （对比 `err.fs.*` 那一族）。
 *
 * ## 键名里为什么没有连字符
 *
 * 文案键的全局形状约束是 `域.名字`，每一段只允许字母数字
 * （`i18n.test.ts` 的「键名形如 域.名字」）。问题码里带连字符
 * （`bad-format` / `not-a-plugin`），所以键名一律写成 camelCase，
 * 与码的对应关系由 `ui/plugin-manager/plugin-panel-model.ts` 的两张表管
 * —— 那两张表是穷尽的，多一个码就编译报错。
 *
 * ## 风险提示为什么写得这么直白
 *
 * 插件是**运行在主 realm 的任意代码**，没有沙箱。用户选定了这个模型，代价就是
 * 这一段必须说清楚 —— 一句轻描淡写的「注意安全」等于没说。原文里的
 * 「用 AI 核验源码」是用户明确要求的建议，不要删。
 */

export const plugins = {
  /* ------------------------------------------------------------ 面板 */
  'pl.title': '插件',
  'pl.open': '管理插件…',
  'pl.subtitle': '插件为工程添加特效、生成器、文档钩子与面板。',
  'pl.empty': '工程尚无插件。',
  'pl.emptyHint': '插件是一个 .js 文件，会连同工程目录一起保存。',
  'pl.import': '导入插件…',
  'pl.enable': '启用',
  'pl.disable': '停用',
  'pl.remove': '移除',
  'pl.close': '关闭',
  'pl.summary': '共 {total} 个插件。',
  'pl.summaryWithIssues': '共 {total} 个插件，其中 {bad} 个有问题。',
  'pl.countEffects': '{n} 个特效',
  'pl.countGenerators': '{n} 个生成器',
  'pl.countPanels': '{n} 个面板',
  'pl.countActions': '{n} 个动作',
  'pl.countExporters': '{n} 个导出器',
  'pl.countImporters': '{n} 个导入器',
  'pl.scope.global': '全局',
  'pl.scope.project': '本工程',
  'pl.scope.pickLabel': '安装位置',
  'pl.scope.globalHint': '所有工程共用（引用的画面插件在手动保存时自动拷入工程）',
  'pl.scope.projectHint': '仅写入当前工程目录',
  'pl.perm.title': '声明的权限',
  'pl.perm.none': '未声明额外写权限',
  'pl.perm.dynamic': '无法静态分析权限（包含动态表达式）',
  'pl.perm.timelineWrite': '写入时间轴',
  'pl.perm.typographyWrite': '写入排版',
  'pl.perm.exportFs': '导出文件',
  'pl.perm.importFile': '导入文件',
  'pl.updateAvailable': '全局有新版（{version}）',
  'pl.updateAvailableNoVer': '全局有更新',
  'pl.syncFromGlobal': '同步到本工程',
  'pl.flash.synced': '已同步全局插件「{name}」到本工程',
  'pl.flash.syncFailed': '未能同步「{name}」：{detail}',
  'pl.flash.autoCopied': '已将 {n} 个全局插件拷入工程：{ids}',
  'pl.flash.packPluginHint': '工程引用了插件（未打入包内）：{ids}',
  'pl.panel.open': '打开',
  'pl.panel.close': '关闭面板',
  'pl.panel.renderFailed': '面板渲染失败：{detail}',
  'pl.panel.retry': '重试',
  'pl.panel.resize': '调整大小',
  'pl.action.failed': '动作「{name}」执行失败：{detail}',
  'pl.license': '许可',
  'pl.version': '版本',
  'pl.removeConfirmTitle': '移除插件',
  'pl.removeConfirmBody':
    '将删除工程目录中「{name}」的文件。引用它的片段会保留，但相关画面失效；重新导入同一插件即可恢复。',
  'pl.removeConfirmOk': '移除',

  /* ------------------------------------------------------------ 状态 */
  'pl.status.ok': '正常',
  'pl.status.partial': '部分可用',
  'pl.status.failed': '加载失败',
  'pl.status.disabled': '已停用',
  'pl.disabledNotice': '已停用（详情未读取）',

  /* -------------------------------------------------------- 风险确认 */
  'pl.risk.title': '确定要导入外部插件吗？',
  'pl.risk.body':
    '插件可以执行任意代码，并且读写当前的工程目录或发起网络请求。请确保只导入你信任来源的插件，对于未知来源的插件，建议让 AI 审核或人工检查后再导入。',
  'pl.risk.file': '即将导入：{name}',
  'pl.risk.ok': '我已了解风险，导入',
  'pl.risk.cancel': '取消',

  /* -------------------------------------------------------- 缺失提示 */
  'pl.missing.title': '工程引用了未加载的插件',
  'pl.missing.body': '{ids}。相关片段与参数都原样保留着，把插件补上就会恢复。',
  'pl.missing.action': '导入插件…',
  'pl.missing.note': '（不影响其它图层，仅该插件的部分不参与渲染。）',

  /* ---------------------------------------------------- 操作结果提示 */
  'pl.flash.imported': '已导入插件「{name}」',
  'pl.flash.importedMemoryOnly':
    '已临时加载「{name}」，但工程尚未保存，刷新后此插件会丢失。',
  'pl.flash.writeFailed': '「{name}」已加载但未写入工程目录（{detail}），刷新后会丢失。',
  'pl.flash.removed': '已移除插件「{name}」',
  'pl.flash.enabled': '已启用「{name}」',
  'pl.flash.disabled': '已停用「{name}」',
  'pl.flash.enableAction': '启用',
  'pl.flash.disableAction': '停用',
  'pl.flash.toggleFailed': '未能 {action}「{name}」：{detail}。插件状态没有改变。',

  /* -------------------------------------------------------- 问题码 */
  // 校验层（plugins/manifest.ts 的 PluginIssueCode）。键名是码的 camelCase。
  'pl.issue.notObject': '清单不是一个对象。',
  'pl.issue.badFormat': '清单缺少 `format: "artmatic-plugin"` 标记，可能不是插件文件。',
  'pl.issue.badApiVersion': '插件的 API 版本（{detail}）和当前 Artmatic 不兼容。',
  'pl.issue.badId':
    '插件 id「{detail}」不合法：只能用 a-z 0-9 . _ -，且以字母或数字开头，最长 64 位。',
  'pl.issue.badName': '插件缺少名称。',
  'pl.issue.badList': '「{path}」不是数组。',
  'pl.issue.noDefs': '插件未定义任何特效或生成器。',
  'pl.issue.badDef': '「{path}」不合法：{reason}',
  'pl.issue.duplicateId': 'id「{detail}」在同一个插件里重复了。',
  'pl.issue.badParam': '参数「{path}」不合法：{detail}。',
  'pl.issue.badShader': '着色器「{path}」不合法：{detail}。',
  'pl.issue.unknownMeta': '分类或标签「{detail}」不认识，已忽略。',
  'pl.issue.readFailed': '无法读取文件（{detail}）。',
  'pl.issue.compileFailed': '「{path}」的着色器编译失败，已剔除：{detail}',
  'pl.issue.badAux':
    '内部纹理「{path}」不合法：{detail}（需要 u_ 开头的 uniform、认识的 kind，且 assetParam 指向本生成器的一条 asset 参数）。',
  'pl.issue.droppedUniform':
    '「{path}」声明了从未被读取的 uniform `{detail}`。',
  'pl.issue.badHook': '文档钩子「{path}」不合法：{detail}。',
  'pl.issue.hookFailed': '文档钩子「{path}」未通过合成文档检查，已忽略：{detail}',
  'pl.issue.badPanel': '面板「{path}」不合法：{detail}。',
  'pl.issue.badAction': '动作「{path}」不合法：{detail}。',
  'pl.issue.badActivate': '`activate` 必须是函数（当前为 {detail}）。',
  'pl.issue.panelFailed': '面板「{path}」渲染时抛错：{detail}',
  'pl.issue.actionFailed': '动作「{path}」执行时抛错：{detail}',
  'pl.issue.activateFailed': '插件激活失败：{detail}',
  'pl.issue.badPermission': '声明了未知或不合法的权限「{detail}」。',
  'pl.issue.missingPermission': '「{path}」缺少必需权限「{detail}」。',
  'pl.issue.badExporter': '导出器「{path}」不合法：{detail}。',
  'pl.issue.badImporter': '导入器「{path}」不合法：{detail}。',
  'pl.issue.exporterFailed': '导出器「{path}」执行失败：{detail}',
  'pl.issue.importerFailed': '导入器「{path}」执行失败：{detail}',
  // 注册批次返回的 def 级码（host 塞在 detail 里，面板再翻一层）
  'pl.def.missingId': '缺少 id',
  'pl.def.duplicateId': 'id 与同一个插件里的另一条重复',
  'pl.def.builtinConflict': 'id 与内置条目冲突',

  /* -------------------------------------------------------- 失败原因 */
  'pl.fail.importFailed': '模块加载失败（{detail}）',
  'pl.fail.timeout': '模块加载超时（{detail} 毫秒），可能存在未结束的顶层 await。',
  'pl.fail.notAPlugin':
    '未导出插件对象（需 `export const plugin` 或 `export default`）。',
  'pl.fail.invalidManifest': '插件清单不合法。',
  'pl.fail.readFailed': '无法读取文件（{detail}）',

  /* ---------------------------------------------------- 文档钩子（排版） */
  'pl.countHooks': '{n} 个文档钩子',
  'pl.countThree': '{n} 个 three 程序',
  'pl.hookPhase.open': '打开时',
  'pl.hookPhase.render': '渲染时',
  'pl.hookPhase.save': '保存时',
  'pl.hookRuntime': '{phase}改写被拒绝（{detail}，已发生 {n} 次）。原文档保留。',
  'pl.hookOpened': '插件在打开时改写了 {n} 个排版片段。',
  'pl.hookSaved': '插件在保存时改写了 {n} 个排版片段（写盘为改写后的副本，编辑器保留原样）。',

  /* ------------------------------------------------------------ 导出/导入（v5） */
  'pl.export.section': '插件导出',
  'pl.export.format': '导出器',
  'pl.export.outputMode': '输出方式',
  'pl.export.modeFile': '单文件',
  'pl.export.modeZip': 'ZIP 包',
  'pl.export.modeDirectory': '目录',
  'pl.export.dirUnsupported': '当前浏览器不支持直接写入目录，请改用 ZIP 包。',
  'pl.export.preflight': '预检',
  'pl.export.preflightOk': '预检通过',
  'pl.export.preflightEstimate': '预计 {files} 个文件 · {size}',
  'pl.export.run': '导出',
  'pl.export.done': '已通过「{name}」导出',
  'pl.export.cancelled': '已取消插件导出',
  'pl.export.failed': '插件导出失败：{detail}',
  'pl.import.title': '插件导入',
  'pl.import.choose': '选择导入器',
  'pl.import.target': '导入位置',
  'pl.import.targetCurrent': '当前工程',
  'pl.import.targetNew': '新建空白工程',
  'pl.import.run': '导入',
  'pl.import.done': '已通过「{name}」导入',
  'pl.import.failed': '插件导入失败：{detail}',

  /* ------------------------------------------------------------ 说明 */
  'pl.note.scope': '全局插件跨工程共用；工程内同名副本优先于全局版本。',
  'pl.note.single': '每个插件为单个文件，不支持相对导入（多文件请先打包）。',
  'pl.note.missingDefs': '被剔除的条目不参与渲染；引用它的片段保留但不显示效果。',
};
