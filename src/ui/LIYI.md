# src/ui/ Context

<!-- @liyi:note ui-invariants -->
## `src/ui/` 模块不变量

1. **多工程选项卡与隔离生命周期（`app-state.svelte.ts` / `project-actions.ts`）**：
   - 每份工程的状态与素材仓必须随 `OpenProject` 独立存在（每工程独立 `AssetStore`、`store`、`view`、`playT`、`selectedClipIds`、`pluginPanels`、`agentSessions`），严禁跨工程共享模块级素材仓或跨越工程切换缓存 `appState.store` 引用。
   - 工程脏状态唯一读内容版本 `savedDocVersion !== docVersion`，禁止读取随纯重绘递增的 `store.version`。
   - 切换工程 `activateProject` 必须严格按序：先 `pause()` 回写旧 `playT` → 取消悬空手势 `pendingGestureCancel?.()` → 复位 `gradeBypass` → 冲刷旧工程自动保存 `onProjectSwitch?.()` → 切换 `activeProjectId` → 重新订阅 `subscribeActive()` → `refreshPreview()` → 停止音频 `player?.stop()`。
   - 允许工程列表为空（`hasProject === false` 时 `activeProject` 回落到 `savedDocVersion: 0` 的丢弃用 `placeholder`），`tick()` 在无工程或排版页激活时必须早退且**绝不卸载主画布 `<canvas>`**（卸载即永久丢失 WebGL 上下文）。
   - 关闭工程或移除素材必须通过 `releaseProjectAssets` / `releaseAsset` 同步释放 `algos`/`recall`/`bakeSurface`/`three`/`layout`/`audio`/`renderer.dropTrackerInstance` 与媒体纹理、解码器、波形及 objectURL。
   - `demo` 标记中仅 `kind === 'builtin'` 适用不落盘与禁保存策略；`template` 与由目录下 `demo.json` 识别的 `custom` 均按普通可保存工程处理。

2. **预览渲染三分支与同步取帧纪律（`app-state.svelte.ts` / `preview-cache.ts` / `export.ts`）**：
   - `tick()` 在最前调用 `syncSimBudget()` 后按互斥分支渲染：① 播放中优先 `previewCacheCtl.draw()`（队列未命中时复用 `player.lastTex()` 绝不回退精确合成，仅整段无缓存才退回 `renderFrame`）；② 暂停且处于 `seek()` 后 `SCRUB_CACHE_MS`（250ms）拖动窗口走 `previewCacheCtl.scrubbing()`；③ 其余走精确 `renderFrame`。
   - 跨剪切点双帧并排（`renderSplit`）与抠图吸管取色（`pickKeyColorAt`）必须在同一同步任务内完成渲染、`readPixels()`（翻转自下而上 GL 行序）并立即 `renderFrame(project, playT)` 还原预览画布，严禁调用 `setExportSize`。
   - 单帧截图（`snapshotFrame`）与导出前体积采样（`samplePngFrameBytes`）必须走 `render/export-frame.ts::withExportFrame` 并在 `finally` 中调用 `refreshPreview()` 恢复尺寸与画面；需用户手势的流式保存框或目录选择器（`pickOutput` / `importProjectPackage`）必须排在首个 `await` 之前。

3. **Design Token 单一真源与四态外观（`tokens.ts` / `theme-apply.ts` / `theme.svelte.ts`）**：
   - `tokens.ts` 是颜色、别名字体栈（`FONT_UI` / `FONT_MONO`）、密度（`DENSITY`）、微动效（`MOTION`，严格 `< 200ms`）与 Canvas2D 调色板（`canvasPalette`）的唯一真源；所有 DOM CSS 变量注入集中在 `theme-apply.ts`。
   - 外观共有四套（`light`/`dark`/`gray`/`contrast`），明暗族判断统一走 `themeFamily(mode)`（`gray` 与 `contrast` 均属 `dark` 族），`toggleMode()` 只在 `light` ↔ `dark` 切换。
   - `component` 层导出保持未展开的 `var(--semantic)` 引用，使 `gray` 模式下带 `data-paper` 属性的弹层通过 `paperScopeRule()` 自动重指向 `--paper-*` 浅灰纸面；`content` 层（`--clip-*`）永不随品牌色变化且音频底色保持半透明；根上下文中除弹窗/气泡外的 `z-index` 必须低于 `z-drawer`（10）。

4. **键盘焦点、面板分派与状态提示（`focus.ts` / `focus-panels.ts` / `clip-editor.ts` / `hints.ts` / `shortcuts.ts`）**：
   - `ownsSpaceKey` 显式放行原生 `<button>` 与 `role="button"` 以保住 Space 全局播放；`focusablesIn()` 统一使用 `getClientRects().length > 0` 兼容 `position:fixed` 浮层；`releaseFocusOnEscape` 必须排在全局 `isExempt` 之前且向 `defaultPrevented` 及 `menu`/`listbox`/`dialog` 让路。
   - 片段双击分派、时间轴角标、检查器入口与底栏提示共享唯一判据 `clip-editor.ts::clipEditorOf`（粒子页看 `def.fullscreenEditor`，不看 `kind === 'gpu-sim'`）。
   - 快捷键清单以 `shortcuts.ts::SHORTCUT_GROUPS` 为唯一真源（`shortcutOf` 未登记即抛错）；底栏提示按手势 > 悬停 > 场景三层求值并按 `HintView` 隔离目标。

5. **持久化分工、媒体生命周期与安全边界（`autosave.ts` / `project-session.ts` / `media-import.ts` / `media-pool.ts` / `plugin-actions.ts` / `runtime-errors.svelte.ts`）**：
   - `autosave.ts` 写 `project.json`（不轮转 `.bak`、不改 `savedDocVersion`、异步写回按快照 `draftKey` 找回原工程）；`project-session.ts` 写 `session.json`（900ms 无上限防抖与单飞写入），两线分离且不互相标脏。
   - 媒体池通过 `buildPoolItems` 合并 `Project.assets` 与 `AssetStore`，引用判据唯一走 `clipAssetId`；视频导入全程保持流式句柄/范围读，绝不整份读入内存；`removeAsset` 将字节转入 `retained` 保留区且不入撤销栈。
   - 插件导入必须在确认后先内存校验加载再写盘（失败不写盘，写盘失败不回滚内存态，且不将工程标脏）；运行期错误捕获只记录含 `e.error` 的 JS 异常与 `unhandledrejection`，2 秒去重并封顶最近 5 条错误与 10 条 `console.error`。
<!-- @liyi:end-note -->
