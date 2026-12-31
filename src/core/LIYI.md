# src/core/ Context

<!-- @liyi:note core-invariants -->
## `src/core/` 模块不变量

1. **纯 TS 叶子层**：无 DOM、无 WebGL 依赖，必须可单测。
2. **`SCHEMA_VERSION` 与迁移链**：`core/schema.ts::SCHEMA_VERSION` 是唯一版本真源。升版本时 `MIGRATIONS[old]` 必须将 `schemaVersion` 设为 `old + 1`；迁移仅做数据整形，不抛错，坏数据交由 `validateProject` 清洗并保持工程可打开。
3. **工程 JSON 编解码**：所有工程 JSON 读写必须走 `core/project-json.ts`，将动画 `iterations: Infinity` 编码为 `"infinite"` 并安全解码回 `Infinity`。
4. **唯一真源模块**：
   - 容量预算只在 `core/capacity.ts`（`deriveLimits` / `getLimits`，保护在屏帧、状态纹理与最小缓存帧）。
   - 参数求值统一入口为 `core/modulation.ts::resolveParam`（曲线/基值 → 调制槽，非有限结果回退基值）。
   - 音频发声与静音收口只在 `core/audio-plan.ts::audioSpans`；音频包络只在 `core/audio-envelope.ts`。
   - 视频变速积分时间只在 `core/speed.ts`（`integralCurve` 闭式与复合 Simpson）。
   - 片段几何重叠策略（`push` / `reject` / `trim`）只在 `core/clips.ts`；波纹前移只在 `core/ripple.ts`。
   - 外部蒙版引用环检测只在 `core/mask.ts::maskRefCreatesCycle`（最大深度 8，同时检查引用边与绑定边）。
   - 色键 CPU 公式与 `KeySettings`/`QuadCorners` 定义只在 `core/image-fx.ts`；单应逆矩阵只在 `core/quad.ts`。
   - 工程色板角色解析只在 `core/palette.ts::resolveClipPaletteColors`。
   - 字幕不存 `TypographyDocument`，仅存定时文本与参考高度（1080）缩放样式（`core/subtitle.ts`）。
5. **关键帧与锚拍**：`Key.interp` 采用出向语义（左 key 决定到下一 key 的段）；`hOut` / `hIn` 必须钳制在 x 单调域内；`beatAnchor` 平移必须通过 `core/clip-key-sync.ts` 仅调整锚拍曲线，不可平移普通曲线。
<!-- @liyi:end-note -->
