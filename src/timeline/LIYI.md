<!-- @liyi:note timeline-invariants -->
## `src/timeline/` 模块不变量

1. **绘制工作量与位图面积双上界**：单次绘制只与可见区宽有关（波形同轨合成一条闭合路径 `fill()` 一次，拍线仅从可见左端起绘）；画布仅覆盖 `min(内容宽, 3 × 视口宽)` 的滑动窗口 `[winFrom, winFrom + winW)`，换算画布像素坐标时统一减去 `origin = winFrom`；`canvas.width` 与 `Math.round(w * dpr)` 比较避免 `dpr=1.5` 重复重建位图。
2. **坐标真源**：标尺/网格/节奏点与片段共享 `view-model.ts::xOfTime` 与 `xOfBeat`（必须计入 `BeatGrid.offset`）；双形态（节奏/标准）按模式分别保存吸附档位 `snapByMode`（磁吸两态共有）。
3. **预览缓存带**：标尺底边缓存进度带（红实线/绿虚线/绿实线）必须绘在 `grid-draw.ts::drawRuler` 内部（避免滚动局部重绘残留），数据源唯一走 `cachePieces`。
4. **手势与状态快照**：段落拖动 `startSectionDrag` 无重叠约束（不走 `settlePlacement`）；音频淡变拖拽必须在 `pointerdown` 快照初始 `origFadeIn`/`origFadeOut`；组拖拽 `peers` 位移由指针定 `dt`、换轨走 `legalDelta` 整体平移，不支持组缩放。
5. **框选坐标系一致性**：`marquee.ts` 选框绘制与命中判定必须同在 `.rows` 内容坐标系（`getBoundingClientRect` 经同一 `toLocal` 转换），按下瞬间锁定起点，边缘自动滚后立即重算命中。
6. **滚动量程同步**：轨道头列与画布必须保持 `scrollHeight - clientHeight` 严格相等（页脚与横向滚动条 `sidePad` 互补），且 `side-head` 与 `.ruler-wrap` 共享同一高度表达式 `RULER_HEIGHT + SECTION_BAND_HEIGHT`。
<!-- @liyi:end-note -->
