# src/layout3d/ —— 3D 草稿（第四个全屏子系统）

一份**参数化**的场景文档 → 一台 three 渲染器 → 一张可以当源用的纹理。
与 `src/three/`（代码片段）是亲戚但不同源：那边内容是 JS，这边内容是**参数**，
所以那边能改的东西这边改不了，反之亦然；单向出口是 `codegen.ts`（草稿 → 代码片段）。

**何时读我**：动几何目录 / 布尔 / 渲染 / 转代码 / 编辑器与片段渲染不一致时。

相关：`src/three/AGENTS.md`（代码片段的契约）、`src/render/AGENTS.md`（合成链）、
`src/ui/layout3d/`（编辑器）、根 `AGENTS.md` §1.3 的确定性一条。

---

## 分层

| 文件 | 职责 | 依赖 |
|---|---|---|
| `document.ts` | 文档模型（树 + 相机 + 场景）、清洗、树操作、`cloneNodesForView` | 纯 TS（**不 import three**） |
| `primitives.ts` | 30 种形状的**参数目录**（唯一真源） | 纯 TS |
| `geometry.ts` | 参数 → `BufferGeometry` | three |
| `csg.ts` | 布尔（BSP，移植自 csg.js） | three |
| `build.ts` | 文档 → `Object3D` 树 + 几何/材质缓存 + 签名 | three |
| `codegen.ts` | 文档 → three 片段代码 | three |
| `runtime.ts` | 片段 → 纹理（独立 GL 上下文，每消费方一份） | three（**动态** import） |
| `storage.ts` | `layouts/<name>.json` 的读写 | 只吃 `FsDirHandle` |

`document.ts` 被 `core/schema.ts` 的清洗链 import ⇒ **它不能 import 任何 three 的东西**，
也不能 import `core/schema`（成环）。所以它自己带一份 6 行的 `id()`。

## 七处必须同时改的接线

新增一个源类型时漏掉任何一处都**不报错**：

1. `core/schema.ts`：`SourceClip.source` 联合 + `SCHEMA_VERSION` 迁移（恒等也要抬，
   否则旧版静默丢一层画面）
2. `engine/sources.ts`：`setLayoutResolver` + `switch` 分支
3. `render/render-core.ts`：装配 + `sources.setLayoutResolver(layout.bind('main'))`
4. `render/recall.ts` 与 `render/bake-surface.ts`：各 `layout.bind('recall'|'bake')`
   —— 漏了的表现是「闪回 / 缓存帧里那一层是空的」
5. `ui/app-state.svelte.ts`：`releaseProjectAssets` 里 `layout.forget(clipId)`、
   `resetRenderServices` 里 `layout.dispose()`
6. `ui/clip-editor.ts` + `ui/App.svelte`（视图）+ `ui/app-state.svelte.ts`（开关）
7. `agent/clip-factory.ts` / `agent/control-plane.ts` 的 kind 白名单

## 三个会再咬人的坑

**① `store` 是原地改的 ⇒ 界面必须拿副本。**
`ProjectStore.commit` 换的是 `project` 里的字段，**不换对象引用**。`$derived` 靠 `===`
判等，于是「加了三个元素，树里还是空的、检查器数字不动」。判据：**任何读 `doc.nodes`
的 `$derived` 都要 `cloneNodesForView(...)` 或返回一个新包装对象**。
同一件事在 `ui/Inspector.svelte` 里记着（那边拷整条片段）。

**② snippet 的参数不响应。**
`{#snippet branch(nodes, depth)}` + `{@render branch(nodes, 0)}`：`nodes` 从 0 变 4，
渲染出来的行还是 0，且没有任何报错。递归要用**组件**（`ui/layout3d/TreeBranch.svelte`）。

**③ CSG 的顶点法线不能重算。**
`fromPolygons` 之后调 `computeVertexNormals()` 会按绕向重推，而「减去」产生的凹面
绕向与法线同向 —— 结果是被挖出来的洞一片死黑。法线在切分时已经插值下来了，直接用。

## 布尔

BSP（csg.js，MIT，登记在 `CREDITS.md` §1）。两条捷径都是**故意的**：

- 面子数超 `CSG_MAX_TRIS` 时退化成并集并返回 `ok:false`（`build.ts` 会把它记进
  `stats.booleanOk`）。草图阶段宁可「该挖的洞没挖」，也不要一次点击按住浏览器两秒。
- 结果不保留 uv：元素是白模 + 纯色材质，没有贴图（这是功能定义，不是缺口）。

## 几何朝向

Y 向上：柱 / 锥 / 管 / 胶囊 / 缆一律 Y 轴；扁平截面（齿轮、挤出文字、轮廓挤出）
一律沿 **+Z** 拉伸、正面朝 +Z。混着来的表现是「加了三个元素，两个躺着」，不报错。

## 草稿 → 代码片段

`codegen.ts` 里两档：能用 three 构造器表达的形状生成**可读的一行**（`new THREE.BoxGeometry(...)`），
生成式几何与布尔**烘焙成顶点**（base64 Float32）。后者改不了参数 —— 要改形状回草稿改完再转。
超过 `THREE_CODE_MAX_CHARS` 直接拒绝转换并说明原因，不要生成一份被截断的代码。

## 3D 文本与轮廓挤出

渲染侧不认字体（同步路径 + HarfBuzz 是异步的），所以文本节点存的是**轮廓路径**
（`node.path`，在编辑器里用 `ui/layout3d/text-path.ts` 转好）。代价：改字要回编辑器重转；
好处：换台机器打开不依赖本机字体。

三个坑，都在 `geometry.ts::shapesFromPath` 里：

1. **不要翻 y**。HarfBuzz 的轮廓是 y 向上，与 three 的世界一致；按「SVG 是 y 向下」
   去 `-y` 会把字上下颠倒，还顺手把绕向反过来。
2. **不能用 `path.toShapes()` 判洞**。它看绕向，而字形轮廓的绕向来自字体，
   实测 HarfBuzz 的输出在它眼里全是实心 —— A / R / O 的内腔被填死。
   这里用**包含关系**（奇偶层数）判，对 SVG 图标里的环形同样成立。
3. **判包含的探针点不能取重心**。环形（外框 + 内孔）的重心落在孔里，外框会被
   算成「被内孔包住」，整条路径一个形状都不出（实测矩形带方孔直接返回 0）。
   取三个等分顶点，任一在对方内部即算被包住。

曲线**不重采样**：子路径的 `curves` 直接搬进 `Shape`，段数由 `ExtrudeGeometry`
的 `curveSegments` 统一控制（text3d 6 / extrude 9）。曾经按 24 段重采样成折线，
一个 8 字标题就是 7000 多个面。

## Agent

`layout3d` 工具集（`artmatic_layout3d_read` / `_edit` / `_convert`），**默认不公布**
（`mcp/toolsets.mjs`）。纯逻辑在 `agent/layout3d-ops.ts`（`applyLayoutEdit` /
`layoutEditFromArgs` / `layoutReadView`），三个入口（应用内 Agent、MCP 网关、
未来别的宿主）共用同一份入参解析 —— 各写一份的形态是「应用内能加、网关说没这个参数」。
