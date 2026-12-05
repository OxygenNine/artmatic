# 排版性能画像与优化候选

> 调研（2026-11-05）。**没有改任何生产行为**：下面所有数字来自临时埋点 + 现成
> `__artmatic.typoRasterize`（与预览同一条 `rasterize` 路径），埋点已移除。
> 复测方法见 §2，改动前先重测一遍（机器不同，绝对值会变，形状不会）。

## 1. 结论

排版吃性能的地方**只有一处**：`TypographyRuntime` 为了得到一帧画面，必须让
snapDOM 把整份文档**重新捕获成一张位图**。

- 单次捕获 **13–30 ms**，其中 **12–14 ms 是空文档也要付的固定开销**；
  内容只加 3–10 ms。分辨率与超采样密度几乎不影响（**不是像素受限**）。
- 动态文档（元素动画 / 镜头关键帧 / 脚本）**每帧一次捕获** ⇒ 33 ms 的预算是
  不够的，天花板就在 30 fps 上下；元素一多、镜头一缩放到 2× 就是 20 fps。
- 静态文档零成本（键里帧号是 `null`，整个片段只烘一次）。**「会动的排版」与
  「不会动的排版」是两个数量级**，讨论性能时必须先分开。
- GPU、上传、JS 建模、字体子集化都不是瓶颈（见 §3 的分项）。

> **2026-12-02 更新**：单靠把 `@zumer/snapdom` 从 3.4.0 升到 3.9.0（不改一行调用代码），
> 单次捕获从 **11–15 ms 降到 5–9 ms**（§7.5）。本篇 §3 与 §6 的数字都是 3.4.0 时代的，
> 引用前先看 §7.5。

因此优化只能在**捕获链的外面**做：**少捕获**（帧率量化 / 把镜头与元素动画
下放到合成器 / 文件级预览代理）、**少排队**（在飞去重）、**让捕获本身便宜一点**
（snapDOM 缓存）。降分辨率、换捕获库、多线程都不解决；**换掉 DOM 捕获路线
（自研渲染器）已明确否决**（见 §4 末尾）。

## 2. 测量方法

- 页面里用 `__artmatic.typoRasterize(doc, w, h, 0)` 串行跑 3 次取中位数；
  它内部就是 `TypographyRuntime.rasterizeOnce → backend.rasterize`，与预览
  `resolve` 走同一个后端、同一份 `buildDocDom`。
- 分段耗时用临时埋点（`fonts.ensure` / `ensureDocImagesFx` / `buildDocDom` /
  `bakeAnimations + runScripts` / `snapdom()` / `toCanvas()` / `shrinkCanvas`）。
- 播放：`appState.play()` 后 2 s 窗口，统计 rAF 次数、`[perf-dom]` 次数
  （= 真正完成的捕获数）与 `playT` 推进量。
- 环境：开发机（4070 Laptop / 8 GB 显存），Chrome headless（rAF 不限帧，
  绝对值偏高；每次捕获的耗时与真实 60 Hz 环境同一量级）。

## 3. 数据

### 3.1 单次捕获的分段耗时（density 1，单位 ms，中位）

| 文档 | 目标尺寸 | fonts | build | snap | toCanvas | 合计 |
|---|---|---|---|---|---|---|
| **空文档** | 1280×720 | 0.2 | 0.1 | **13.2** | 0.3 | **13.8** |
| 空文档 | 1920×1080 | 0.4 | 0.0 | 12.0 | 0.3 | 12.7 |
| 1 文本 | 1280×720 | 0.2 | 0.2 | 18.7 | 1.5 | 20.8 |
| 1 文本 | 1920×1080 | 0.4 | 0.2 | 18.2 | 1.8 | 20.7 |
| 3 图形（渐变/描边/阴影） | 1280×720 | 0.2 | 0.9 | 21.2 | 0.3 | 22.6 |
| 3 图形 | 1920×1080 | 0.4 | 0.2 | 15.7 | 0.3 | 16.6 |
| 3 文本 + 3 图形 | 1280×720 | 0.3 | 0.4 | 22.1 | 2.0 | 24.8 |
| 3 文本 + 3 图形 | 1920×1080 | 0.3 | 0.7 | 29.4 | 1.7 | 32.4 |
| 1 文本（系统字体 Arial） | 1920×1080 | 0.6 | 0.1 | 15.0 | 0.3 | 16.0 |
| 1 文本 + 镜头 2×（density 2） | 2560×1440 | 0.3 | 0.2 | 19.6 | 1.5 | 21.7 |

三个直接读出来的事实：

1. **空文档 13 ms** —— 固定成本 = 「克隆 DOM → 内联样式 → 序列化成
   SVG(foreignObject) → 当图片解码 → drawImage」这一整趟，与内容无关。
2. **1280 与 1920 差 ≈1 ms**，2560×1440 的 density 2 也只贵 1–2 ms ⇒
   **不是像素/带宽受限**，是「每次都新建一个图片文档并重排一次」的固定成本。
3. 内容线性但斜率小：3 文本 + 3 图形比 1 文本多约 6–10 ms。

其余分项都很小：`buildDocDom` 0.2–0.9 ms、`fonts.ensure` ≈0.3 ms、
`ensureDocImagesFx` ≈0、`shrinkCanvas` ≈0.1 ms；`texImage2D` 上传
（1056×594）**0–1.2 ms**，而且是异步的。

### 3.2 snapDOM 自己的持久缓存（`cache` 选项）

`cache: 'disabled'`（我们现在的设置）每次捕获前清空 snapDOM 的
持久 style/resource 缓存；`'soft'` 复用。只改这一个词，`snap` 段：

| 文档（1920×1080） | disabled | soft |
|---|---|---|
| 空文档 | 12.0 | 7.8 |
| 1 文本 | 18.2 | 7.3 |
| 3 图形 | 15.7 | 9.0 |
| 3 文本 + 3 图形 | 29.4 | 17.0 |
| 1 文本 + 镜头 2×（2560×1440） | 19.6 | 8.5 |

≈**2×**。把 26 条排版 E2E（含「同参数同结果」「两次导出同一帧字节一致」
「动画真的被 seek 到 t 上」）全部跑在 `'soft'` 下也全绿 —— 但见 §4 A0 的风险。

### 3.3 真实播放

2 s 窗口、时间轴上一个带镜头关键帧的排版片段在播放头下：

| | rAF | 完成的捕获 | playT 推进 |
|---|---|---|---|
| `cache: 'disabled'` | 142/s | 25 次（12.5/s） | 1.70 s / 2.00 s（85%） |
| `cache: 'soft'` | 213/s | 18.5 次（p50 15.5 ms） | 1.71 s / 2.00 s（85%） |

两点：**播放头只有 85% 实时**（重排版把主线程拖慢，`playT` 是 rAF + dt 推的），
以及捕获链在预览尺寸下大约每秒 25–65 次（取决于缓存开关与争用）——
这就是「30 fps 顶天、视差 20 fps」的来源。

## 4. 候选方案

按「收益 / 成本」排序。编号供讨论用，不代表实施顺序。

### A. 小改动（当天可做）

- **A0｜`cache: 'soft'`**：单次捕获 ≈2×（§3.2）。一行改动。
  **风险**：缓存对我们是黑盒。最可疑的是**图片素材**——同一个 `resolveImage`
  URL 若在磁盘上换了字节（linked 素材原地修改），可能拿到旧图。
  建议先补一条「换图后必须重烘」的 E2E 再开，并记住 `'soft'` 是 v3 的默认值、
  我们当初选 `'disabled'` 是为了躲「上一帧的样式」。
- **A1｜别排无效捕获**：`inflight` 现在按**精确键**去重，播放时 30 fps 会给
  30 个不同的键各排一次捕获。改成「同一 `(doc, size, 模式)` 已有在飞就跳过」，
  主线程只按**能完成的速率**烘，其余帧继续用 `latest` 顶上。
  收益：帧率不变，但**交互不再被排满**（现在一半的 rAF 时间花在白排的捕获上）。
- **A2｜播放时跳过超采样**：`density` 只在「暂停/静止」时用 2×，播放中恒为 1。
  省 1–2 ms + 一次 4× 面积的 canvas（内存/上传），画面只会略软。

### B. 少捕获（中等改动，收益 2–10×）

- **B1｜帧率量化**：动画文档按 `floor(frame / 2)` 烘焙（15 fps 的排版层），
  **键与 `localSec` 都用同一个量化后的 t**（保证确定性、不出现「图像相位与
  播放头不同步」）。捕获次数直接减半。可做成偏好（30 / 15 / 10）。
  **代价**：脚本拿到的 `ctx.t` 也是量化值，必须在能力清单里说清。
- **B2｜把镜头下放到合成器**（专治视差）：同一 `depth` 的层，镜头是一个
  **相似变换**（平移 + 旋转 + 缩放）。把它从「烘进位图」挪到「合成器的四边形
  矩阵」，镜头动画时**一次捕获都不用**，还能顺带解决导出时的逐帧烘焙。
  前提条件（按工作量）：① compositor 的 `placeLayer` 支持四边形旋转（现在
  只有平移/缩放）；② 按「片段内最大 zoom」烘一次（内存换时间，注意
  `capacity.ts` 的位图上限）；③ 画布外留边（overscan），否则摇镜头会露边。
  **限制**：元素 `depth` 不同时要拆成 N 层（每个 depth 一个四边形）。
- **B3｜把元素动画下放到合成器**：元素动画（transform / opacity 类）现在也是
  烘进位图。理论上每个元素一个四边形就能交给 GPU —— 这就是「排版图层化」，
  是 B2 的一般化版本。工作量大于 B2（要拆层、要处理混合模式与层叠顺序、
  阴影/滤镜仍得烘焙）。

> **「换掉 DOM 捕获路线」（自研 GL/排版渲染器）已明确否决**（2026-11-06）。
> 排版复用 HTML + CSS Animation + snapDOM 的全部价值就是**不维护一个 HTML
> 渲染引擎**：真要自己画文字与图形，等于手搓连字/行盒/混合/滤镜/富文本，
> 或者让 Artmatic 同时维护两套排版子系统。所以优化只能在这个捕获链的**外面**
> 做（少捕获、少排队、缓存），不许换成「另一条渲染路径」。

### D. 文件级预览代理（讨论中，2026-11-06）

思路（用户提的「邪恶方案」）：排版一段时间没改动，就把**排版片段覆盖的时间段**
烘成一段低码率 MP4 落在工程目录里；播放时直接解码这段视频，不再逐帧捕获。

**数字（本机实测外推）**

- 收益：捕获 13–30 ms/帧 → 解码一帧 H.264 约 0.5–2 ms（`video-source.ts`
  已有「按 t 取帧 + 有界纹理缓存」）。拖动播放头同样受益（20 ms → 2 ms/帧）。
- 体积：按**当前预览渲染尺寸**（1056×594）而非它的 50% —— 文字是内容的全部，
  砍分辨率就是砍唯一的清晰度来源。30 fps、1.5–3 Mbps：
  每 8 s ≈ 1.5–3 MB，60 s ≈ 11–22 MB，3 min ≈ 34–67 MB。「十几到几十 MB」成立。
- **预渲染时间 ≈ 1:1 实时**（240 帧 × 13–30 ms ≈ 3.5–7.5 s / 8 s 内容，A0 之后
  约 2:1）。也就是**第一次播放是亏的**，第二遍起才赚 —— 这与「改完反复审阅」
  的实际用法对得上，但必须接受「空闲时占用 CPU 与片段等长」。

**三个硬约束（都不是调参能绕开的）**

1. **alpha**：H.264 没有 alpha，而排版层要叠在别的片段之上。两条路：
   - VP9-alpha（WebM）：浏览器能放，但 **WebCodecs 解码是否保留 alpha 需要先做
     spike 验证**（`mediabunny` 能否写也是问题）；
   - **颜色 + 辅助 alpha 视频**（把 alpha 存进第二路的亮度），着色器里相乘。
     确定可实现、码率 ×2；透明处的 rgb 本来就是 0，边缘不会出现黑边。
   若不接受，就只能烘**整帧**（= 范围内所有轨道合在一起，DaVinci 的 render in
   place），下层任何改动都失效。
2. **失效**：编辑即失效。它只对「改完 → 反复审阅」有效，对正在调参的人是纯负担。
   需要：空闲 1–2 s 才启动、可取消、任何编辑立刻丢弃、绝不阻塞预览。
3. **有损**：文字是编码器最不擅长的内容，1–2 Mbps 的标题卡会有蚊噪/振铃。
   宁可码率放到 3–5 Mbps（体积翻倍），也别让用户觉得「预览变糊了」。

**架构落点比想象中顺**（这也是它值得考虑的原因）

- 编码：复用 `runExport` 的逐帧驱动 + `frame-sink`（WebCodecs），只是 source 换成
  「只糊这一层」、sink 换成写缓存文件；
- 解码：复用 `engine/video-source.ts`；
- 命中：`TypographyRuntime.resolve` 加一条「代理命中」分支，返回同一个
  `SourceTexture`；
- 键几乎现成：`docHash | 尺寸 | 模式盐`（上一轮为缺帧回退拆出来的桶键）**但要补
  `doc.camera` 与 seed / fps** —— `docHash` 刻意不含相机（逐帧视差由第 5 段表达），
  而段缓存需要「基准相机」也进键。
- 工程目录多一个 `cache/preview/`：`analysis/`（音频分析 + 缩略图）已有「派生物
  放工程目录」的先例；要进 `PROJECT_DIRS`、写进 `src/project/AGENTS.md` 的
  「可丢弃」清单，默认关闭 + 体积上限 + 一键清除，打开/保存绝不碰它。

**判断**：可行，但**顺序上排在 A0 / A1 / B1 之后**。这三条把 20 ms 压到约
5 ms/帧均摊，30 fps 大概率够用；如果压完仍不够（重排版、慢机器、长片段），
再用文件代理 —— 它的前置成本（alpha 方案 + 缓存治理）和收益面（只对重复审阅
有效）都不如前三条。

一个更小也更准的变体：**代理只用于播放与拖动，暂停永远走精确位图**（现在暂停
本来就命中缓存）。这避免了「拿压缩图判断排版」的最坏情况，成本不变。

### B2 落地（2026-11-18，已实现）

**B1 / B3 不做**。B1（帧率量化）在 A 之后只剩「把 20 fps 拉到 30 fps」这一档收益，
代价是脚本的 `ctx.t` 变成量化值；B3（元素动画图层化）要按元素拆四边形，
混合模式与层叠顺序都得在合成器里重做一遍，而元素动画已经能吃满 20–30 fps。

B2 不是「镜头改成矩阵」，而是**把镜头从「烘进位图」挪到「placement 的一次相似变换」**。

#### 为什么不需要新着色器

`placeLayer` 的参数是 `(u_center, u_drawSize, u_rot)`，三者合起来就是一个相似变换。
镜头的 `A_d` 也是相似变换，所以两者可以合并成一次 placement：

```
q ∈ 文档坐标（y 向下，与 CSS 同向），o = 画布中心，C = 片段自己的摆放中心
k = 片段 fit 后的缩放比（drawSizeFor 用**可见画布**算）
屏幕 = C + k·R(−rot)·t + k·s·R(−rot−φ)·(q − o)
```

**符号是实测出来的，不是推的**：placement 的 `u_rot` 在屏幕上**逆时针**为正
（`layerUvToFrameUvGl` 的 `[[c,−s],[s,c]]` 作用在 GL 的 y-up 上），而镜头 `φ`
与 CSS 一样**顺时针**为正。所以角度相减、平移过 `R(−rot)`。写成相加时纯平移
仍然对得上，只有带角度才整块绕反 —— `tests/unit/typography-camera-live.test.ts`
用「同一文档点在两条路上的屏幕坐标逐点相等」钉住了它。

`placement.frag.ts` 一行都不用改。

#### 三个方案里没写、但绕不开的前提

1. **要按「连续段」拆层，不是按 depth 分桶**。分桶会把层叠顺序变成「按 depth 排序」，
   与 `doc.elements` 的 DOM 顺序不再是同一件事。连续段（同一 depth 的相邻元素算一段）
   保住了顺序，而源叠加是可结合的 ⇒ 逐像素等价（唯一例外见下条）。
   代价：N 段 = N 张全画布位图 + N 次捕获（一次性，之后镜头动多少帧都不再捕获）。
   `N > MAX_LIVE_RUNS`（4）退回烘进位图。**分段按 depth 而不是「当时的视差」**：
   分段结构进缓存键，必须跨帧稳定。
2. **非 `normal` 的 `mix-blend-mode` 会让拆层不成立**：它的背景板可能在别的段里。
   任一段里有非 normal 的混合模式 ⇒ 整份文档退回烘进位图（不做部分拆层）。
3. **overscan 不是可选项**。现在的语义是「元素先按视差变换、再被画布矩形裁掉」，
   所以**静置在画布外的元素会被镜头摇进来**。整层缩放做不到这件事——位图里没有
   画布外的像素。需要的边距 = `A_d⁻¹(画布)` 的外扩量沿整条镜头轨道取最大。
   zoom 下限是 5%（20× 外扩），必须封顶：**每边 ≤ 画布长边的 50%**，超了整条片段
   退回烘进位图（不做逐帧切换，避免同一片段里两条路径来回切）。
   留边按 **64 px 量化**后再进键 —— 不量化的话拖一下 zoom 滑杆每跨一个像素就重烘一遍。

#### 清晰度决定了它必须是「两个模式」

烘进位图时 `cameraDensity` 允许按最大 zoom 超采样到 2×，位图缩回目标尺寸后
是「按放大后的尺寸 1:1 出图」。下放到合成器之后位图是静置尺寸，zoom 2× 就是
GPU 双线性放大 —— 而**直通 alpha 的位图被线性放大时字边会有一圈很淡的暗边**
（正是 `dom-snap.ts::shrinkCanvas` 存在的理由）。所以：

| 模式 | 位图 | 何时 |
|---|---|---|
| `exact` | 镜头烘进去，density = `rasterDensity(...)` | **暂停、拖动播放头、导出、`rasterizeOnce`** |
| `live` | 无镜头，按 depth 段拆，density 恒 1 | **只在播放中** |

`live` 不进导出：成片要的是清晰度，为省几秒把最终画面降质不划算（导出仍逐帧
`prewarmFrame` 捕获）。播放中 zoom ≠ 1 时字边略软、且有上面那圈暗边，一暂停立刻
回全质 —— 与 A2 的「播放降密度、暂停回全质」同一个取舍。

#### 选路（`runtime.ts::buildLivePlan`）

五条否决，每条都对应一种「不报错」的失效：没有镜头轨道（换路只赔清晰度）、
元素动画 / 脚本 / 插件钩子（位图逐帧变 ⇒ 分段把 1 次捕获变 N 次）、非 normal 混合、
**一个组合的成员被拆到两段**（底板会画两次，每次只框住半个组）、留边超上限。

计划按 `clip.source.doc` 的对象身份缓存在 `WeakMap` 里：`withCameraAt` 每帧返回新对象，
拿它当键等于没有缓存。

#### 落点

| 位置 | 改动 |
|---|---|
| `typography/camera.ts` | `depthRuns`（连续段）、`parallaxMargin`（`A⁻¹(画布)` 的四边外扩量） |
| `typography/camera-tracks.ts` | `cameraMarginOverTrack`（沿轨道采样取最大） |
| `typography/cache-key.ts` | `docHash(doc, ignoreCamera)`：镜头轨道不进哈希 ⇒ 拖 zoom 不重烘 |
| `typography/runtime.ts` | `buildLivePlan` / `resolveLive` / `scheduleLive`；**段不齐 = 这层这帧缺席**（不画半截，否则摇镜头时元素逐个浮现） |
| `typography/render-dom.ts` / `css.ts` | `cover`：外套一层 `typo-cover` 捕获盒，`.typo-doc` 改 `overflow: visible` 并按留边偏移；段子集靠过滤 `elements` 得到 |
| `typography/backends/dom-snap.ts` | 透传 `cover` |
| `engine/compositor.ts` | `SourceTexture.layers` + `placeCameraLayers`（三段式累积：GL 不许读写同一张纹理）；单段仍走原来的单 pass，逐字节不变 |
| `engine/placement.frag.ts` | **未改** |

#### 守卫

- **单测**（`tests/unit/typography-camera-live.test.ts`）：同一文档点在「镜头烘进位图」
  与「段位图 → placement」两条路上的屏幕坐标逐点相等（1e-9），含「片段自己也有旋转
  与非居中摆放」与「需要留边的拉远」；另一条钉「画布矩形的整块原像都落在留边内」。
- 分段本身：交错景深不合并、隐藏元素不占段、缺省 depth 与 depth 0 同段。
- 留边：推近为 0、拉远按 1/s、纯摇按平移量、整条轨道取最大。

#### 不做什么

- 不引入四边形矩阵，不改 placement 的着色器协议。
- `live` 不进导出、也不覆盖 > 2× 的 zoom 清晰度。
- 编辑器**继续用 CSS transform**：舞台是活 DOM，编辑要即时、命中 / 手势逆变换都
  依赖 `parallaxCss`，而 `rasterize` 一次 13–30 ms。合成器那条路只能是它的等价实现。
- 暂不做「拖动播放头也走 live」：`isPlaying` 之外的时机要不要换路，等实际体感再定。

### D2. 已确认无效 / 不要做

- **降分辨率 / 降预览画质**：1280 与 1920 只差 1 ms。`previewScale` 只省显存与
  上传，不救帧率 —— 别把它当性能开关宣传。
- **只截可见区**：版式本来就只在画布内，收益≈0。
- **Worker / OffscreenCanvas**：snapDOM 需要真实 DOM，`foreignObject` 排版
  在 worker 里跑不起来。
- **并发多张**：后端是串行链（`host` 共享，见 `backends/dom-snap.ts` 的注释），
  且每张都有 13 ms 固定成本，拆开只会更慢。
- **换捕获库**（html2canvas 等）：固定成本来自「SVG + 图片解码」这条路线本身，
  换库改变不了形状。
- **`@zumer/snapdom-stream`（逐盒补丁）**：要求 host 有不透明底色、且变更点到根之间
  没有 `transform`/`opacity`/`filter`/混合 —— 排版层是透明画布上整幅逐帧变形，两个
  前提同时不成立，每帧都退化成整帧（还要多付一次全树 rect 采样）。见 §7.1。
- **`snapdom-plugins/video-export`（MediaRecorder）**：墙钟录制，与 §1.1 / §1.3 冲突。
  见 §7.2。
- **`engine: 'html-in-canvas'`**：官方标注比 svg 慢（35 ms vs 3 ms），且对
  `width`/`height`/`outerShadows` 一律回退 —— 我们的调用 100% 回退。见 §7.4。

## 5. 建议

1. **A0 + A1** 先落地：一个词 + 十几行，捕获量减半、交互不再被排满；
   A0 需要补一条「换图后重烘」的守卫。（2026-11-06 已落地，见 §6）
2. **B1** 作为用户可见的偏好（「排版预览帧率」），对 20 fps 的视差最直接，
   且实现只需一个量化函数 + 键里换值。
3. **B2** 取决于产品判断：视差如果是重点功能，它是唯一能让镜头动画「几乎
   免费」的方案；否则不值得为它改 compositor。
**不做的事**：换掉 DOM 捕获路线（自研 GL 渲染器 / 第二套排版子系统）——见 §4 末尾。

## 6. 落地与复测（2026-11-06，A0 / A1 / A2，未做 B）

三处改动，都在捕获链的外面，**没有动渲染路径**。

> A1 的实现比本节原来的描述更保守：去重槽位是 `片段 id|位图尺寸`，不是
> 「(doc, 尺寸, 模式)」桶。原因是**同一份文档可以被两条片段各用一次**（复制出来
> 的标题卡，起点不同、时间上重叠），它们同桶却是两个不同的 `localSec` ——
> 按桶去重会让其中一层显示另一层的那一帧。桶里「同一条片段的别的帧」才是
> 该跳过的过期候选。

| 编号 | 落点 | 内容 |
|---|---|---|
| A0 | `backends/dom-snap.ts` | `cache: 'disabled'` → `'soft'`（复用 snapDOM 的持久 style / resource 缓存） |
| A1 | `runtime.ts::schedule` | 预览的异步烘焙**同一层只留一单**：去重槽位 `片段 id\|位图尺寸`，已有在飞就跳过 |
| A2 | `camera.ts::rasterDensity` + `runtime.ts::densityFor` | 超采样密度策略：播放中恒 1，导出 / 一次性烘焙永不降 |

### 6.1 复测方法

`.codebuddy/tmp/2026-11-06/perf.mjs`（同脚本跑改前 / 改后，各自 `vite build` +
`vite preview` + 无头 Chrome，视口 1600×900 ⇒ 预览渲染尺寸 878×494）：

- 单次捕获：`typoRasterize(doc, 1280, 720, t)` 串行 6 次取中位数（前两遍预热丢弃）。
  ⚠️ 这个接口自带 `getImageData` + 全像素循环，实测 **≈3ms** 固定开销也在计时里，
  所以绝对值比 §3.1 高约 3ms，**只用于前后对比**。
- 播放：`appState.play()` 后 2.2s 窗口，读 rAF 次数、`typoStats().rasters` 增量、
  `typoStats().pending`（新增读数：在飞单数）。
- 文档：一个带镜头 zoom 关键帧（1→2×）+ 三份文本（`depth = 1`）的排版片段，
  叠在 demo 的其余轨之上 —— 就是 §3.3 那条「视差最费」的场景。

### 6.2 单次捕获（ms，中位，含 ≈3ms 回读）

| 场景 | 改前 | 改后 | |
|---|---|---|---|
| 空文档 1280×720 | 16.4 | **11.5** | −30% |
| 3 文本（静态） | 34.2 | **22.8** | −33% |
| 3 文本 + 镜头 2×（density 2） | 37.6 | **28.8** | −23% |
| 同上，density 1（A2 的对照） | 31.5 | **23.0** | −27% |

A0 的收益与 §3.2 的预测（≈2×）方向一致、幅度小一些：本表是**整条 `rasterize`**
（含 `buildDocDom` / 字体 / canvas 回读），不是 snap 段。

密度本身的代价也读得出来：`density 2` 比 `density 1` 贵 **≈6ms**（改前 6.1、
改后 5.8）—— 这就是 A2 在播放中每帧省下的量。

### 6.3 播放（2.2s 窗口，两次独立测量）

| | 改前 | 改后 |
|---|---|---|
| rAF / s | 88 / 88 | **149 / 145** |
| 完成的捕获数 | 70 / 86 | 82 / 116 |
| 在飞队列 max（`pending`） | 8 / 19 | **2 / 2** |
| `playT` 推进 | 1.94 / 2.17 s | 1.92 / 2.18 s |

（改后这一列另一次独立测量是 142 / 161 rAF/s、91 / 98 次捕获、`pending` 2 / 2 ——
形态一致，绝对值随机器负载浮动。）

三件事：

1. **主线程的自由帧多了 60–80%**（88 → 142/161 rAF/s）。这是「交互不再被排满」
   的直接读数 —— A1 之前队列一路涨（结束时有 19 单还排着，约等于 0.7s 的
   主线程尾巴），之后恒等于在屏的排版层数。
2. **完成的捕获数反而变多**（70 → 91）：A1 之后每一单都是「此刻真的要的」，
   不再有排队等着被丢弃的活；单子变便宜（A0/A2）之后吞吐自然更高。
3. **`playT` 推进没变**，因为它由音频时钟推进、**丢帧不会让它变慢**。
   所以「播放更实时」不是这三条的收益 —— 收益是「同样的画面，主线程空出来了」，
   以及拖动播放头 / 调参数不再和烘焙抢主线程。

### 6.4 守卫

- **A0**：`tests/e2e/typography-image-fx.spec.ts`「同一 assetId 换字节后必须重烘出
  新图」。已验证：把 `putImageAsset` 改成「有旧 URL 就复用」→ 该用例变红。
  它钉的是 `'soft'` 安全的前提（**换字节必须换 URL**），不是缓存实现本身。
- **A2**：`tests/unit/typography-camera.test.ts` 的「超采样密度策略」六条 ——
  播放降 1 / 导出不降 / 一次性烘焙不降 / 没人吃镜头恒 1 / 按 `rasterEdge` 夹 /
  缩小不涨。
- **A1**：没有专用守卫（它的失效形态是「变慢」，不产生错像素）。读数在
  `typoStats().pending`，E2E / 手工验收时看它有没有一路涨。

### 6.5 重跑过的回归

`typography` / `typography-export` / `typography-script` / `typography-anim-target` /
`typography-image-fx` / `typography-camera` / `typography-camera-keys` /
`typography-3d` / `typography-text-path` / `typography-props` / `typography-font` /
`typography-selection` 共 **66 条 E2E 全绿**；A1 改成槽位去重之后又重跑了
camera-keys / camera / export 那 19 条（`typography-ribbon` 这类纯 UI 用例没跑）。
单测：`typography-camera` + `typography-cache-key` 全绿。

---

## 7. SnapDOM 3.5–3.9 的插件与引擎评估（2026-12-02）

调研对象是**已发布的包**，不是官网文案：`@zumer/snapdom@3.9.0`（我们在 3.4.0）、
`@zumer/snapdom-stream@1.1.0`、`@zumer/snapdom-vector@1.0.4`、
`@zumer/snapdom-plugins@6.0.1`。判断都回到源码与类型声明。

### 7.1 stream：加速的不是「每帧截图」，是「每帧只截变了的那一块」

机制（`@zumer/snapdom-stream/src/stream.js`）值得先讲清，因为它决定了适用面：

- 第一帧是一次完整 `snapdom()`；之后每个变化（MutationObserver / 输入 / hover /
  运行中的动画）被归到「最近的一个能独立重绘的盒子」，**只截那棵子树**，按它上一次的
  矩形 `drawImage` 到画布上；
- 归不到盒子时退成「窗口」：用 `clip` 截住变化所在的那个盒子（含底下所有绘制）；
- 再退不了就是**整帧**：`reason` 说明原因（`root resized`、`no host for <div.x>` …）；
- 空闲时的 keyframe 每 2 s 补一次整帧，用来治「变化追踪没看到的那些像素」。

它自己的数字（1000 px 网格、每帧一张卡在变、中位）：400 张卡 Chromium 整帧 11.7 ms /
补丁 4.2 ms；2000 张卡 52.9 / 4.9。**补丁成本跟变化盒子的大小走，不跟页面走。**

#### 两个前置条件，我们一条都不满足

`hostFor()` 里有两句就是这个插件的适用边界：

```js
// 变更点与根之间不能有「效果」，否则这个盒子截出来贴不回去
for (let i = 0; i < chain.length; i++) if (hasEffect(styles[i])) start = i + 1;
// 能当 host 的盒子必须有**不透明**底色
if (!opaqueColor(cs.backgroundColor)) continue;
```

`hasEffect` = `opacity < 1` / `filter !== 'none'` / `transform !== 'none'` /
`mixBlendMode !== 'normal'` / `mask-image` / `clip-path` / `backdrop-filter`。
另外 `chain` 的**上界就是传给 `stream()` 的那个根**（不含根）。

对上我们的 DOM：

| 我们的结构 | 命中哪一条 | 结果 |
|---|---|---|
| `.typo-box`（`target: 'box'`，**缺省**）+ `transform:translateX(…)` | 变更点到根之间第一个节点就有 `transform` ⇒ `start` 越过它，往上到根之前再没有节点 | `hostFor` → null ⇒ **整帧** |
| `.typo-anim`（`target: 'content'`）同理 | 同上；只有外壳恰好有 `boxFill` 时那一层才可能当 host | 多数整帧 |
| 文字 / 图形（无 `boxFill`，`backgroundColor` 透明） | `opaqueColor` 恒假；`regionFor` 还要求「子树不出框」，文字溢出也不满足 | **整帧** |
| 元素带 `filter: drop-shadow(…)`（阴影预设） | `spreads()` 一票否决 `regionFor` | **整帧** |
| 排版层根 `.typo-doc` | 捕获时就是 `backgroundColor: null`（透明层**必须**如此） | 「不透明底」这一档根本不存在 |

一句话：它假设的是**不透明页面上局部变化的 UI**，而排版层是**透明画布上整幅逐帧变形**。
两个前提同时不成立，退化路径就是常态路径。

退化之后不是「一样快」而是**更慢**：整帧那条路 = `capture(element, {fast:'auto'})` +
`decode(res.url)` + `drawImage`，与今天的 `snapdom()` 同一趟；额外还要付
`snapshotLayout()`（`querySelectorAll('*')`，每个节点一次 `getBoundingClientRect` +
`getComputedStyle`）和每帧的变更归并。文档里两个节点、三层嵌套就是几十次样式读。

**`streamTexture(gl)`** 省的是**上传**（WebGL2 下按脏矩形 `texSubImage2D`，demo 是
4% 面积），而我们的 `texImage2D` 实测 0–1.2 ms（§3.1）。为它改合成器的纹理路径不划算。

### 7.2 video-export：`MediaRecorder` 走墙钟，与导出契约直接冲突

`toMp4()` = `canvas.captureStream()` + `MediaRecorder`。官网自己写了
「MediaRecorder uses a real-time clock, so slow captures can stretch duration」。
我们这边的三条硬约束全踩：§1.1（导出是紧循环、不许第二个时钟）、§1.3（同 t 必须同
像素）、alpha（H.264 没有）。**不是性能方案，也不能当导出方案。**

唯一可能的用处是内容功能（「把这张标题卡导成一段 MP4 发人」），而我们已经有更好的
`export` 通路（WebCodecs + 可控帧数 + 可控码率）。不做。

### 7.3 vector：不是性能，是**一个现在做不到的功能**

`toVector()` 输出**可编辑** SVG（文字是真 `<text>`、按浏览器的换行逐行给 baseline，
矩形是 `<rect>`），`toFigma()` 直接进剪贴板。对我们的意义只有一处：
`typography/element-export.ts` 现在**文字只能转轮廓**（HarfBuzz），形状才走 SVG；
`vector()` 能让文字保持文字。它覆盖的 CSS 面（渐变 / 边框 / 圆角 / 阴影 / 变换 /
裁剪 / 图片 / `-webkit-text-stroke` / `background-clip:text`）几乎正好是我们的功能集。

但要接受它写明的限制，其中三条会咬到我们：

- 3D 变换被**压平**成 2D 投影（我们支持元素级 3D 变换）；
- `conic-gradient` 变成 128 个楔形（我们有取色卡 / 圆锥渐变）；
- 阴影的 `spread` 用 `feMorphology` 近似，四角是矩形核；
- 只有 Chromium 被验证过（我们本来就是 Chromium only，这条不算代价）。

两个前置：核心要 **≥ 3.8.3**（我们是 3.4.0）；`vector()` **会挂起捕获 memoization**，
只能按次注册（`snapdom(el, {plugins:[vector()]})`），不能全局注册 —— 全局注册等于给
每一次排版捕获加一趟它用不上的活。

**它一点性能都不给。** 与本轮的性能目标无关，单独当功能项排期。

### 7.4 `engine: 'html-in-canvas'`（3.6.0 起进默认构建）：官方说它更慢

类型声明原文：「It is not the default because the native paint waits for a rendering
update (about 35 ms on a small card, where svg takes 3)」。而且它对我们这种调用
**100% 回退**：`width`/`height`、`outerShadows`、`clip`、被变换的祖先、`body/html` 根
都回退到 svg 管线，而我们恰好传了 `width`/`height` 和 `outerShadows: false`。

进 D2 黑名单，别为它改调用方式。

### 7.5 3.4.0 → 3.9.0 里真正值得做的那一件事

CHANGELOG 在这一段里密集地动了**捕获的固定开销**，而且针对的正是我们的形态：

| 版本 | 条目 |
|---|---|
| 3.8.2 | `profiling-derived speedups for first and later captures` |
| 3.7.6 | `cut per-node work across the capture pipeline`、`faster recaptures after a mutation` |
| 3.8.1 | `a document is scanned once its captures can pay for it`、`skip a Google Fonts sheet whose families the capture does not use` |
| 3.8.0 | `build the style key with one lookup per property and no sort`、`compress: draw an image the page has decoded` |
| 3.5.0 | `leave out webfont families the page never drew`、`embed a near-weight face only where it can paint` |
| 3.7.0 | `hand the page a task once queued captures spend a slice`（时间切片，削减**阻塞**而非总时长） |

「每节点开销」「style key 不再排序」「只嵌入真正会被画的字体族」都在 13 ms 的固定
成本里面，而我们是**大 DOM + 中文字体子集**，正好是这些优化的靶心。

#### 实测（2026-12-02，已升到 3.9.0）

只改 `package.json` 一行，`src/` 一个字节没动。三个文档都取自示例工程真实的标题排版
（`core/demo-project.ts::titleDocument`：2 文本 + 1 图形，1920×1080，150 px 字、
`letterSpacing 16`），`heavy` 是把三个元素各克隆一份（**4 文本 + 2 图形**）。
单位 ms，中位，每组 7 次采样；两种版本各跑 3 轮，取 3 轮中位数（机内抖动约 ±10%）。

| 文档 | 尺寸 | 3.4.0 | 3.9.0 | | |
|---|---|---|---|---|---|
| 空文档 | 1280×720 | 11.5 | **5.7** | −50% | 2.02× |
| 空文档 | 1920×1080 | 10.6 | **5.1** | −52% | 2.08× |
| 标题卡（2 文本 + 1 图形） | 1280×720 | 12.2 | **5.8** | −52% | 2.10× |
| 标题卡 | 1920×1080 | 12.3 | **6.4** | −48% | 1.92× |
| 加料（4 文本 + 2 图形） | 1280×720 | 14.7 | **8.8** | −40% | 1.67× |
| 加料 | 1920×1080 | 15.5 | **8.9** | −43% | 1.74× |

**像素没变**：六个格子的 `sum`（RGBA 全像素和）两版逐字节相同
（`demo@1920` = 36715045、`heavy@1920` = 71652165）。不是「换了更省事的近似」。

内容斜率也变了：3.4.0 里 4 文本 + 2 图形比空文档贵 4–5 ms，3.9.0 里贵 3–4 ms ——
固定成本砍掉一半，内容那部分只小了一点点。

复测方法（脚本在 `.codebuddy/tmp/2026-12-02/perf.mjs`，钩子是 `__artmatic.typoRasterizeMs`）：

- 走 `rasterizeOnce → backend.rasterize`，与预览同一条路；**不含** `getImageData`
  回读（1280×720 上固定 ≈3 ms，混进去会把「快了多少」读小一半，所以那个钩子单独一个）。
- 先整体预热一遍再**交错**取样：顺次跑的话第一个被测文档会替后面所有付冷启动的钱
  （第一版脚本里 `empty` 比 `demo` 还慢，就是这个假象）。
- 变体之间必须重新 `vite build`：dist 是产物，`node_modules` 换了不重建等于没换。

**两条代价**：
- `pnpm-workspace.yaml` 多一条 `minimumReleaseAgeExclude`（3.9.0 发布未满龄，属显式
  放行）；3.9.0 还自带 `skills/` 目录，pnpm 会提示「agent skills awaiting approval」，
  不批就是每次 install 多一行提示，不影响构建。
- 升华之后**不再需要**任何绕过调用方的特殊处理：`cache: 'soft'`、`density`、
  串行链全部照旧。

---

## 8. 剩下的瓶颈在哪（2026-12-02 复核）

### 8.1 靶子已经换了三次，先说清现在打谁

「实时预览靠逐帧截图」这句话在 11-18 之后**已经不成立**：`docs/preview-cache.md` 的
整帧预览缓存打开之后，播放与拖动都走解码（0.5–2 ms/帧），排版捕获被整个绕开。
（0.4.0 起它**默认关**，见 §8.3 末：工程前期调参时烘焙是负担。）

现在还在付 13–30 ms 的只有四处：

| 调用点 | 什么时候 | 该不该付 |
|---|---|---|
| 预览缓存烘焙（`preview-encoder` → `prewarmFrame`） | 空闲时烘一段 | **不该**：这是「为了以后不截」而先截 300 次 |
| 导出（`prewarmFrame`） | 用户点导出 | 该付，但能便宜 10× |
| 编辑器「光栅预览」 | 文档变了且没在播 | 一次，无所谓 |
| 预览未烘焙区间的实时合成 | 刚打开工程 / 刚改过 | 该快，但这靠烘焙解决 |

所以真正被这个优化打到的不是「编辑器预览」，是**烘焙一段带动画的排版**和**导出**。

### 8.2 数字

10 s @ 30 fps 的动画标题卡（2 文本 + 1 图形，元素动画）= 300 帧：

| | 3.4.0 | 3.9.0（现状） | 说明 |
|---|---|---|---|
| 捕获总时长 | 300 × 12 ms ≈ **3.6 s** | 300 × 6 ms ≈ **1.8 s** | 单帧见 §7.5 |
| 烘焙墙钟 | ≈ **12.5 s** | ≈ **12.5 s** | 见下面的限速算式 |
| 捕获占墙钟 | 29% | **14%** | 单帧块从 12 ms 降到 6 ms |
| 整步占墙钟 | ≈ 38% | **≈ 24%** | 再加渲 FBO + 回读 + 构帧的 2–4 ms |
| 导出额外耗时 | ≈ +3.6 s | ≈ **+1.8 s** | 同类画面 |

**那个墙钟是策略常数，不是能力上限。** `core/preview-cache.ts::PREVIEW_BAKE_MAX_FPS = 24`
（`pump` 的间隔 = `max(1000/24, 实测成本 × 3)`）。它的原意写在注释里：一帧烘焙的
主线程成本原本 2–4 ms，24 fps ⇒ 占空比 ≈1/4，240 Hz 屏上也不出现长任务。
**所以「捕获占 14%」是拿捕获去除以那条自己定的 24 fps，不是除以硬件的极限。**

另外 `pump` 挂在 rAF 末尾，间隔还要往上量化到 vsync：60 Hz 屏上 41.7 ms 落在
第 3 个 vsync（50 ms），所以 300 帧实际是 ≈15 s 而不是 12.5 s。

也就是说：**§7.5 的升级之后，烘焙的墙钟由「限速 24 fps」决定，捕获在其中的份额
从 29% 掉到 14%。** 要再快，第一条路不是元素级分解，而是**抬
`PREVIEW_BAKE_MAX_FPS`**（它是纯策略，一行常数；代价是烘焙期间前台占空比上升，
不是画质）。24 → 30 的账：60 Hz 上间隔从 3 个 vsync 变 2 个（50 → 33 ms），
300 帧 15 s → 10 s，整步占空比 24% → 30%。

一句话：**烘焙一条 10 s 的动画排版，1.8 s 是捕获、10.7 s 是让路。**

### 8.3 顺带查到的缺陷：自适应让路量错了区间

`render/preview-encoder.ts::step()` 里 `const start = performance.now()` 在
`await renderer.prepareFrame(project, t)` **之后**，而排版捕获与视频取帧就在那一行
里面。于是 `BakeStep.costMs`（注释写明「主线程成本」）**不含捕获**，`bakeCostEma`
永远停在 2–4 ms，`bakeInterval()` 恒等于 `1000/24`。

后果是那条注释承诺的反面：

> 「内容特别贵（排版每帧 30 ms）时它自动退化成『烘一帧歇 90 ms』」
> —— `core/preview-cache.ts` 对 `PREVIEW_BAKE_IDLE_FACTOR` 的说明

**它不会退化。** 25 ms 的捕获照 41.7 ms 的节奏往上砸，烘焙期间整步占墙钟 67%，
而「烘焙不占前台」是这套设计的第一卖点。这条在 3.4.0 时代是实打实的（§8.2 那列的
捕获块 12–25 ms），3.9.0 之后只是余量变厚了，缺陷本身没变。

修法只有一处：把计时起点挪到 `prepareFrame` 之前。代价是**重排版文档的烘焙变慢** ——
那正是原意（保护前台），但它是行为变化，不是纯修复。

> **已修（0.4.0）**：计时起点挪到 `await renderer.prepareFrame()` 之前，`BakeStep.costMs`
> 现在含捕获与取帧的同步部分。同时预览缓存改成**默认关**（设置页可开）——
> 工程前期「改一个参数看一帧」的工作流里，后台烘焙本来就是纯负担。

> 本节初版（同日早些时候）写的是「300 × 23 ms ≈ 7 s、墙钟 21 s」。那两个数来自
> §6.2 的「3 文本」行，而那一行**含 3 ms 回读**、文档也不同。用 §7.5 的同一套测法
> 量同一类文档，3.4.0 是 12 ms 而不是 23 ms。往上的结论方向不变，量级要按本表读。

---

## 9. 方案：元素级分解（B3 被划掉的那一半）

> **状态：暂缓（2026-12-02）。** §7.5 的纯升级把单次捕获砍到 5–9 ms，捕获占烘焙墙钟
> 从 29% 降到 14%，而剩下的 10.7 s 是**策略**：`PREVIEW_BAKE_MAX_FPS` 这一条常数。
> 分解方案能省掉的只有那 1.8 s。留着这份笔记是为了下次真需要时从这里出发
> （比如排版层数 × 分辨率一起涨、或者导出时长成为卖点），不是为了现在动工。

### 9.1 为什么当时划掉、为什么这条能翻案（若真要做）

B3 原文的否决理由是「按元素拆四边形，混合模式与层叠顺序都得在合成器里重做一遍，
而元素动画已经能吃满 20–30 fps」。两条都不再成立：

1. **合成器已经有了。** B2 落地时给 `SourceTexture` 加了 `layers: CameraLayer[]`，
   `placeCameraLayers` 按 DOM 顺序做 N 次 placement + source-over 累积（三张目标倒手，
   因为 GL 不许读写同一张纹理）。**混合模式是「片段级」的**（在累积完之后整体混进
   acc），所以拆层根本不碰它 —— 这一条是当时担心的主要成本，B2 顺手付掉了。
2. **「够用」是在播放上说的。** 现在播放不吃捕获了，成本全落在烘焙与导出（§8.2）。

而且 `CameraLayer.cam = { scale, rot, tx, ty }` 就是一个**相似变换**，`placementPass`
的 `(drawSize, center, rot, opacity)` 参数与之同构。缺的不是机制，是「谁提供每帧的值」。

### 9.2 分解规则

把「一次整层捕获」换成「**N+1 张小图 + 每帧 GPU 相似变换**」：

- 静态元素按 DOM 顺序合成**连续段**，每段一张全画布位图（复用 B2 的 `depthRuns` /
  `cover` 那套：子集文档 + 留边捕获，一次性）；
- 每个**被动画的元素**单独一张位图，尺寸 = 它自己的盒子（+ 溢出留边），一次性；
- 每帧按段序 source-over 累积，动画元素那几层用当帧采样出来的 `cam` + `opacity`。

段数上限沿用 `MAX_LIVE_RUNS`（4）→ 改成「段 + 动画元素」总数上限。

**六条否决**（每条对应一种「不报错」的失效）：

1. 动画属性不在 `{x, y, sx, sy, rot, opacity}` 里 —— `blur` 是 `filter`，相似变换
   表达不了；任意 CSS 属性（`letter-spacing` / `clip-path`…）同理。
2. 文档里有 `kind:'custom'` 动画（手写 `@keyframes`，内容不可解析）。
3. 有脚本 / 有渲染钩子（`hasRenderTypoHooks`）—— 逐帧任意 DOM 变化。
4. 有动画的元素落在 `groupId` 里且**组的底板**与它在同一段（底板会被画两次）。
   保守做法：组内有动画成员 ⇒ 整份文档退回精确路径。
5. 元素带非 `normal` 的 `mix-blend-mode`（累积那一步做不了混合）。
6. 动画的 `iterations > 1` 或 `direction !== 'normal'` 或 `fill-mode: backwards`
   —— v1 不做相位折叠（`sampleTrackEased` 现在夹在 key 区间上，折叠是另一套语义）。

另外：**v1 不与镜头动画同用**。镜头动画已经有 B2 的 live 路径，两者同时出现 ⇒ 精确路径。
（v2 才把 `parallaxOf(doc, {depth})` 乘进每个元素的 `cam`，那是 §9.3 的自然延伸。）

### 9.3 每帧的变换从哪来

`camera-tracks.ts::sampleTrackEased` 已经是「一条 track 在 t 的值，走逐段缓动」，
而镜头动画与元素动画走的是**同一份 `TracksAnimation` 模型**（`x/y/sx/sy/rot/opacity/blur`
这七个定长通道就是为它定义的，`channelDeclaration` 是唯一的发射处）。所以采样器不用新写。

要新写的只有「通道 → 相似变换」这一步，而它是 `channelDeclaration` 的逆：

```
cam.tx = x, cam.ty = y            （文档 px，绕画布中心为基准）
cam.scale = sx（sy≠sx 时整份退回精确 —— placement 只有一个 scale）
cam.rot = rot（CSS 顺时针为正 → placement 要取负，与 B2 同一处符号约定）
origin：元素 transform-origin ≠ 50% 50% 时，把 (o − RS·o) 折进 tx/ty
```

`transform-origin` 折算是唯一一处「不折就静默错位」的地方，必须单测。

### 9.4 落点

| 位置 | 改动 |
|---|---|
| `typography/compose-plan.ts`（新，纯函数） | 选路六条否决、分段、每个动画元素的盒子与采样通道；单测直接跑 |
| `typography/runtime.ts` | `resolveComposed` + `scheduleCompose`（静态键，与 `resolveLive` 同构）；`keyFor` 的多模式盐加一档 |
| `typography/backends/dom-snap.ts` | 无改动（子集文档 + `cover` 已经支持） |
| `engine/compositor.ts` | `CameraLayer` 加可选 `opacity`（缺省 1），`drawAt` 里乘上；**两行** |
| `typography/cache-key.ts` | 分解计划的哈希（元素子集 + 动画 id 集合），与 `docHash` 同源 |

### 9.5 守卫

- **单测**：`compose-plan` 的六条否决各一条（各喂一份应当退回精确路径的文档），
  以及「分段顺序 = DOM 绘制顺序」（组底板在前、隐藏元素不占段）。
- **单测**：`transform-origin` 折算 —— 同一文档点在「元素位图 + cam」与「精确捕获」
  两条路上的屏幕坐标逐点相等（1e-9），照 `typography-camera-live.test.ts` 那套。
- **单测**：`easeProgress` / `sampleTrackEased` 与 CSS 的对拍（已有镜头那套可直接复用）。
- **E2E**：同一帧走分解路径与精确路径，整幅逐通道 L1 差 < 阈值（元素动画的
  5 个预设 × 3 个 t）。**这条是唯一能抓「顺序/底色错」的守卫，必须在。**
- **E2E**：分解路径下 `typoStats().rasters` 在整条片段内**不涨**（只烘一次）。

### 9.6 不做 / 顺序

- **不做**：把排版换成 GL 渲染器、第二套排版子系统（既有结论，不变）。
- **不做**：v1 覆盖导出。先只在暂停 / 拖动 / 烘焙里用，导出仍逐帧精确 ——
  与 B2 的 `exact`/`live` 同一条纪律。清晰度靠位图按 `rasterDensity` 烘。
- **T0 已完成**（§7.5）：只升依赖，单帧 12 → 6 ms，像素逐字节不变。
- **T1 起的部分暂缓**：`compose-plan` 纯函数 → 接线预览 → 判是否放给导出。
  重启的判据只有一条：**重新测出「捕获占烘焙墙钟的一半以上」**。
  今天它在一条 10 s 的动画排版上占 14%（§8.2），做这件事的收益是 1.8 s。
- **要更快先动常数，别动结构**：`PREVIEW_BAKE_MAX_FPS`（§8.2）现在比任何一次
  捕获优化都值钱 —— 它是策略不是能力，代价是烘焙期间的前台占空比。
  这条留在备忘里没改：抬它等于改产品的后台行为，得单独判一次。
