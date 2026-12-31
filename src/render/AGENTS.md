# src/render/ —— ★ 合成根

装配 Renderer + SourceManager + AlgoRuntime + EffectRunner。
**主应用与 `/lab/` 共用同一份 `createRenderCore`** —— 两边各写一份的 bug 形态是
「试炼场里好好的、主应用里某类源不工作」，而且不会有任何报错。

**何时读我**：加一个新的离屏渲染器（缩略图那类）；出现「想顺手在别处再装一台 renderer」的念头时。

相关：根 `AGENTS.md` 的「架构分层」（`render/` 为什么必须单独一层）、
`src/algos/AGENTS.md`、`src/effects/AGENTS.md`。

---

- **离屏渲染器住在 `render/effect-thumb-renderer.ts`**（不是 `effects/` 也不是
  `ui/effect-picker/`）：它要 `createRenderCore`，而 `render → effects` 是唯一合法的
  方向；放 `effects/` 会成环。**只有 lab 的批量导出在用**（选择器读静态资源，见 `src/assets/AGENTS.md`）。

### `recall.ts` —— 回放服务（闪回）

`recall` 型生成器（`algos/flashback.ts`）问它要「工程在过去某一时刻的整帧」：

```
AlgoRuntime.resolve → RecallProvider(provider) → 独立 Compositor 重渲 → 一张目标
```

四条不是可选项的实现约束：

1. **必须另起一台 Compositor**。借外层那台会把它的 ping-pong / placedA 覆盖掉
   （表现是「闪回里混进另一半画面」，不报错）。
2. **必须另起一台 AlgoRuntime**。共用时回放帧会把 sim 拨到过去、外层随即又要拨回
   `t` —— 每帧重放几千步，预览直接卡死。分开之后回放侧总是向后走，快照环兜住。
   烘焙客户端（`BakeClient`）反而**要共用**：它是按哈希的纹理缓存，无状态。
3. **每次重渲前 `clearFeedback()`**。反馈历史是「从 0 播到 tPast」的产物，随机
   回跳时没有定义；不清它，「同一个 t 渲两次相同」立刻不成立（导出不允许）。
   `comp.tracker` 同理留在 `null`。
4. **工程从 `Renderer.currentProject` 取**，不要注入 `getProject()`：后者只保证
   拍网格 / 种子 / 帧率（`RenderCoreProject`），而重渲要整棵树。`renderFrame`
   每帧收到的就是唯一权威，离屏缩略图那几台也自动正确。

回放那台 Compositor 也要接蒙版素材解析器（`comp.maskAsset = sources.resolveAssetImage`）：
回放帧里同样可能有吃蒙版的特效，漏了的表现是「闪回里那块局部调色变成全图」。

### `capture-surface.ts` —— Agent 取帧的离屏面

第二台 `Compositor` + 自己的一张 `Target`，**共用主 `AlgoRuntime`**（有状态模拟的
画面是「从 0 推到 t」，另起一台会在每次取帧时重跑一遍）与 `SourceManager`。

- **任意尺寸**：`Compositor.render` 现在从 `dst.w/h` 推导帧尺寸（`dst` 为空才是
  `kit.w/h`）。取帧因此不必改可见画布 —— 早先那条 `setExportSize` 的路会让预览在
  取帧期间变成一张放大的小图，而 `ui_screenshot` 会把那一瞬间截下来。
- **行序**：`flipY = true` 的 passthrough ⇒ 回读已是自上而下，**不要再 `flipRows`**。
  双重翻转只有人眼能发现。
- **只清自己那份反馈历史**（`renderAndRead(..., {seek:true})`），用户正在看的拖尾
  一根都不碰 —— 这也是 `Renderer.alignState()` 存在的原因（对齐 sim，不清历史）。
- **上限**：请求尺寸夹到工程分辨率（`clampShotSize`）；`Target` 是显存，模型并不知道
  自己在申请什么。

### `bake-surface.ts` —— 预览缓存的离屏烘焙面

与 `recall.ts` 同一套隔离手法（第二台 Compositor + 第二台 AlgoRuntime，共用
`SourceManager` / `BakeClient` / 频谱字形曲线 LUT / 特效执行器），差别是它渲进
**自己的一张 FBO 再回读**（`readPixels` → RGBA），产物交给 H.264 编码器。

三条不是可选项：

1. **不许改回 `runExport` + 可见画布**。那条路的形态是「烘焙期间预览冻住、
   `tick` 里 `return` 掉整条预览路径」——用户体感就是卡死。离屏之后预览照常
   按 rAF 画，可见画布一个像素都不动。
2. **`flipY` 只在回读这条路上给**（`Compositor.render` 的第 5 个参数）：
   `readPixels` 是自下而上，翻一次比在 CPU 上翻 3 MB 便宜；闪回不传它。
3. **尺寸必须偶数**（`core/dims.ts`）：目标尺寸 = `kit.w/h`，所以**预览缓冲本身
   已取偶**。谁把 `preview-size.ts` 的取偶删掉，烘焙会在奇数尺寸上「四档 H.264
   全不支持」——报错长得像「本机没有编码器」。

节奏与让速不在这里（这里只管「渲一帧并回读」），见
`ui/preview-cache.ts::pump` 与 `core/preview-cache.ts::PREVIEW_BAKE_MAX_FPS`。
回收：`forget(clipId)` 要接到关工程那条路上（第三份 sim 状态纹理）。

### `export-surface.ts` —— 项目导出的离屏面（透明 / 像素回读）

与 `bake-surface.ts` 同一套隔离手法（独立 `Compositor` + 独立 `AlgoRuntime` + 独立
`three.bind('export')` / `layout.bind('export')`），输出到一张 RGBA8 `Target` 再经
`finalizeExportRgba` 回读到离屏 2D `<canvas>`。

- **预览画布绝不被占用**：`withExportFrame` 以及 PNG / GIF（或显式 `transparent: true`）
  导出在 `renderer.exportSurface` 就绪时不再调用 `setExportSize` / `onSeek()`。
- **Alpha 语义单一真源**（`export-alpha.ts`）：PNG 与未指定 MP4/GIF 的单轨导出默认
  `transparent = true`（反预乘回直通 Alpha）；MP4 / GIF 默认 `transparent = false`
  （保留已预乘到纯黑底的 RGB，并将 Alpha 置 255）。
- **尺寸传导出目标尺寸**：`resolve` 里把 `curW / curH` 交给 `algos.resolve` 与
  `sources.resolveAt`（排版位图预热同样经 `enterExportMode(size)` / `prepareFrame(..., size)`
  读取目标尺寸），禁止回退读 `kit.w / kit.h`。
- **`flipY = true`**：回读已是自上而下，不要二次翻转。
- 回收：`forget(clipId)` 要接到关工程路径上。

### `createExportCore` —— 不透明 MP4 的独立离屏 WebGL2 会话

WebGL2 上下文之间无法共享纹理或跨上下文 blit。为在不占用可见预览画布的前提下消除
`readPixels`，不透明 MP4（含单轨 `onlyTrackId` MP4）通过 `Renderer.createOpaqueExportSession`
按次创建一块不可见 WebGL2 `<canvas>`，并走精简装配 `createExportCore`（与 `createRenderCore`
共用同一套内部装配函数，省略 `bakeSurface` / `exportSurface` / `capture`）直接交给
`Mp4Sink` 的 `CanvasSource` 做纯 GPU `VideoFrame` 直通。

- **预热先于首帧**：全新 GL 上下文启动时显存缓存为空，`session.prewarm(project)` 须在
  首帧前等待 LUT、烘焙生成器（可复用宿主共享的 `BakeResultCache` 并懒启 Worker）、
  异步链接的 `realtime` 着色器以及工程实际用到的 `three` / `layout` 动态模块就绪。
- **共享宿主非 GL 服务**：`TypographyRuntime` 复用宿主 `textBackends` / `fonts`，导出结束
  释放时必须传 `dispose({ keepBackends: true })`，避免销毁主预览的 DOM 光栅化宿主。
- **结束即回收**：`finally` 中幂等释放排版纹理、子运行时并调用 `WEBGL_lose_context`。
  创建离屏上下文失败时由 `runExport` 回退至可见预览画布（`setExportSize`），不经 FBO 回读。


### 新形态 runtime 的注入点（v21）

`createRenderCore` 装好主 `AlgoRuntime` 后，除了 `setFeatureSource` /
`setRecallProvider`，还要 `algos.setAssetResolver((id) => sources.resolveAssetImage(id))`。
`render/recall.ts` 那台独立 runtime 也要装同一份解析器。
`asset` 型参数（粒子精灵 / 发射密度图）在 `bindAux` 里解析；没装解析器时该输入一律缺席，
回退到无贴图渲染。漏装回放侧的表现是「闪回里的粒子贴图丢了」，主画面完全正常。

`stats()` 现在返回 `gpuSims` / `gpuSimBytes` / `particleDiagnostics` / `assetNotices`。
`forget(clipId)` 对 `gpu-sim` 要调 `handle.dispose()`：状态纹理在句柄里，
靠预算淘汰会让「片段已删」的四张 RGBA32F 一直占着显存。

窗口与时间映射的纯函数在 `algos/flashback.ts`（可单测）；本文件只管「渲哪一帧、
渲到哪张纹理」。递归由 `MAX_RECALL_DEPTH` 兜底，视频的精确帧由
`RecallService.prepare`（导出预热里调）解。
