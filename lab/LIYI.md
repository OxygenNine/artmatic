# lab/ Context

<!-- @liyi:note lab-invariants -->
## `lab/` 模块不变量

1. **双入口入包与路径重定向**：`vite.config.ts` 的 `rollupOptions.input` 必须同时包含主应用 `index.html` 与 `lab/index.html`；`labRedirect()` 必须同时注册在 `configureServer` 与 `configurePreviewServer`，将无尾斜杠 `/lab`（含查询串与锚点）302 重定向到 `/lab/`，防止 SPA fallback 静默端上主应用。
2. **与主应用状态完全隔离**：`lab/main.ts` 仅引导 `LabApp` 并加载样式（`controls.css` 位于 `app.css` 之后），不得 import 主应用 `src/main.ts`、`app-state` 或 `App.svelte`；渲染管线仅通过 `createRenderCore` 与主应用共享装配。
3. **测试图拦截边界**：`lab/patterns.ts` 的 `lab:` 前缀测试图仅在 `LabState.attach` 内层包装的 `renderer.setResolver` 中由 `isPatternId` 拦截并交由 `PatternRenderer` 渲染，不得注册进 `algos/registry.ts` 或修改 `schema.ts`。
4. **分辨率档位锁定**：`LabState.applySize` 必须调用 `renderer.setExportSize(w, h)` 直接锁定后备缓冲尺寸，不得走受视口只缩不放限制的 `attachDisplay` / `syncSize`。
5. **回放型生成器（recall）托底**：`buildLabProject` 在 `kind === 'recall'` 时必须将片段起点设为 `LAB_RECALL_START`（6 秒）并在下方（`tracks` 末尾，z 更小）垫入已注册生成器 `'bars'` 的 `FEED` 轨（禁止使用 `lab:` 伪 id，因 `render/recall.ts` 独立合成器不认识它）；`selectSource` 在播放头早于 `LAB_RECALL_START + 1` 时将其前推至 `LAB_RECALL_START + 2`。
6. **轨道顺序与默认无特效**：`buildLabProject` 中特效轨排在源轨之前（`tracks[0]` 对应最大 z，即前景覆盖）；`DEFAULT_EFFECT` 为 `null`，确保观察源画面时无额外特效干扰。
7. **确定性与节流**：渲染仅以播放头 `t` 为时间源；播放期间节流至 `LAB_FPS` 并将算法步进预算清零；`randomizeParams` 必须使用 `mulberry32(hashSeed(LAB_SEED, ...))` 确定性生成参数。
<!-- @liyi:end-note -->
