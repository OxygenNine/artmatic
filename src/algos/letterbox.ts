/**
 * letterbox.ts — 黑边（画幅遮罩），`realtime` 型。
 *
 * 四条边各给一个百分比，四条互不相干（上下不等、左右不等都成立）。
 *
 * ## 为什么不是复用 `FIT_GLSL` 的 `containUv`
 *
 * `FIT_GLSL` 解决的是「**源的比例**放进整帧」——两边由比例自动算出来、
 * 一定居中。这里的输入是**用户给的四条边**，可以不对称、可以只有一边，
 * 没有「源比例」这回事。共用一段只会让两边都长出用不上的分支。
 *
 * ## 中部是什么
 *
 * `bgMode` 与其它图案类生成器同一套取值（`bgModeParam`）：
 * - `solid`（出厂）：中部填 `colorBg`，四条边是纯黑 —— 一眼看得出这是一张
 *   「加了黑边的画面」，缩略图也才有东西可看。
 * - `transparent`：只吐黑边（RGB 黑、alpha 是覆盖度）。压在下面那层画面之上
 *   就是**改画幅**的用法，也是它真正被用到的形态。
 *
 * fragment **不含头**（`ALGO_HEAD` 由运行时拼）。
 */

import { colors, floats } from '../effects/shader-def';
import { bgColorVisible, bgModeParam, intResParam, type AlgoUniformCtx } from './shader-lib';
import type { GeneratorDef } from './types';

const FRAG = `
uniform float u_top;      // 上边宽度（%）
uniform float u_bottom;   // 下边宽度（%）
uniform float u_left;     // 左边宽度（%）
uniform float u_right;    // 右边宽度（%）
uniform vec3 u_colorBg;   // 纯色底时中部的颜色
uniform int u_bgMode;     // 0 = 纯色底 · 1 = 透明底（见 bgModeParam）

void main() {
  float top = clamp(u_top, 0.0, 50.0) * 0.01;
  float bottom = clamp(u_bottom, 0.0, 50.0) * 0.01;
  float left = clamp(u_left, 0.0, 50.0) * 0.01;
  float right = clamp(u_right, 0.0, 50.0) * 0.01;

  // 半像素过渡带：边的位置是百分比，必然落在像素中间，硬切会留下锯齿
  float fy = 0.5 / max(u_resolution.y, 1.0);
  float fx = 0.5 / max(u_resolution.x, 1.0);

  // step(1e-4, 边宽)：宽度为 0 的那条边**一根墨都不许有** —— 否则过渡带会在
  // 画面最外一行留下一条半透明的细线（y 永远到不了 1.0）
  float bar = 0.0;
  bar = max(bar, smoothstep(1.0 - top - fy, 1.0 - top + fy, vUv.y) * step(1e-4, top));
  bar = max(bar, (1.0 - smoothstep(bottom - fy, bottom + fy, vUv.y)) * step(1e-4, bottom));
  bar = max(bar, (1.0 - smoothstep(left - fx, left + fx, vUv.x)) * step(1e-4, left));
  bar = max(bar, smoothstep(1.0 - right - fx, 1.0 - right + fx, vUv.x) * step(1e-4, right));

  // 透明底必须吐「墨色 + 覆盖度」（直通 alpha），不能吐混过底色的值
  if (u_bgMode == 1) outColor = vec4(0.0, 0.0, 0.0, bar);
  else outColor = vec4(u_colorBg * (1.0 - bar), 1.0);
}`;

export const letterboxDef: GeneratorDef = {
  id: 'letterbox',
  nameKey: 'algo.letterbox',
  kind: 'realtime',
  fragment: FRAG,
  params: [
    { key: 'top', labelKey: 'algo.letterbox.top', type: 'range', min: 0, max: 50, step: 0.5, defaultValue: 10 },
    { key: 'bottom', labelKey: 'algo.letterbox.bottom', type: 'range', min: 0, max: 50, step: 0.5, defaultValue: 10 },
    { key: 'left', labelKey: 'algo.letterbox.left', type: 'range', min: 0, max: 50, step: 0.5, defaultValue: 0 },
    { key: 'right', labelKey: 'algo.letterbox.right', type: 'range', min: 0, max: 50, step: 0.5, defaultValue: 0 },
    {
      key: 'colorBg',
      labelKey: 'algo.letterbox.colorBg',
      type: 'color',
      defaultValue: '#c8cedb',
      visibleWhen: bgColorVisible,
    },
    bgModeParam(),
    intResParam(),
  ],
  setUniforms: (gl, l, v, ctx) => {
    floats<AlgoUniformCtx>('top', 'bottom', 'left', 'right')(gl, l, v, ctx);
    colors<AlgoUniformCtx>('colorBg')(gl, l, v, ctx);
  },
};
