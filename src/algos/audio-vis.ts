/**
 * audio-vis.ts — 音频可视化，`realtime` 型。
 *
 * 取代已归档的特效 `audio-bars`：那是**压在原画面上的一层柱状图**，而音频可视化
 * 本身应该是画面来源 —— 它不该需要一条底轨才能存在。
 *
 * ## 五种样式是同一份数据的五种画法
 *
 * | 样式 | 读什么 | 长什么样 |
 * |---|---|---|
 * | `bars` | 频谱（低频拉伸，槽内取峰值） | 镜像 / 顺序的竖条 |
 * | `line` | 频谱 | 包络折线 + 下方刻度行 |
 * | `ring` | 频谱 | 圆周上的放射刻度 |
 * | `blob` | 频谱 | 逐点起伏的闭合轮廓 |
 * | `scope` | **原始样本** | 多层示波器曲线（带斜率修正的光晕） |
 *
 * 前四种都读 `u_spectrum`（频率轴上的能量），`scope` 读 `u_wave`（时间轴上的振幅）。
 * 频谱丢了相位就还原不出波形，所以这两条数据不能互相替代 —— 前者再精细也画不出
 * 一条真正的示波器曲线。两条都由运行时按 `prog` 是否声明了对应 sampler 来绑，
 * 见 `engine/spectrum-texture.ts` 与 `engine/waveform-texture.ts`。
 *
 * ## 低频下标要平方
 *
 * 一段线性 FFT 里低频只占很小一截，按线性取样会让第一个槽之外的所有槽大部分
 * 时间是死的（与 `effects/glsl/audio-bars.ts` 同一条）。条形在槽内取多个 tap 的
 * **最大值**而不是均值 —— 均值会糊成一团。
 *
 * ## 与分辨率无关
 *
 * 所有几何都在「画面高 = 1 单位」的坐标系里写（`p = (vUv - 0.5) * vec2(u_aspect, 1)`），
 * 线宽按 `1 / u_resolution.y` 折算成像素。调 `intRes` 只该改变清晰度，不该改变构图。
 */

import { colorVec3, floats, ints, selectInt, compose, HASH_FAST_GLSL } from '../effects/shader-def';
import { bgColorVisible, bgModeParam, intResParam, type AlgoUniformCtx } from './shader-lib';
import { WAVE_SAMPLES } from '../engine/waveform-texture';
import type { GeneratorDef } from './types';

const FRAG = `${HASH_FAST_GLSL}
uniform sampler2D u_spectrum;
uniform sampler2D u_wave;
uniform float u_waveN;      // u_wave 的宽度（样本数）
uniform int   u_style;      // 0 bars · 1 line · 2 ring · 3 blob · 4 scope
uniform int   u_mirror;
uniform float u_count;      // 条数 / 折线点数 / 刻度数 / 轮廓顶点数 / 曲线层数
uniform float u_gain;
uniform float u_punch;      // 指数，不是原值（同 audio-bars）
uniform float u_floor;      // 静音处的底噪，让安静段落仍然有形
uniform float u_jitter;     // 轮廓顶点的随机起伏量（0 = 全由频谱决定）
uniform float u_size;
uniform float u_width;
uniform float u_glow;
uniform float u_rot;        // 弧度
uniform float u_zoom;
uniform float u_opacity;
uniform vec3  u_color;
uniform vec3  u_color2;
uniform vec3  u_bg;
uniform int   u_bgMode;
uniform float u_rms;

const float TAU = 6.28318530718;
const int   MAXP = 96;

float specAt(float x) {
  return texture(u_spectrum, vec2(clamp(x, 0.0, 1.0), 0.5)).r;
}

/* 一个槽覆盖的 bin 跨距上取峰值。n 是槽数，u 是槽的下标归一化值。 */
float bandLevel(float u, float n) {
  float lo = u * u;
  float hi = (u + 1.0 / n) * (u + 1.0 / n);
  float lv = 0.0;
  for (int i = 0; i < 4; i++) {
    lv = max(lv, specAt(mix(lo, hi, (float(i) + 0.5) / 4.0)));
  }
  return lv;
}

float shaped(float lv) {
  return clamp(pow(max(lv, 0.0), u_punch) * u_gain + u_floor, 0.0, 1.0);
}

/* 折线 / 轮廓用单点取样：它们要的是「曲线在这个位置有多高」，不需要槽内峰值。 */
float pointLevel(float x) {
  return shaped(specAt(x * x));
}

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-7), 0.0, 1.0);
  return length(pa - ba * h);
}

vec2 rot2(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

float waveAt(float x) {
  return texture(u_wave, vec2(clamp(x, 0.0, 1.0), 0.5)).r * 2.0 - 1.0;
}

void main() {
  float px = 1.0 / u_resolution.y;
  float aa = px * 1.2;
  vec2 p = (vUv - 0.5) * vec2(u_aspect, 1.0);
  float n = floor(clamp(u_count, 2.0, 96.0) + 0.5);

  float core = 0.0;   // 芯线覆盖：决定不透明度
  float halo = 0.0;   // 光晕：只加在覆盖上
  float heat = 0.0;   // 主色 → 高光色的混合量

  if (u_style == 0) {
    /* 条形。镜像 = 左右对称，否则从左到右按频谱顺序。 */
    float u = u_mirror == 1 ? abs(vUv.x * 2.0 - 1.0) : vUv.x;
    float slot = u * n;
    float lv = shaped(bandLevel(floor(slot) / n, n));
    /* 基线在画面下方 6%（p.y 以画面中心为 0，所以是 -0.44）。 */
    float y0 = -0.44;
    float top = min(y0 + lv * u_size * 0.8, 0.94);
    float within = fract(slot);
    float gap = smoothstep(0.0, 0.12, within) * (1.0 - smoothstep(0.88, 1.0, within));
    float body = gap * step(y0 - aa, p.y) * (1.0 - smoothstep(top - aa, top + aa, p.y));
    /*
     * 顶端那条亮线。距离必须取 abs(p.y - top) —— 取 max(top - p.y, 0) 会把
     * 「基线以下、顶以上」的整段距离都算成 0，于是顶线在整幅画面上都亮
     * （实测：卡面变成一整块浅粉，柱子读不出来）。
     */
    float cap = gap * exp(-abs(p.y - top) * 140.0) * step(y0 - aa, p.y);
    core = clamp(body + cap, 0.0, 1.0);
    /* 柱内由基线的深色升到顶端的亮色。 */
    heat = pow(clamp((p.y - y0) / max(top - y0, 1e-3), 0.0, 1.0), 2.0);
    halo = exp(-abs(p.y - top) * 14.0) * gap;
  } else if (u_style == 1) {
    /* 包络折线 + 刻度行。折点在槽中心，段与段之间线性相连。 */
    float yCurve = 0.16;
    float amp = u_size * 0.5;
    float mCore = 0.0;
    float mHalo = 0.0;
    for (int i = 0; i < MAXP; i++) {
      if (float(i) >= n) break;
      float x0 = float(i) / n;
      float x1 = (float(i) + 1.0) / n;
      vec2 a = vec2((x0 - 0.5) * u_aspect, yCurve + pointLevel(x0) * amp);
      vec2 b = vec2((x1 - 0.5) * u_aspect, yCurve + pointLevel(x1) * amp);
      float d = segDist(p, a, b);
      mCore = max(mCore, 1.0 - smoothstep(u_width - aa, u_width + aa, d));
      mHalo = max(mHalo, exp(-d * 26.0));
    }

    float slot = vUv.x * n;
    float lv = shaped(bandLevel(floor(slot) / n, n));
    float yTick = -0.36;
    float yTop = yTick + lv * u_size * 0.45;
    /* 每格中心一根细刻度，格间留空 */
    float mark = 1.0 - smoothstep(0.10, 0.30, abs(fract(slot) - 0.5) * 2.0);
    float tick = mark * step(yTick - aa, p.y) * (1.0 - smoothstep(yTop - aa, yTop + aa, p.y));
    core = clamp(mCore + tick, 0.0, 1.0);
    heat = mCore;
    halo = max(mHalo, exp(-abs(p.y - (yTick + yTop) * 0.5) * 20.0) * mark * 0.6);
  } else if (u_style == 2) {
    /* 圆周刻度：每条从内圈向外长，长度随该方向的能量。 */
    vec2 rp = rot2(p, -u_rot);
    float r = length(rp);
    float ang = atan(rp.y, rp.x) / TAU + 0.5;
    float slot = ang * n;
    float lv = shaped(bandLevel(floor(slot) / n, n));
    float r0 = 0.17;
    float len = lv * u_size * 0.42;
    float radial = step(r0 - aa, r) * (1.0 - smoothstep(r0 + len - aa, r0 + len + aa, r));
    float mark = 1.0 - smoothstep(0.10, 0.30, abs(fract(slot) - 0.5) * 2.0);
    core = radial * mark;
    heat = radial * 0.55;
    halo = exp(-abs(r - (r0 + len * 0.5)) * 22.0) * mark * 0.7;
  } else if (u_style == 3) {
    /* 闭合轮廓：逐顶点的径向起伏，顶点之间直线连。 */
    float base = 0.15;
    float ampB = u_size * 0.5;
    float mCore = 0.0;
    float mHalo = 0.0;
    for (int i = 0; i < MAXP; i++) {
      if (float(i) >= n) break;
      float a0 = float(i) / n * TAU + u_rot;
      float a1 = (float(i) + 1.0) / n * TAU + u_rot;
      float l0 = pointLevel(float(i) / n);
      float l1 = pointLevel((float(i) + 1.0) / n);
      /*
       * 顶点抖动：频谱本身是平滑的（相邻 bin 高度差很小），只靠它画闭合轮廓
       * 得到的是一条光滑的圆。参考片里的轮廓是「一股一股」的，所以每个顶点
       * 再叠一个种子驱动的哈希 —— 换片段就换一张轮廓，同一条片段内恒定。
       */
      float j0 = 1.0 + (hash11(float(i) * 1.7 + u_seed * 31.0) - 0.5) * 2.0 * u_jitter;
      float j1 = 1.0 + (hash11((float(i) + 1.0) * 1.7 + u_seed * 31.0) - 0.5) * 2.0 * u_jitter;
      vec2 p0 = vec2(cos(a0), sin(a0)) * (base + l0 * ampB) * j0;
      vec2 p1 = vec2(cos(a1), sin(a1)) * (base + l1 * ampB) * j1;
      float d = segDist(p, p0, p1);
      mCore = max(mCore, 1.0 - smoothstep(u_width - aa, u_width + aa, d));
      mHalo = max(mHalo, exp(-d * 24.0));
    }
    core = mCore;
    heat = mHalo * 0.45;
    halo = mHalo;
  } else {
    /* 示波器：几条叠在一起的波形，垂直错开、水平轻微错位。 */
    float traces = floor(clamp(u_count, 1.0, 8.0) + 0.5);
    float amp = u_size * 0.55 * (0.55 + 1.1 * u_rms);
    float sx = 0.5 + (vUv.x - 0.5) * u_zoom;
    float dx = 1.0 / max(u_waveN, 1.0);
    float mCore = 0.0;
    float mHalo = 0.0;
    for (int j = 0; j < 8; j++) {
      if (float(j) >= traces) break;
      float spread = (float(j) - (traces - 1.0) * 0.5);
      float x = sx + spread * 0.055;
      float s = waveAt(x);
      /* 斜率修正：陡峭处的垂直距离会把线画粗，按法向折算一次。 */
      float slope = (waveAt(x + dx) - s) * amp / max(dx * u_aspect, 1e-5);
      float y = spread * u_size * 0.16 + s * amp;
      float d = abs(p.y - y) / sqrt(1.0 + slope * slope);
      mCore = max(mCore, 1.0 - smoothstep(u_width - aa, u_width + aa, d));
      mHalo = max(mHalo, exp(-d * 26.0));
    }
    /* 中线：示波器那句「零电平」的参照。 */
    float axis = exp(-abs(p.y) * 260.0) * 0.35;
    core = clamp(mCore + axis, 0.0, 1.0);
    heat = mCore * 0.9 + axis * 0.5;
    halo = max(mHalo, axis * 0.5);
  }

  /* heat 是「这一处有多靠近芯线 / 顶端」，只用来把主色推向高光色。 */
  vec3 ink = mix(u_color, u_color2, clamp(heat, 0.0, 1.0));
  float a = clamp(core + halo * u_glow, 0.0, 1.0) * u_opacity;
  if (u_bgMode == 1) outColor = vec4(ink, a);
  else outColor = vec4(mix(u_bg, ink, a), 1.0);
}`;

const STYLES: Record<string, number> = { bars: 0, line: 1, ring: 2, blob: 3, scope: 4 };

const isBars = (v: Record<string, number | string>): boolean => v.style === 'bars';
const isRadial = (v: Record<string, number | string>): boolean => v.style === 'ring' || v.style === 'blob';
const isScope = (v: Record<string, number | string>): boolean => v.style === 'scope';

export const audioVisDef: GeneratorDef = {
  id: 'audio-vis',
  nameKey: 'algo.audioVis',
  kind: 'realtime',
  fragment: FRAG,
  params: [
    {
      key: 'style',
      labelKey: 'algo.audioVis.style',
      type: 'select',
      defaultValue: 'bars',
      options: [
        { labelKey: 'algo.audioVis.styleBars', value: 'bars' },
        { labelKey: 'algo.audioVis.styleLine', value: 'line' },
        { labelKey: 'algo.audioVis.styleRing', value: 'ring' },
        { labelKey: 'algo.audioVis.styleBlob', value: 'blob' },
        { labelKey: 'algo.audioVis.styleScope', value: 'scope' },
      ],
    },
    { key: 'count', labelKey: 'algo.audioVis.count', type: 'range', min: 4, max: 96, step: 1, defaultValue: 48 },
    { key: 'gain', labelKey: 'algo.audioVis.gain', type: 'range', min: 0.1, max: 3, step: 0.05, defaultValue: 1 },
    { key: 'punch', labelKey: 'algo.audioVis.punch', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 0.25 },
    { key: 'smoothing', labelKey: 'algo.audioVis.smoothing', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 0.45 },
    { key: 'floor', labelKey: 'algo.audioVis.floor', type: 'range', min: 0, max: 0.6, step: 0.01, defaultValue: 0.05 },
    {
      key: 'jitter',
      labelKey: 'algo.audioVis.jitter',
      type: 'range',
      min: 0,
      max: 0.6,
      step: 0.01,
      defaultValue: 0.22,
      visibleWhen: (v) => v.style === 'blob',
    },
    { key: 'size', labelKey: 'algo.audioVis.size', type: 'range', min: 0.05, max: 0.9, step: 0.01, defaultValue: 0.4 },
    { key: 'width', labelKey: 'algo.audioVis.width', type: 'range', min: 0.001, max: 0.02, step: 0.0005, defaultValue: 0.004 },
    { key: 'glow', labelKey: 'algo.audioVis.glow', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 0.35 },
    {
      key: 'rot',
      labelKey: 'algo.audioVis.rot',
      type: 'range',
      min: 0,
      max: 360,
      step: 1,
      defaultValue: 0,
      visibleWhen: isRadial,
    },
    {
      key: 'zoom',
      labelKey: 'algo.audioVis.zoom',
      type: 'range',
      min: 0.15,
      max: 1,
      step: 0.01,
      defaultValue: 0.6,
      visibleWhen: isScope,
    },
    {
      key: 'mirror',
      labelKey: 'algo.audioVis.mirror',
      type: 'checkbox',
      defaultValue: 0,
      visibleWhen: isBars,
    },
    { key: 'opacity', labelKey: 'algo.audioVis.opacity', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    { key: 'color', labelKey: 'algo.audioVis.color', type: 'color', defaultValue: '#ff3d9a' },
    { key: 'color2', labelKey: 'algo.audioVis.color2', type: 'color', defaultValue: '#ffe6f2' },
    bgModeParam(),
    {
      key: 'bg',
      labelKey: 'algo.audioVis.bg',
      type: 'color',
      defaultValue: '#050507',
      visibleWhen: bgColorVisible,
    },
    intResParam(),
  ],
  setUniforms: compose(
    // punch 传指数，不是原值（同 audio-bars：< 1 提细节，> 1 只留大击打）
    (gl, l, v) => {
      const loc = l['u_punch'];
      if (loc) gl.uniform1f(loc, 0.5 + Math.max(0, Math.min(1, Number(v.punch) || 0)) * 2.5);
    },
    floats<AlgoUniformCtx>('count', 'gain', 'floor', 'jitter', 'size', 'width', 'glow', 'zoom', 'opacity'),
    // 角度参数存度，uniform 要弧度
    (gl, l, v) => {
      const loc = l['u_rot'];
      if (loc) gl.uniform1f(loc, ((Number(v.rot) || 0) * Math.PI) / 180);
    },
    (gl, l) => {
      const loc = l['u_waveN'];
      if (loc) gl.uniform1f(loc, WAVE_SAMPLES);
    },
    selectInt<AlgoUniformCtx>('style', STYLES),
    ints<AlgoUniformCtx>('mirror'),
    (gl, l, _v, ctx) => {
      const loc = l['u_rms'];
      if (loc) gl.uniform1f(loc, ctx.features.rms);
    },
    (gl, l, v) => {
      for (const [name, key] of [
        ['u_color', 'color'],
        ['u_color2', 'color2'],
        ['u_bg', 'bg'],
      ] as const) {
        const loc = l[name];
        if (loc) {
          const [r, g, b] = colorVec3(String(v[key] ?? '#000000'));
          gl.uniform3f(loc, r, g, b);
        }
      }
    },
  ),
};
