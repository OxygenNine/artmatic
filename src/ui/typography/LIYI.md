# src/ui/typography/ Context

<!-- @liyi:note ui-typography-invariants -->
## `src/ui/typography/` 与 `src/ui/ribbon/` 模块不变量

1. **选择、旋转几何与命中闸门**：
   - 单选选中框携带 `frame.rot`，多选走选区 AABB；旋转态缩放必须走 `gestures.ts::startResizeGesture` → `resizeFramesRotated`，禁止使用轴对齐 `scaleFrames`；节点/手柄拖动写入前必须经 `toAuthored(local, pathUnitScale(el))` 换算 authored 坐标。
   - 舞台命中与框选一律走镜头视差后的 `editorState.screenRects(viewDoc)` / `screenFrame`；图形元素再过 `hit-area.ts::isOpaqueAt`（取 `<g> > <path>` 的 `isPointInFill` + 两圈屏幕探针 `PROBE_RADII_PX = [3, 6]`），禁止用 `isPointInStroke` 补容差（nonzero 缠绕会导致圆环中心误命中）。
   - `SelectionLayer` 在文本编辑 / 顶点编辑 / 格式刷 / 画笔 / 拖拽裁剪态下必须隐藏（防吞掉 `pointerdown`）；`quadEditId` 态下仅留外框；选中即按 `editorState.pickElement` 处理组内外两态。
2. **手势事务、单一时钟与文档派生**：
   - 画布手势与属性滑杆严格遵循 `beginGesture → live（store.touch）→ endGesture / cancelGesture`（`gestures.ts`、`actions.ts::liveWrite`），零位移必须 `cancelGesture()`，严禁拖动中每帧 `commit`。
   - 文档写入经 `editorState.commit` 收口并统一执行 `pruneGroups`；因 `TypographyDocument` 为原地可变对象，Svelte 派生（`viewDoc`、`docSize`、图层/关键帧/脚本列表）必须显式 `void appState.version` 并返回新对象或浅拷贝。
   - 排版预览共用唯一工程时钟 `appState.playT`（`background-preview.svelte.ts::bgPreview`）：`seekTo` 走 `appState.seek()`，rAF 检测到外部改动 `playT` 立即 `pause()`；底图工程经 `background-preview.ts::backgroundProject` 置零目标片段 `opacity` 并删其 `opacity` 曲线（禁止从轨上抽掉片段破坏转场下标）。
3. **关键帧面板与动画预设**：
   - 关键帧以轨道 `animId` + 时刻 `t` 标识（禁止下标寻址）；框选整组平移前须以 `dragDeltaCollides` 校验不覆盖同轨未选中帧，往右写入按从右向左顺序避免 `normalizeKeys` 去重吞帧。
   - 镜头虚拟行（`cam:<通道>`）在 `actions.addKey` 按 `cameraChannelValueAt` 取当前值物化为文档级轨道；`iterations` 读写经 `iterationsOf` 兼容旧 `null` 循环；`TrackKey.color` 只做展示标记，禁入 `@keyframes`。
   - 双入口预设（`RibbonAnimStrip` 与 `RibbonAnimGallery`）共用 `anim-catalog.ts`、`anim-icons/*` 与 `animPick.last`，并在播放头经 `insertAnimationsAt` 增量插入。
4. **Ribbon 布局、取色边界与快捷键分流**：
   - `ribbon-defs.ts` 保持图形填充组与图片格式组控件数与宽度恒定（禁止按状态条件展开导致右侧组横移）；`ribbon-model.ts::itemWidth` 与 `RibbonButton` 内联宽度同源；Ribbon 弹层一律 `position: fixed`（`controls/popover.ts`），常驻动画条须 `stopPropagation` 拦截滚轮。
   - 颜色控件方案对象由 `ribbon-defs.ts::injectTheme` 统一注入（传 `themeById` 解析结果以覆盖 `Project.customThemes`）；`recent-colors.ts` 只记 `#rrggbb` 裸色不存 `@slot`；进入 CPU 逐像素计算的颜色（抠图/滤镜/重着色）在 UI 边界先过 `resolveThemeColor`。
   - 快捷键由 `keys.ts::handleTypographyKey` 分流，编辑态行内格式键（`handleTypingFormatKey`）必须在全局 `isExempt` 前拦截；图片置入统一走 `actions.ts::placeImageBytes`（登记素材/存储/引用）或 `placeImageAsset`；文字转路径前先 `stopEditing()`，落库前核对整元素快照未变更。
<!-- @liyi:end-note -->
