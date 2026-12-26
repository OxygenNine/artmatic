<!-- @liyi:note layout3d-invariants -->
## `src/layout3d/` 模块不变量

1. **纯 TS 分层**：`document.ts`、`primitives.ts`、`generators.ts`、`mesh-edit.ts` 严禁 import `three` 或 `core/schema`（`document.ts` 被 `core/schema.ts` 清洗链引入）；`bake.ts` 与 `runtime.ts` 中的 `three` 只能动态加载。
2. **几何朝向与布尔**：柱/锥/管/胶囊/缆一律 Y 轴向上，扁平轮廓挤出沿 `+Z`；BSP 布尔（`csg.ts`）面数超 `CSG_MAX_TRIS` 时退化为并集并返回 `ok: false`，且切分后禁止调用 `computeVertexNormals()` 重算顶点法线（会致凹洞全黑）。
3. **生成器与可编辑网格**：生成器（`kind: 'gen'`）为元素子节点，先经 `half-edge.ts::geometryToSoup` 焊点并合并共面三角恢复真实棱再倒角（仅单段 chamfer）或铺线框管；阵列上限 48 份、总三角面上限 24 万。可编辑网格上限 2 万顶点 / 3 万面，删面后压缩孤立顶点并清空面索引选择。
4. **3D 文本与轮廓挤出（`geometry.ts::shapesFromPath`）**：不得对 HarfBuzz 输出轮廓做 `-y` 翻转；不能按绕向 `path.toShapes()` 判洞，必须使用边界奇偶包含；包含探针取三条边中点/等分点，不能取重心（防环形失效）；曲线直接进 `Shape` 由 `curveSegments` 统一细分。
5. **材质、灯光与签名隔离**：补光色在 `build.ts::applyLighting` 与 `codegen.ts` 必须公式完全一致（`sunColor.lerp(0xbfd4ff, 0.65)`）；元素式光源仅可挂载于根或组节点（拒绝挂进形状/布尔），方向光/聚光 `target` 必须挂入同一父节点并共用 `lightAim`；视口内容签名 `nodeSignature` 忽略光源参数，改走 `syncLighting` 增量更新。
6. **Codegen 上限**：简单无生成器基本体输出可读构造代码，其余烘焙为顶点 Float32 base64；总字符超过 `THREE_CODE_MAX_CHARS` 直接拒绝转换。
<!-- @liyi:end-note -->
