# src/agent/ Context

<!-- @liyi:note agent-invariants -->
## `src/agent/` 模块不变量

1. **严格依赖隔离**：禁止 import `ui/`、`typography/render-dom` 与 `project/plugins`；运行期实例（`ProjectStore`、`Renderer`、`CaptureSurface`、`AssetStore`、`AgentPluginHost`、`outlineText`、`mediaPool`、`importMedia`、`captureUi`）全部走注入的 `ControlContext`，且 `getStore()` 每次重新取用，不缓存跨工程实例。
2. **唯一写口与事务纪律**：所有写操作经 `beforeWrite()`（先 `stopTextEditing()` 再 `cancelPendingGesture()`）后通过 `ProjectStore` 方法或 `store.commit` 落库，禁止裸改 `project`。参数校验全部前置并在修改前抛 `ControlFailure`。控制平面维护 `txOpen`/`txOwner`（`session` 级事务不得被 `model` 级工具关闭/取消）；用户工程事务与撤销固定绑 `getHomeStore()`，范例沙盒激活时阻止 `assertHomeOnly` 操作。
3. **时间单位与帧对齐**：控制平面所有时刻参数 `t` 单位为秒，并按 `snapToFrame(t, fps)` / `timeOf(frameOf(t, fps), fps)` 对齐到帧栅格；仅显式带 `Frame` 的字段（`frameRange.from/to`、`frameStep`）使用帧号。
4. **纯读无副作用与取帧串行锁**：`getScene`、`getClip`、`sceneVersion`、`measureTypography`、`frameLayers` 等纯读接口不得修改 `playT` 或 `store.version`；`only` 隔离渲染仅作用于浅拷贝的 `Project`（`isolatedProject`）。所有经渲染器的取帧必须通过不可重入的 `serialView` 队列（`renderSequence`/`liveSheet` 内部直接走 `renderAndReadOffscreen` 或 `renderAndReadPinned`），回落可见画布时必须由 `withPinnedSize` 恢复 `syncSize`。
5. **工具表、分组与能力发现**：`AGENT_TOOLS` 通过 `toolsetOf` 按 `typo_`/`plugin_`/`layout3d_` 前缀与 `LOOK_TOOLS` 分组（`toolsets`/`use_toolset` 为永驻 `meta` 工具）；`getCapabilities` 随 `effectRegistryRevision() + algoRegistryRevision()` 失效并合并运行期 `plugins`、`palette`、`demos`；`getTypographyCapabilities` 默认返回分段索引（`selectTypographyCapabilities`）以防超工具文本上限；`resolveDefId` 仅在写入前折回英文 id（真 id 优先，歧义别名不入表）。
6. **插件与脚本安全边界**：`plugin_edit` 只修改内存草稿；`plugin_check` 动态加载 `acorn` 做静态解析、绝不执行并拦截 `import`/`import()`/缺导出/非法 `format`；`plugin_try` 在审批前写入草稿并在 `confirm === true` 前挡住 `host.importBytes`（返回 `needs-approval`）；`plugin_install` 须在校验通过、显式确认且存在工程目录时落盘。`setScripts` 写入前须完成结构清洗与 `checkScriptSyntax` 编译检查。
7. **上下文注入与会话隔离**：`MEMO_MAX_CHARS`（note 2000 / plan 16000）超限拒绝写入；`history.ts` 清洗单会话模型（30 会话 / 400 条 / 20k 字），`resumedMessages` 仅恢复 user/assistant 文本与 `StoredFileRef` 而不伪造 `tool_calls`；`context.ts`、`memo.ts` 与 `mode.ts` 的动态内容只拼在 user 消息尾部并按标记/rev 去重，保持系统提示常量以维持前缀缓存。
8. **内置技能加载与读路径（`skills/`）**：`parse.ts` 手写解析 frontmatter（语法错抛 `SkillFormatError`，语义错返回问题列表）；`registry.ts` 构建期读取 `builtin/<name>/SKILL.md` 并懒加载 `references/*.md`，坏技能记入 `SKILL_ISSUES` 并排除出 `SKILLS` 而不阻断启动；`readSkillSource` 仅在 glob 键集合查文件（不做路径拼接）；`skillIndexText` 与 `renderAttachedSkills` 共用同一 `SKILLS` 数据源。
<!-- @liyi:end-note -->
