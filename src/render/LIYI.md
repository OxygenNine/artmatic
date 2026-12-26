# src/render/ Context

<!-- @liyi:note render-invariants -->
## `src/render/` 模块不变量

1. **唯一合成根**：主应用与 `/lab/` 共用 `createRenderCore`，禁止在别处另行装配渲染管线；`render/` 不得 import `typography/`、`audio/`、`exporters/`。
2. **注入点对齐**：主 `AlgoRuntime` 与 `recall.ts` 独立 runtime 必须同步注入资产解析器（`setAssetResolver`），否则闪回内粒子贴图会静默丢失；`forget(clipId)` 必须释放 `gpu-sim` 句柄及其状态纹理。
3. **闪回服务（`recall.ts`）**：必须使用独立 `Compositor` 与独立 `AlgoRuntime`（但共用无状态 `BakeClient`），每次重渲前必须调用 `clearFeedback()` 且保持 `tracker = null`，工程树从 `Renderer.currentProject` 获取。
4. **离屏取帧（`capture-surface.ts`）**：使用独立 `Compositor` 与专用 `Target`，共用主 `AlgoRuntime`（保住模拟状态）；`flipY = true` 后回读已是自上而下，禁止再次 CPU `flipRows`；尺寸必须夹到工程分辨率。
5. **预览缓存烘焙（`bake-surface.ts`）**：使用独立 `Compositor` 与 `AlgoRuntime` 离屏渲染，不阻塞可见画布 rAF；回读时传 `flipY = true` 且目标尺寸必须为偶数。
<!-- @liyi:end-note -->
