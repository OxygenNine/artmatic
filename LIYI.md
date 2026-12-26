# Artmatic Root Context

<!-- @liyi:note artmatic-hard-constraints -->
## 全局硬约束

1. **单一时间源**：渲染路径的唯一时钟是 `t`（帧号 / fps），禁止读取 `Date.now()` 或 `performance.now()`。预览与导出走同一求值路径，导出必须以 `for (i = 0; i < totalFrames; i++)` 紧循环驱动，禁止使用 `rAF`。
2. **确定性随机**：禁止裸 `Math.random()`；JS 侧必须通过 `core/prng.ts`（`withSeededRandom` / `frameSeed`），GLSL 侧必须通过 `u_seed`（优先使用无 `sin` 的 `HASH_FAST_GLSL`）。唯一例外是 `src/three/`（不承诺可重放确定性）。
3. **有状态模拟确定性**：固定步长推进，定期写入快照，seek 时经 `Renderer.onSeek()` 对齐句柄状态与帧记账（禁止绕过 `onSeek()`）。
4. **主线程预算**：解码、算法烘焙、排版光栅化与编码均异步或移入 Worker，主线程每帧仅做 rAF 与 uniform 写入（`src/three/` 同步渲染为例外）。
5. **内核与宿主解耦**：所有平台能力走 `platform/` 接口；工程真相在磁盘目录而非 `localStorage`，IndexedDB 仅存可丢弃缓存。
6. **Agent 可达与唯一写口**：Agent 的一切写操作只走 `src/agent/` 控制平面，`src/agent/` 禁止依赖 `ui/`。
7. **跨目录铁律**：容量常数只存在于 `core/capacity.ts`；翻译函数名为 `tr()`（`t` 为帧号）；导出只走 `runExport` + `FrameSink`；合成根只走 `createRenderCore`。
8. **依赖方向**：`core` → `engine` → `{effects, algos}` → `render` → `{ui, lab}`，`platform` 被各层依赖，`render` 禁止 import `typography/`、`audio/`、`exporters/`。
<!-- @liyi:end-note -->
