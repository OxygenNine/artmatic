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
| `generators.ts` | 生成器的**参数目录**（阵列 / 扭曲 / 倒角 / 线框）与三条上限 | 纯 TS |
| `half-edge.ts` | 半边结构（焊点 + 共面合并）、线框铺管、单段倒角 | three |
| `mesh-edit.ts` | 可编辑网格的纯数组操作（删面 / 挤出面 / 压缩顶点） | 纯 TS |
| `bake.ts` | 参数化元素 → 网格节点（**只能动态加载**） | three |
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

## 生成器

生成器是元素的子节点（`kind:'gen'`，住在 `shape.children`），没有自己的变换，
按树序作用：`array`（线性 / 环形阵列）、`twist`（扭转 + 锥化）、`bevel`（单段倒角）、
`wireframe`（沿棱铺管，替掉表面）。参数唯一真源是 `generators.ts`。

- 线框与倒角都要先恢复**多边形的棱**：`geometryToSoup` 按位置焊点，再合并共面三角形
  （UV 球的四边形恰好共面，盒子每个面两个三角也是）。不合并时盒子会得到 18 条棱
  —— 多出来的 6 条是对角线，线框与倒角都会画错。
- 线框 = 每条边一根四棱柱（含端盖，16 个三角/边），端点外扩半个半径让相邻的管在
  顶点处咬住。`sharp` 模式在没有锐边时**退回全部边**（球面就是这种）。
- 倒角是 chamfer（单段）：面沿棱内缩、棱补带、顶点补片。边界边不倒，非流形直接
  放弃并返回原几何。不做多段圆角 —— 那要弧面 + 球面片，收益不成比例。
- 生成结果是一份顶点，缓存 / CSG / codegen 只认最终几何；有生成器的元素在 codegen
  里必须烘焙。上限：阵列 48 份、生成后 24 万三角面，超了减份数并置 `genClipped`。

## 可编辑网格

`bake` 把 shape / bool 变成 `kind:'mesh'`（`pos` + `faces`，面是多边形）。之后几何
不再是参数的函数；名称、变换、材质、父容器里的位置都保留。

- 烘焙走 `geometryToSoup`，所以烘焙出来的是面（盒子的 6 个四边形）而不是三角形。
- 编辑操作是纯数组（`mesh-edit.ts`）：删面、挤出面、移动顶点。界面只负责选中与写入。
- 顶点拖动由 gizmo 牵一个**重心代理**完成；拖动期间视口每帧重建，但**不能重挂 gizmo**
  （`attachGizmo` 会重置 TransformControls 的拖动状态，拖到一半手柄就飞了）。
- 编辑叠加层挂在网格对象下面（局部坐标），点 / 线沿顶点法线外推一个亚像素量；选中
  的点 / 棱不测深度（穿过表面也看得见），未选中的仍然被前面挡住。
- 体积上限：2 万顶点 / 3 万面（存进 project.json）。删面后压缩孤立顶点；挤出 / 删面
  之后面索引会变，选择必须清空。
## 材质与光照

材质只有纯色 / 不透明度 / 金属度 / 粗糙度 / 自发光（功能定义，不是缺口）。
自发光 `#000000` = 关；`emissiveIntensity` 只在标准材质上生效。

太阳与环境光各有颜色。补光色公式在 `build.ts::applyLighting` 与 `codegen.ts` 里
**必须算出同一个值**（`sunColor.lerp(0xbfd4ff, 0.65)`），否则「编辑器里偏暖、导出偏冷」。
编辑器视口把场景设置从重建签名里剔掉，拖颜色只换灯（`syncLighting`），不重建对象树。

**元素式光源**（`kind:'light'`，v4 文档）与上面那两盏是两层：它有**位置**，
点光按距离平方衰减、聚光成锥、平行光按元素自己 `transform.rot` 的本地 -Z 打。
三条会再咬人的：

- **灯的参数不能进视口的「内容」签名**。`nodeSignature` 的 `lightParams:false`
  把整个灯节点跳过，视口改用 `elementLightSignature` + `syncLighting` 重造 ——
  否则拖一次强度滑杆就重建整棵树（含布尔 CSG），拖动卡死。片段渲染 / codegen
  走默认（含全部参数），因为那边本来就要重渲。
- **灯只住在根与组里**。形状只收生成器、布尔是几何容器：塞进这两种节点的灯
  不报错但不会亮（`applyElementLights` 只递归组）。操作层明确拒绝这种父级。
- **方向光 / 聚光的 `target` 必须进同一个父节点**（three 靠「位置 → target」
  定方向），`lightAim` 是 build 与 codegen 共用的唯一朝向算法。

## 草稿 → 代码片段

`codegen.ts` 里两档：能用 three 构造器表达的形状（**且没有生成器时**）生成**可读的一行**
（`new THREE.BoxGeometry(...)`），生成式几何、生成器与布尔**烘焙成顶点**（base64 Float32）。
后者改不了参数 —— 要改形状回草稿改完再转。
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
