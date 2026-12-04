/**
 * grid.ts — 网格（方格纸 / 制图网格），`realtime` 型。
 *
 * 来自 `lab/patterns.ts` 的 `lab:grid`：试炼场拿它审「量化 / 周期性」类特效
 * （pixelate / scanlines 会在细网格上打摩尔纹）。产品化时**没有**沿用
 * 「32 设备像素一格」的写法 —— 那会让内部分辨率（`intRes`，纯性能档位）
 * 改变网格密度，用户调性能时画面跟着变是错的。
 *
 * 现在的口径是**纵向格数**（`cells`）：格子在画面里等宽等高（用 `u_aspect`
 * 校正横轴），与内部分辨率无关。
 *
 * **填充**是整格涂色，不是渐变：两个轴各给「每隔几格」与「连续填几格」，
 * 两个轴的命中取交集 —— 一轴「每次都填」就是条纹，两轴都 2 填 1 是方块阵。
 * **相位差**再让每一行的横向图案往后挪几格：取 1（配纵向全填、横向 2 填 1）
 * 就是标准棋盘，其它值是斜纹 / 砖砌。出厂关闭。
 *
 * fragment **不含头**（`ALGO_HEAD` 由运行时拼）。
 */

import { colors, floats } from '../effects/shader-def';
import { bgColorVisible, bgModeParam, intResParam, type AlgoUniformCtx } from './shader-lib';
import type { GeneratorDef } from './types';

/** 填充的从属参数只在「填充」勾上时出现（勾掉后拖它们等于拖空气）。 */
const fillOn = (v: Record<string, number | string>): boolean => Number(v.fill) > 0;

const FRAG = `
uniform float u_cells;        // 纵向格数
uniform float u_thickness;    // 线宽（占格宽的比例）
uniform float u_major;        // 每 N 格一条粗线（-1 / 0 / 1 = 关）
uniform float u_fill;         // 填充开关（0/1）
uniform float u_fillColEvery; // 横向：每隔几格
uniform float u_fillColCount; // 横向：连续填几格
uniform float u_fillRowEvery; // 纵向：每隔几格
uniform float u_fillRowCount; // 纵向：连续填几格
uniform float u_fillPhase;    // 相位差：每往下一行，横向图案多挪几格
uniform float u_scroll;       // 平移（格/秒）
uniform vec3 u_colorBg;
uniform vec3 u_colorLine;
uniform vec3 u_colorFill;
uniform int u_bgMode;         // 0 = 纯色底 · 1 = 透明底（见 bgModeParam）

void main() {
  // 以「格」为单位的坐标：纵向 cells 格、横向按宽高比展开 ⇒ 格子是正方形
  vec2 q = vUv * vec2(u_aspect, 1.0) * u_cells + vec2(u_time * u_scroll);

  // 到最近一条格线的距离（0 = 线上，0.5 = 格心）
  vec2 f = abs(fract(q) - 0.5);
  float d = min(f.x, f.y);

  // ⚠️ 不要叫 half —— 它是 GLSL ES 的保留字，编译直接失败（实测踩过）
  float hw = max(u_thickness, 0.005) * 0.5;
  // +0.02 是抗锯齿过渡带（单位是格）：按像素算的话低分辨率下会闪
  float line = 1.0 - smoothstep(hw, hw + 0.02, d);

  // 粗线：每 n 格一条。-1 / 0 / 1 视为关闭。
  // ⚠️ 「关闭」的判据必须拿**取整后的原值**比：先 max(2, n) 再 step 的话，
  // 0 与 1 都会被抬成 2，于是「关掉」实际画成「每 2 格一条」。
  float n = floor(u_major + 0.5);
  float on = step(2.0, n);
  float nSafe = max(2.0, n);
  vec2 mq = q / nSafe;
  vec2 mf = abs(mq - floor(mq + 0.5));
  float md = min(mf.x, mf.y) * nSafe;
  float majorLine = (1.0 - smoothstep(hw * 1.7, hw * 1.7 + 0.02, md)) * on;

  // 填充：格子序号 mod 间隔 < 连续数 ⇒ 这一格填。两轴都命中才是填充块。
  // mod 在负数坐标下也回到 [0, every)，所以往左右滚出画面时图案是连续的。
  // ⚠️ 格序号要 floor(q + 0.5) 而不是 floor(q)：上面的线画在 q 的**半整数**处
  // （fract(q) = 0.5），所以格心在整数上。用 floor(q) 会把填充块整体错开半格，
  // 于是它骑在格线上、跨在两个可见格里 —— 看上去像「填充和网格没对齐」。
  vec2 cell = floor(q + 0.5);
  float everyX = max(1.0, floor(u_fillColEvery + 0.5));
  float everyY = max(1.0, floor(u_fillRowEvery + 0.5));
  // 相位差：每一行把横向图案整体挪 u_fillPhase 格。0 = 上下对齐（网格状斑点），
  // 1 且纵向「每次都填」、横向 2 填 1 时就是标准的棋盘（(c + r) 为偶数才填）。
  float onX = step(
    mod(cell.x + cell.y * u_fillPhase, everyX),
    floor(u_fillColCount + 0.5) - 0.5
  );
  float onY = step(mod(cell.y, everyY), floor(u_fillRowCount + 0.5) - 0.5);
  float fillMask = onX * onY * step(0.5, u_fill);

  // 覆盖度 = 线段 ∪ 填充块；颜色按「填充块上再画线」合成。
  // 墨色一起算（而不是各自 mix 底色）是为了透明底：半覆盖的抗锯齿边再乘一次
  // alpha 会把底色画第二遍，边界上会浮出一圈深色轮廓（见 shader-lib 的说明）。
  float ink = max(line, majorLine);
  float a = max(ink, fillMask);
  vec3 col = mix(u_colorFill, u_colorLine, ink / max(a, 1e-4));
  if (u_bgMode == 1) outColor = vec4(col, a);
  else outColor = vec4(mix(u_colorBg, col, a), 1.0);
}`;

export const gridDef: GeneratorDef = {
  id: 'grid',
  nameKey: 'algo.grid',
  kind: 'realtime',
  fragment: FRAG,
  params: [
    { key: 'cells', labelKey: 'algo.grid.cells', type: 'range', min: 2, max: 64, step: 1, defaultValue: 16 },
    { key: 'thickness', labelKey: 'algo.grid.thickness', type: 'range', min: 0.01, max: 0.4, step: 0.01, defaultValue: 0.08 },
    // -1 = 不启用粗线（0 / 1 同样视为关闭，见 FRAG 里那条注释）
    { key: 'major', labelKey: 'algo.grid.major', type: 'range', min: -1, max: 8, step: 1, defaultValue: 4 },
    { key: 'fill', labelKey: 'algo.grid.fill', type: 'checkbox', defaultValue: 0 },
    {
      key: 'fillColEvery',
      labelKey: 'algo.grid.fillColEvery',
      type: 'range',
      min: 1,
      max: 32,
      step: 1,
      defaultValue: 2,
      visibleWhen: fillOn,
    },
    {
      key: 'fillColCount',
      labelKey: 'algo.grid.fillColCount',
      type: 'range',
      min: 1,
      max: 32,
      step: 1,
      defaultValue: 1,
      visibleWhen: fillOn,
    },
    {
      key: 'fillRowEvery',
      labelKey: 'algo.grid.fillRowEvery',
      type: 'range',
      min: 1,
      max: 32,
      step: 1,
      defaultValue: 2,
      visibleWhen: fillOn,
    },
    {
      key: 'fillRowCount',
      labelKey: 'algo.grid.fillRowCount',
      type: 'range',
      min: 1,
      max: 32,
      step: 1,
      defaultValue: 1,
      visibleWhen: fillOn,
    },
    /*
     * 相位差（格/行）：每往下一行，横向图案整体挪几格。
     * 0 = 上下对齐；1 + 纵向「每次都填」+ 横向 2 填 1 = 棋盘；其它值 = 斜纹 / 砖砌。
     */
    {
      key: 'fillPhase',
      labelKey: 'algo.grid.fillPhase',
      type: 'range',
      min: 0,
      max: 16,
      step: 1,
      defaultValue: 0,
      visibleWhen: fillOn,
    },
    {
      key: 'colorFill',
      labelKey: 'algo.grid.colorFill',
      type: 'color',
      defaultValue: '#1e2836',
      visibleWhen: fillOn,
    },
    { key: 'scroll', labelKey: 'algo.grid.scroll', type: 'range', min: -2, max: 2, step: 0.01, defaultValue: 0 },
    {
      key: 'colorBg',
      labelKey: 'algo.grid.colorBg',
      type: 'color',
      defaultValue: '#0c0d10',
      visibleWhen: bgColorVisible,
    },
    { key: 'colorLine', labelKey: 'algo.grid.colorLine', type: 'color', defaultValue: '#cfd6e4' },
    bgModeParam(),
    intResParam(),
  ],
  setUniforms: (gl, l, v, ctx) => {
    floats<AlgoUniformCtx>(
      'cells',
      'thickness',
      'major',
      'scroll',
      'fill',
      'fillColEvery',
      'fillColCount',
      'fillRowEvery',
      'fillRowCount',
      'fillPhase',
    )(gl, l, v, ctx);
    colors<AlgoUniformCtx>('colorBg', 'colorLine', 'colorFill')(gl, l, v, ctx);
  },
};
