# src/engine/ Context

<!-- @liyi:note engine-invariants -->
## `src/engine/` 模块不变量

1. **并行着色器编译**：仅 `algos/runtime.ts` 的 realtime program 启用 `KHR_parallel_shader_compile`；`Program.isReady` 为假时严禁 `use()`，异步路径严禁提前同步查询 `LINK_STATUS`；导出路径通过 `whenProgramsReady()` 等待完成，产品路径禁止调用 `waitProgramsSync()`。
2. **合成与 z 序**：`buildStack` 按视觉轨列表位置取反计算 z 序（`tracks[0]` 最前景、z 最大），音频轨不计入 z 序；`hidden === true` 的片段不产出 op 也不计入转场邻接，但外部蒙版引用仍按片段自身求值。
3. **影响深度与绑定链**：`affectDepth > 0` 将下方最近 N 条启用视觉轨折入 `EffectOp.scope`，贴回时使用作用域最底层的混合模式（`scope-blend.ts`）；`boundClipId` 与 `affectDepth` 互斥，仅跑在目标层 placement 之后、blend 之前。
4. **帧尺寸权威**：`Compositor.render(project, t, opts, dst, flipY)` 以 `dst` 尺寸为准（为空才用 `kit.w/h`），不得修改可见画布尺寸来离屏取帧。
5. **按需 16F 调色**：先 `buildStack` 再经 `gradePlan` 决定是否提升中间目标到 RGBA16F；预算不足时整帧回退 RGBA8 并报告 `over-budget`，禁止混用精度或静默降级。
6. **纹理与状态纪律**：建/传辅助纹理前必须切到 `scratchUnit` 再切回；32F 粒子状态纹理一律使用 `NEAREST` 过滤并以 `bytesPerPixel` 记账；`u_unpremult` / `u_maskOn` 等整数 uniform 必须用 `u1i` 上传。
7. **探针与缓存**：`box-tracker` 探针恒定 160 宽、`captureScope` 恒定 256×144 且仅在面板可见时按步长采集；视频取帧调度仅保留「一个在跑 + 一个待办（最新）」。
8. **预览尺寸与全屏**：预览降质与全屏放大均通过 `fitPreviewSize` 与 `setAllowUpscale` 调整，禁止走 `setExportSize` 短路 `syncSize`。
<!-- @liyi:end-note -->
