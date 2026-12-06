/**
 * 040pv 构建脚本。产物是工程目录里的 project.json（schema v25）。
 *
 * 时间全部来自 scratch/music-map.json（用 App 自己的 buildMusicMap 算出来的），
 * 所以段落边界、小节线、能量读数和时间轴上的都是同一套坐标。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import type { Project } from '../src/core/schema';
import type { TypographyDocument, TypographyElement, TextStyle } from '../src/typography/document';

/* ------------------------------------------------------------------ 栅格 */

const FPS = 60;
const BPM = 113.04;
const OFFSET = 0.02;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const snap = (t: number) => Math.round(t * FPS) / FPS;
/** 第 n 小节（1 基）起点。 */
const bar = (n: number) => snap(OFFSET + (n - 1) * BAR);
/** 第 n 拍（0 基）起点。 */
const beat = (n: number) => snap(OFFSET + n * BEAT);
const DURATION = 177.54;

/** 段落（与 music-map.json 的 sections 对齐，1 基小节号）。 */
const SECTIONS = [
  { id: 'sec-intro', name: 'A·许愿', start: bar(1), color: '#8b7fb0' },
  { id: 'sec-build', name: 'B·蓄力', start: bar(5), color: '#ffd400' },
  { id: 'sec-drop1', name: 'C·成真', start: bar(9), color: '#ff2e93' },
  { id: 'sec-typo', name: 'D·排版', start: bar(18), color: '#22d3ff' },
  { id: 'sec-gen', name: 'E·生成器', start: bar(25), color: '#ff2e93' },
  { id: 'sec-fx', name: 'F·卡点', start: bar(32), color: '#22d3ff' },
  { id: 'sec-break', name: 'G·留白', start: bar(41), color: '#f7f4ff' },
  { id: 'sec-build2', name: 'H·叠层', start: bar(49), color: '#ffd400' },
  { id: 'sec-drop2', name: 'I·再临', start: bar(57), color: '#ff2e93' },
  { id: 'sec-mash', name: 'J·万象', start: bar(64), color: '#ffffff' },
  { id: 'sec-tail', name: 'K·收束', start: bar(77), color: '#ffd400' },
  { id: 'sec-outro', name: 'L·落款', start: bar(81), color: '#8b7fb0' },
];

/* ------------------------------------------------------------------ 色板 */

const C = {
  void: '#06040c',
  ink: '#f7f4ff',
  dim: '#8b7fb0',
  pink: '#ff2e93',
  cyan: '#22d3ff',
  gold: '#ffd400',
  lila: '#2a1747',
  paper: '#f4f1ec',
  coal: '#0d0b14',
};

const SANS = 'Inter';
const MONO = 'JetBrains Mono';
const SERIF = 'Lora';
const CN = 'Microsoft YaHei';

/* ------------------------------------------------------------- 数据结构 */

type Clip = Record<string, unknown> & { id: string; start: number; end: number };

const T = {
  // z 序：tracks[0] 最前
  flash: '9eae5fbd-4842-4b9e-9e25-c2f9a1d232b8', // V8
  over: '5aa14cd2-5740-43a0-a6b8-5e2e0c4b4194', // V7
  grade: '1d754388-6ca4-451d-b07a-981157d5d219', // V6
  fx: 'd1895f0f-8b74-445e-8ceb-410a06275afd', // V5
  card: '84da45ca-31af-400b-971f-c83f7aea5e54', // V4
  label: '8fc017e4-e3bf-4c93-aca9-b8f3c2337653', // V3
  base2: '46021e34-55fa-4892-b7ac-d18761c207bc', // V2
  base: '91b6d9a3-7393-42d2-b345-8d8ccb858dd1', // V1
  bandA: 'b1a00000-0000-4000-8000-000000000001',
  bandB: 'b1a00000-0000-4000-8000-000000000002',
  bandC: 'b1a00000-0000-4000-8000-000000000003',
} as const;

const tracks = new Map<string, Clip[]>();
const push = (track: string, clip: Clip) => {
  const list = tracks.get(track) ?? [];
  list.push(clip);
  tracks.set(track, list);
};

let seq = 0;
const nid = (tag: string) => `${String(++seq).padStart(3, '0')}-${tag}`;

const baseClip = (tag: string, start: number, end: number) => ({
  id: nid(tag),
  start: snap(start),
  end: snap(end),
  label: tag,
  fadeSec: 0,
  curves: {} as Record<string, unknown>,
});

/** 常量区间的曲线：用来做「推镜 / 缩放」这类连续动。 */
const ramp = (t0: number, v0: number, t1: number, v1: number, interp = 'smooth') => ({
  keys: [
    { t: 0, v: v0, interp },
    { t: t1 - t0, v: v1, interp: 'linear' },
  ],
});
const keys = (list: [number, number, string?][]) => ({
  keys: list.map(([t, v, i]) => ({ t, v, interp: i ?? 'smooth' })),
});

/* --------------------------------------------------------------- 源片段 */

interface AlgoOpt {
  params?: Record<string, number | string>;
  curves?: Record<string, unknown>;
  blend?: string;
  opacity?: number;
  transform?: Partial<{ x: number; y: number; sx: number; sy: number; rot: number }>;
  preroll?: number;
  label?: string;
  transitionOut?: { defId: string; duration: number; values?: Record<string, number> };
}

function algo(track: string, start: number, end: number, generator: string, o: AlgoOpt = {}) {
  const preroll = o.preroll ?? 0;
  const c = baseClip(o.label ?? generator, start - preroll, end);
  const curves: Record<string, unknown> = { ...(o.curves ?? {}) };
  if (preroll > 0) {
    // 预热：先缩到 0 藏起来，可见点上是阶跃 —— 存根片段不参与画面
    curves['transform.sx'] = keys([[0, 0.001, 'step'], [preroll, 1, 'linear']]);
  }
  c.kind = 'source';
  c.source = { type: 'algo', generator, params: o.params ?? {} };
  c.blend = o.blend ?? 'normal';
  c.opacity = o.opacity ?? 1;
  c.transform = { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0, ...(o.transform ?? {}) };
  c.fit = 'cover';
  c.curves = curves;
  if (o.transitionOut) c.transitionOut = { values: {}, ...o.transitionOut };
  push(track, c);
  return c.id;
}

function solid(track: string, start: number, end: number, color: string, o: AlgoOpt = {}) {
  const c = baseClip('solid', start, end);
  c.kind = 'source';
  c.source = { type: 'solid', color };
  c.blend = o.blend ?? 'normal';
  c.opacity = o.opacity ?? 1;
  c.transform = { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0, ...(o.transform ?? {}) };
  c.fit = 'cover';
  c.curves = { ...(o.curves ?? {}) };
  push(track, c);
  return c.id;
}

function three(track: string, start: number, end: number, code: string, o: AlgoOpt = {}) {
  const c = baseClip('three', start, end);
  c.kind = 'source';
  c.source = { type: 'three', code, params: {} };
  c.blend = o.blend ?? 'normal';
  c.opacity = o.opacity ?? 1;
  c.transform = { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0, ...(o.transform ?? {}) };
  c.fit = 'cover';
  c.curves = { ...(o.curves ?? {}) };
  push(track, c);
  return c.id;
}

/* --------------------------------------------------------------- 特效层 */

interface FxOpt {
  values?: Record<string, number | string>;
  bound?: string;
  depth?: number;
  opacity?: number;
  blend?: string;
  curves?: Record<string, unknown>;
  label?: string;
}

let fxSeq = 0;
function fx(
  track: string,
  start: number,
  end: number,
  chain: { defId: string; values?: Record<string, number | string> }[],
  o: FxOpt = {},
) {
  const c = baseClip(o.label ?? chain.map((x) => x.defId).join('+'), start, end);
  c.kind = 'effect';
  c.chain = chain.map((x) => ({
    instanceId: `fx${++fxSeq}`,
    defId: x.defId,
    enabled: true,
    values: x.values ?? {},
  }));
  if (o.bound) c.boundClipId = o.bound;
  else if (typeof o.depth === 'number') c.affectDepth = o.depth;
  c.opacity = o.opacity ?? 1;
  c.blend = o.blend ?? 'normal';
  c.curves = { ...(o.curves ?? {}) };
  push(track, c);
  return c.id;
}

/** 全局调色（作用下方所有轨道）。 */
const finish = (start: number, end: number, chain: { defId: string; values?: Record<string, number | string> }[]) =>
  fx(T.grade, start, end, chain, { depth: 0, label: 'finish' });

/* --------------------------------------------------------------- 排版层 */

const style = (o: Partial<TextStyle> & { size: number }): TextStyle => ({
  fontFamily: SANS,
  fontSize: o.size,
  fontWeight: 700,
  fontStyle: 'normal',
  letterSpacing: 0,
  lineHeight: 1.15,
  align: 'left',
  vAlign: 'middle',
  color: C.ink,
  textDecoration: 'none',
  textTransform: 'none',
  textAutospace: 'none',
  writingMode: 'horizontal-tb',
  ...o,
});

let elSeq = 0;
const frame = (x: number, y: number, w: number, h: number, rot = 0) => ({ x, y, w, h, rot });

function text(
  str: string,
  f: { x: number; y: number; w: number; h?: number; rot?: number },
  st: TextStyle,
  extra: Record<string, unknown> = {},
): TypographyElement {
  const h = f.h ?? Math.ceil(st.fontSize * st.lineHeight * (str.split('\n').length + 0.25));
  return {
    id: `el${String(++elSeq).padStart(3, '0')}`,
    kind: 'text',
    name: extra.name as string ?? str.slice(0, 12),
    frame: frame(f.x, f.y, f.w, h, f.rot ?? 0),
    blend: (extra.blend as 'normal') ?? 'normal',
    opacity: (extra.opacity as number) ?? 1,
    visible: true,
    locked: false,
    runs: [{ text: str }],
    style: st,
    autoHeight: false,
    animations: [],
    ...(extra.transform3d ? { transform3d: extra.transform3d } : {}),
  } as TypographyElement;
}

function rect(
  f: { x: number; y: number; w: number; h: number; rot?: number },
  fill: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): TypographyElement {
  return {
    id: `el${String(++elSeq).padStart(3, '0')}`,
    kind: 'shape',
    name: (extra.name as string) ?? 'bar',
    frame: frame(f.x, f.y, f.w, f.h, f.rot ?? 0),
    blend: (extra.blend as 'normal') ?? 'normal',
    opacity: (extra.opacity as number) ?? 1,
    visible: true,
    locked: false,
    shape: (extra.shape as 'rect') ?? 'rect',
    fill,
    stroke: (extra.stroke as null) ?? null,
    ...(extra.sides ? { sides: extra.sides } : {}),
    ...(extra.inner ? { inner: extra.inner } : {}),
    ...(extra.radius ? { radius: extra.radius } : {}),
    animations: [],
  } as TypographyElement;
}

function doc(elements: TypographyElement[], o: {
  bg?: Record<string, unknown>;
  camera?: Record<string, unknown>;
  animations?: Record<string, unknown>[];
} = {}): TypographyDocument {
  return {
    size: { w: 1920, h: 1080 },
    background: (o.bg as TypographyDocument['background']) ?? { kind: 'none' },
    elements,
    fonts: [],
    groups: [],
    scripts: [],
    ...(o.camera ? { camera: o.camera as TypographyDocument['camera'] } : {}),
    ...(o.animations ? { animations: o.animations as TypographyDocument['animations'] } : {}),
  } as TypographyDocument;
}

interface CardOpt {
  blend?: string;
  opacity?: number;
  transform?: Partial<{ x: number; y: number; sx: number; sy: number; rot: number }>;
  fadeSec?: number;
  label?: string;
  curves?: Record<string, unknown>;
}

function card(track: string, start: number, end: number, d: TypographyDocument, o: CardOpt = {}) {
  const c = baseClip(o.label ?? 'type', start, end);
  c.kind = 'source';
  c.source = { type: 'text', doc: d };
  c.blend = o.blend ?? 'normal';
  c.opacity = o.opacity ?? 1;
  c.transform = { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0, ...(o.transform ?? {}) };
  c.fit = 'contain';
  c.fadeSec = o.fadeSec ?? 0;
  c.curves = { ...(o.curves ?? {}) };
  push(track, c);
  return c.id;
}

/** 镜头推拉：整层缩放的常用曲线。 */
const cam = (dur: number, from = 1.06, to = 1.0) => ({ 'transform.sx': ramp(0, from, dur, to), 'transform.sy': ramp(0, from, dur, to) });

/* =================================================================
 * 1. 许愿（bar 1-5）—— 黑场、光标、愿望被写下来
 * ===============================================================*/

function intro() {
  solid(T.base, bar(1), bar(5), C.void);

  // 魔法阵：从中心浮现
  algo(T.base2, bar(2), bar(5), 'apollonian', {
    params: { iter: 7, scale: 0.94, dist: 2.1, push: 0.35, rate: 0.12, colorA: '#1a0f2e', colorB: '#ffd400' },
    blend: 'screen',
    opacity: 0.9,
    curves: { scale: ramp(0, 0.94, bar(5) - bar(2), 1.06), rate: ramp(0, 0.06, bar(5) - bar(2), 0.22) },
    transform: { sx: 1.1, sy: 1.1 },
  });

  const d1 = doc([
    text('// 许个愿', { x: 200, y: 452, w: 700 }, style({ size: 40, fontFamily: MONO, fontWeight: 400, letterSpacing: 6, color: C.dim })),
    text('ARTMATIC', { x: 200, y: 512, w: 1500 }, style({ size: 132, fontWeight: 700, letterSpacing: -6, color: C.ink })),
    rect({ x: 204, y: 690, w: 76, h: 4 }, { kind: 'solid', color: C.gold }),
    text('0.4.0', { x: 300, y: 664, w: 300 }, style({ size: 34, fontFamily: MONO, fontWeight: 400, letterSpacing: 4, color: C.gold })),
  ]);
  card(T.card, bar(1), bar(5), d1, {
    label: 'intro-wordmark',
    opacity: 0.96,
    curves: {
      opacity: keys([[0, 0, 'linear'], [0.85, 1, 'linear']]),
      'transform.y': keys([[0, 0.54, 'smooth'], [2.2, 0.5, 'smooth']]),
    },
  });

  // 「许愿」两个大字：竖排在右，避开标题
  const d2 = doc([
    text('许\n愿', { x: 1512, y: 210, w: 300, h: 620 }, style({ size: 210, fontFamily: CN, fontWeight: 700, lineHeight: 1.0, color: C.ink, writingMode: 'vertical-rl', letterSpacing: 12 })),
  ]);
  card(T.label, bar(3), bar(5), d2, {
    label: 'intro-wish-cn',
    opacity: 0.85,
    curves: { 'transform.y': keys([[0, 0.56, 'smooth'], [2.12, 0.5, 'smooth']]) },
  });

  finish(bar(1), bar(5), [
    { defId: 'grain', values: { amount: 0.16 } },
    { defId: 'vignette', values: { size: 0.62, amount: 0.62 } },
  ]);
}

/* =================================================================
 * 2. 蓄力（bar 5-9）—— 隧道加速 + 逐拍丢词
 * ===============================================================*/

function buildUp() {
  algo(T.base, bar(5), bar(9), 'tunnel-3d-three', {
    params: {},
    curves: { 'transform.sx': ramp(0, 1.0, bar(9) - bar(5), 1.18), 'transform.sy': ramp(0, 1.0, bar(9) - bar(5), 1.18) },
    transitionOut: { defId: 'CrossZoom', duration: 0.22 },
  });

  algo(T.base2, bar(5), bar(9), 'streamlines', {
    params: { density: 26, speed: 1.1, accel: 0.6, life: 3.4, color: '#7fe4ff', widthHead: 3.2, widthTail: 0.9, fadeHead: 0.12, fadeTail: 0.06, warpAmp: 0.05, bg: '#000000' },
    blend: 'add',
    opacity: 0.55,
  });

  // 逐拍丢词：每拍一个字/词，短促、不堆
  const words: [number, string, string, number][] = [
    [bar(5), '许', C.ink, 200],
    [beat(19), '愿', C.ink, 200],
    [beat(20), '式', C.gold, 200],
    [beat(21), 'PV', C.pink, 220],
  ];
  for (let i = 0; i < words.length; i += 1) {
    const [t, w, color, size] = words[i]!;
    const d = doc([
      text(w, { x: 240, y: 430, w: 900, h: 320 }, style({ size, fontFamily: w === 'PV' ? SANS : CN, fontWeight: 700, lineHeight: 1, color, letterSpacing: w === 'PV' ? -8 : 4 })),
    ]);
    card(T.card, t, t + BEAT * 2, d, {
      label: `build-word-${i}`,
      curves: { 'transform.sx': keys([[0, 0.92, 'out'], [0.18, 1, 'linear']]), 'transform.sy': keys([[0, 0.92, 'out'], [0.18, 1, 'linear']]) },
    });
  }

  // 半拍一换的断奏：三张画面顶到落点
  algo(T.base, bar(7) + BEAT * 2, bar(8), 'grid', {
    params: { cells: 24, thickness: 0.06, major: 4, colorLine: '#ff2e93', colorBg: '#120418', scroll: 0.6 },
    blend: 'normal',
  });
  algo(T.base, bar(8), bar(8) + BEAT * 2, 'menger', {
    params: { depth: 4, variant: 0, extent: 1, push: 0.2, rate: 0.9, twist: 0.2 },
  });
  algo(T.base, bar(8) + BEAT * 2, bar(9), 'bars', {
    params: { count: 9, phase: 0.3, ramp: 0.12, saturation: 0.9, gain: 1.4 },
  });

  fx(T.flash, bar(8) + BEAT * 2, bar(9), [{ defId: 'strobe', values: { duty: 0.35, amount: 0.7 } }], { bound: undefined, depth: 0 });

  finish(bar(5), bar(9), [
    { defId: 'glow', values: { amount: 12, cutoff: 0.42, radius: 7 } },
    { defId: 'grain', values: { amount: 0.14 } },
  ]);
}

/* =================================================================
 * 3. 成真（bar 9-18）—— 主视觉揭晓
 * ===============================================================*/

function dropOne() {
  const t0 = bar(9);
  const t1 = bar(18);

  algo(T.base, t0, bar(12), 'mandelbulb', {
    params: { power: 8, iter: 9, bail: 2, dist: 2.1, push: 0.15, rate: 1.1 },
    curves: {
      ...cam(bar(12) - t0, 1.14, 1.0),
      dist: ramp(0, 2.5, bar(12) - t0, 1.85),
    },
    transitionOut: { defId: 'GlitchMemories', duration: 0.18 },
  });

  // 主标题：第一版排版 —— 左对齐瑞士
  const title = doc([
    text('ARTMATIC', { x: 176, y: 300, w: 1600, h: 250 }, style({ size: 220, fontWeight: 700, letterSpacing: -12, color: C.ink })),
    rect({ x: 180, y: 556, w: 1070, h: 3 }, { kind: 'solid', color: C.pink }),
    text('许愿式PV一键成真', { x: 178, y: 590, w: 1200 }, style({ size: 78, fontFamily: CN, fontWeight: 700, letterSpacing: 8, color: C.gold })),
    text('0.4.0  /  ALGORITHMIC VIDEO EDITOR', { x: 180, y: 690, w: 1200 }, style({ size: 26, fontFamily: MONO, fontWeight: 400, letterSpacing: 5, color: C.dim })),
  ]);
  card(T.card, t0, bar(11), title, {
    label: 'drop-title',
    curves: {
      'transform.y': keys([[0, 0.58, 'out'], [0.26, 0.5, 'linear']]),
      opacity: keys([[0, 0, 'step'], [0.02, 1, 'linear'], [4.1, 1, 'linear'], [4.24, 0, 'linear']]),
    },
  });

  // 第二拍起的副标题：右下角小字，换一种版式
  const sub = doc([
    text('没有素材。\n只有算法。', { x: 1180, y: 760, w: 620, h: 240 }, style({ size: 54, fontFamily: CN, fontWeight: 700, lineHeight: 1.5, align: 'right', color: C.ink })),
  ]);
  card(T.label, bar(10), bar(11), sub, {
    label: 'drop-sub-cn',
    opacity: 0.9,
    curves: { 'transform.x': keys([[0, 0.54, 'smooth'], [2.1, 0.5, 'smooth']]) },
  });

  // 液体金属：宽幅推进
  algo(T.base, bar(12), bar(15), 'fluid', {
    params: { nozzles: 3, inject: 1.1, radius: 0.12, force: 0.9, motion: 'lissajous', pathScale: 0.6, pathSpeed: 0.5, curl: 14, pressureIter: 20, velDissipation: 0.2, dyeDissipation: 0.12, hue: 0.9, hueSpread: 0.18, saturation: 1, brightness: 1.1, simRes: '256', shading: 1, glow: 0.6, contrast: 1.1, bgMode: 'black', colorBg: '#000000' },
    blend: 'normal',
    curves: cam(bar(15) - bar(12), 1.0, 1.12),
    transitionOut: { defId: 'FilmBurn', duration: 0.3 },
  });

  // 竖排标语：右侧一列，和大标题形成 L 形
  const vert = doc([
    text('一键\n成真', { x: 1640, y: 150, w: 220, h: 780 }, style({ size: 130, fontFamily: CN, fontWeight: 700, lineHeight: 1.15, writingMode: 'vertical-rl', letterSpacing: 10, color: C.ink })),
  ]);
  card(T.card, bar(12), bar(15), vert, {
    label: 'drop-vert',
    curves: { opacity: keys([[0, 0, 'linear'], [0.4, 1, 'linear']]), 'transform.x': keys([[0, 0.5, 'smooth'], [2, 0.47, 'smooth']]) },
  });

  // 粒子星系
  algo(T.base, bar(15), bar(18), 'particles', {
    params: { preset: 'galaxy', count: 60000, rate: 60, life: 6, speed: 0.6, gravityY: 0, pointSize: 3.4, opacity: 0.9, camYaw: 10, camPitch: -8 },
    blend: 'add',
    curves: { 'transform.rot': ramp(0, -0.02, bar(18) - bar(15), 0.02), ...cam(bar(18) - bar(15), 1.12, 1.0) },
    transitionOut: { defId: 'ZoomInCircles', duration: 0.24 },
  });

  const num = doc([
    text('01', { x: 140, y: 120, w: 400 }, style({ size: 150, fontFamily: MONO, fontWeight: 700, letterSpacing: -8, color: C.cyan })),
    text('ALGORITHM / SOURCE', { x: 150, y: 300, w: 900 }, style({ size: 24, fontFamily: MONO, fontWeight: 400, letterSpacing: 6, color: C.dim })),
  ]);
  card(T.label, bar(15), bar(18), num, {
    label: 'drop-num',
    opacity: 0.85,
  });

  fx(T.fx, bar(9), bar(12), [{ defId: 'channel-split', values: { amount: 8, angle: 0.1 } }], { depth: 0, opacity: 0.45 });

  finish(bar(9), bar(12), [
    { defId: 'glow', values: { amount: 9, cutoff: 0.5, radius: 6 } },
    { defId: 'grain', values: { amount: 0.12 } },
    { defId: 'vignette', values: { size: 0.7, amount: 0.4 } },
  ]);
  finish(bar(12), bar(18), [
    { defId: 'grade-basic', values: { contrast: 1.06, saturation: 1.08 } },
    { defId: 'grain', values: { amount: 0.12 } },
  ]);
}

/* =================================================================
 * 4. 排版（bar 18-25）—— 三种版式连续演示
 * ===============================================================*/

function typography() {
  algo(T.base, bar(18), bar(21), 'grid', {
    params: { cells: 18, thickness: 0.05, major: 4, colorLine: '#2a1747', colorBg: '#0a0712', scroll: 0.15 },
    curves: cam(bar(21) - bar(18), 1.1, 1.0),
  });

  // 版式 A：瑞士网格 —— 左标题 + 右侧三行说明 + 一条基线
  const A = doc([
    text('排版', { x: 150, y: 220, w: 700, h: 340 }, style({ size: 260, fontFamily: CN, fontWeight: 700, lineHeight: 1.0, color: C.ink, letterSpacing: 4 })),
    text('TYPOGRAPHY\nEDITOR', { x: 148, y: 570, w: 760, h: 160 }, style({ size: 40, fontFamily: MONO, fontWeight: 400, lineHeight: 1.4, letterSpacing: 8, color: C.pink })),
    rect({ x: 150, y: 760, w: 1620, h: 2 }, { kind: 'solid', color: C.lila }),
    text('22 个程序化图形  ·  中文竖排  ·  逐字动画  ·  布尔运算', { x: 150, y: 790, w: 1500 }, style({ size: 32, fontFamily: CN, fontWeight: 400, letterSpacing: 3, color: C.dim })),
    text('文字不必只是字幕。', { x: 1080, y: 240, w: 700, h: 200 }, style({ size: 64, fontFamily: CN, fontWeight: 700, lineHeight: 1.4, align: 'right', color: C.gold })),
  ]);
  card(T.card, bar(18), bar(21), A, {
    label: 'typo-a',
    curves: {
      opacity: keys([[0, 0, 'linear'], [0.3, 1, 'linear']]),
      'transform.x': keys([[0, 0.52, 'smooth'], [2.4, 0.5, 'smooth']]),
    },
  });

  algo(T.base, bar(21), bar(23), 'letterbox', {
    params: { aspect: 0.5, color: '#000000' },
    blend: 'normal',
  });
  algo(T.base2, bar(21), bar(23), 'noise-field', {
    params: { family: 'simplex', scale: 3.2, octaves: 5, gain: 0.55, warp: 0.5, evolve: 0, speed: 0.2, levels: 3, invert: 1 },
    blend: 'screen',
    opacity: 0.55,
    curves: cam(bar(23) - bar(21), 1.0, 1.14),
  });

  // 版式 B：2×2 网格卡片 —— 四个能力块
  const cell = (x: number, y: number, n: string, zh: string, en: string) => [
    text(n, { x: x + 4, y, w: 700 }, style({ size: 26, fontFamily: MONO, fontWeight: 400, letterSpacing: 5, color: C.pink })),
    text(zh, { x, y: y + 46, w: 720 }, style({ size: 62, fontFamily: CN, fontWeight: 700, color: C.ink })),
    text(en, { x, y: y + 132, w: 720 }, style({ size: 24, fontFamily: MONO, fontWeight: 400, letterSpacing: 4, color: C.dim })),
  ];
  const B = doc([
    ...cell(150, 170, '01', '关键帧曲线', 'KEYFRAME CURVES'),
    ...cell(1010, 170, '02', '实时特效链', 'LIVE EFFECT STACK'),
    ...cell(150, 560, '03', '多轨合成', 'MULTI-TRACK COMPOSITE'),
    ...cell(1010, 560, '04', '导出即预览', 'EXPORT = PREVIEW'),
    rect({ x: 950, y: 150, w: 2, h: 800 }, { kind: 'solid', color: C.lila }),
    rect({ x: 150, y: 500, w: 1620, h: 2 }, { kind: 'solid', color: C.lila }),
  ]);
  card(T.card, bar(21), bar(23), B, {
    label: 'typo-b',
    curves: { opacity: keys([[0, 0, 'step'], [0.02, 1, 'linear']]) },
  });

  algo(T.base, bar(23), bar(25), 'gradient', {
    params: { mode: 'linear', angle: 0.62, softness: 1, bands: 0, speed: 0.12, colorA: '#1a0f2e', colorB: '#ff2e93' },
  });
  algo(T.base2, bar(23), bar(25), 'kinetic-shapes', {
    params: { shape: 'square', layout: 'grid', density: 6, jitter: 0.2, size: 0.36, spin: 0.1, rate: 1.1, duty: 0.5, colorA: '#ffd400', colorB: '#ff2e93', bg: '#000000' },
    blend: 'add',
    opacity: 0.5,
  });

  // 版式 C：错位三行 + 3D 倾斜
  const C3 = doc([
    text('许愿式', { x: 180, y: 240, w: 1000, h: 200 }, style({ size: 150, fontFamily: CN, fontWeight: 700, color: C.ink })),
    text('PV', { x: 620, y: 380, w: 600, h: 260 }, style({ size: 240, fontFamily: SANS, fontWeight: 700, letterSpacing: -14, color: C.gold })),
    text('一键成真', { x: 300, y: 630, w: 1100, h: 200 }, style({ size: 150, fontFamily: CN, fontWeight: 700, color: C.pink })),
  ]);
  card(T.card, bar(23), bar(25), C3, {
    label: 'typo-c',
    curves: {
      'transform.rot': ramp(0, -0.025, 2, 0.01),
      opacity: keys([[0, 0, 'step'], [0.02, 1, 'linear']]),
    },
  });

  finish(bar(18), bar(25), [
    { defId: 'grain', values: { amount: 0.1 } },
    { defId: 'vignette', values: { size: 0.72, amount: 0.34 } },
  ]);
}

/* =================================================================
 * 5. 生成器（bar 25-32）—— 一小节一换
 * ===============================================================*/

function generators() {
  const looks: { g: string; p: Record<string, number | string> }[] = [
    { g: 'newton', p: { power: 3, maxIter: 96, zoom: 2.2, colorA: '#06040c', colorB: '#22d3ff' } },
    { g: 'lyapunov', p: { iterations: 240, aMin: 2.6, aMax: 4, bMin: 2.2, bMax: 4, scale: 1.2, colorStable: '#06040c', colorChaos: '#ffd400' } },
    { g: 'kleinian', p: {} },
    { g: 'mandelbrot', p: { zoom: 1.4, colorA: '#06040c', colorB: '#ff2e93' } },
    { g: 'apollonian', p: { iter: 7, scale: 1.06, dist: 2.1, push: 0.3, rate: 1.1 } },
    { g: 'menger', p: { depth: 4, variant: 1, push: 0.3, rate: 1.4, twist: 0.35 } },
    { g: 'bifurcation', p: {} },
  ];
  for (let i = 0; i < looks.length; i += 1) {
    const l = looks[i]!;
    const s = bar(25 + i);
    const e = bar(26 + i);
    const id = algo(T.base, s, e, l.g, {
      params: l.p,
      curves: cam(e - s, 1.0, 1.1),
      transitionOut: i % 2 === 0 ? { defId: 'BlocksDissolve', duration: 0.16 } : undefined,
    });
    // 每小节第一拍：绑定在这一层上的短促故障
    fx(T.fx, s, s + 0.2, [{ defId: 'flash-glitch', values: {} }], { bound: id, opacity: 0.55 });
  }

  // 常驻小标：右下标尺式读数
  const ticks = doc([
    text('GENERATORS / 46', { x: 1180, y: 940, w: 640 }, style({ size: 22, fontFamily: MONO, fontWeight: 400, letterSpacing: 5, color: C.dim, align: 'right' })),
    rect({ x: 1180, y: 982, w: 600, h: 2 }, { kind: 'solid', color: C.pink }),
  ]);
  card(T.label, bar(25), bar(32), ticks, { label: 'gen-ticks', opacity: 0.8 });

  finish(bar(25), bar(32), [
    { defId: 'grain', values: { amount: 0.12 } },
    { defId: 'grade-basic', values: { contrast: 1.05, saturation: 1.1 } },
  ]);
}

/* =================================================================
 * 6. 卡点（bar 32-41）—— 一个主画面上打拍子
 * ===============================================================*/

function accents() {
  const hero = algo(T.base, bar(32), bar(37), 'fluid', {
    params: { nozzles: 5, inject: 0.9, radius: 0.1, force: 1.2, motion: 'orbit', pathScale: 0.8, pathSpeed: 0.9, curl: 22, pressureIter: 22, velDissipation: 0.3, dyeDissipation: 0.2, hue: 0.86, hueSpread: 0.3, saturation: 1, brightness: 1.2, simRes: '256', shading: 1, glow: 0.8, contrast: 1.15, bgMode: 'black', colorBg: '#05030a' },
    curves: { 'transform.rot': ramp(0, 0, bar(37) - bar(32), 0.06) },
  });

  // 每小节第一拍 + 第三拍：两种不同质地的短促响应
  for (let b = 32; b < 37; b += 1) {
    const s = bar(b);
    fx(T.fx, s, s + BEAT * 0.75, [{ defId: 'slices', values: { count: 44, amount: 0.14, coverage: 0.6 } }], { bound: hero, opacity: 0.85 });
    if (b % 2 === 0) {
      fx(T.fx, s + BEAT * 2, s + BEAT * 2 + BEAT * 0.5, [{ defId: 'rgb-burst', values: { amplitude: 3.4 } }], { bound: hero, opacity: 0.7 });
    }
  }

  algo(T.base, bar(37), bar(39), 'scene-flow', {
    params: {},
    curves: cam(bar(39) - bar(37), 1.0, 1.16),
    transitionOut: { defId: 'Swirl', duration: 0.2 },
  });
  algo(T.base, bar(39), bar(41), 'scene-strands', {
    params: {},
    curves: cam(bar(41) - bar(39), 1.0, 1.1),
  });

  // 计数器：拍点上一格格跳，证明这是软件
  const counts = doc([
    text('BEAT 128 / BAR 32', { x: 130, y: 132, w: 800 }, style({ size: 24, fontFamily: MONO, fontWeight: 400, letterSpacing: 6, color: C.cyan })),
    text('×', { x: 1740, y: 880, w: 120 }, style({ size: 90, fontFamily: SANS, fontWeight: 700, color: C.pink })),
  ]);
  card(T.label, bar(32), bar(41), counts, {
    label: 'accents-hud',
    opacity: 0.9,
  });

  finish(bar(32), bar(41), [
    { defId: 'glow', values: { amount: 8, cutoff: 0.5, radius: 6 } },
    { defId: 'grain', values: { amount: 0.12 } },
  ]);
}

/* =================================================================
 * 7. 留白（bar 41-49）—— 只有字
 * ===============================================================*/

function breath() {
  solid(T.base, bar(41), bar(49), '#08060f');
  algo(T.base2, bar(41), bar(49), 'gradient', {
    params: { mode: 'radial', softness: 1, bands: 0, speed: 0.04, colorA: '#2a1747', colorB: '#08060f' },
    opacity: 0.9,
    curves: cam(bar(49) - bar(41), 1.0, 1.12),
  });

  const L1 = doc([
    text('愿望写下的一刻，', { x: 210, y: 330, w: 1500, h: 190 }, style({ size: 104, fontFamily: CN, fontWeight: 400, lineHeight: 1.5, color: C.ink, letterSpacing: 4 })),
    text('画面就已经在算。', { x: 210, y: 470, w: 1500, h: 190 }, style({ size: 104, fontFamily: CN, fontWeight: 700, lineHeight: 1.5, color: C.gold, letterSpacing: 4 })),
    text('the frame is already being computed', { x: 214, y: 690, w: 1400 }, style({ size: 34, fontFamily: SERIF, fontStyle: 'italic', fontWeight: 400, letterSpacing: 1, color: C.dim })),
  ]);
  card(T.card, bar(41), bar(49), L1, {
    label: 'breath-line',
    curves: {
      opacity: keys([[0, 0, 'linear'], [1.2, 1, 'linear'], [7.4, 1, 'linear'], [8.2, 0.9, 'linear']]),
      'transform.y': keys([[0, 0.512, 'smooth'], [7.9, 0.5, 'smooth']]),
    },
  });

  const L2 = doc([
    rect({ x: 214, y: 640, w: 120, h: 2 }, { kind: 'solid', color: C.pink }),
  ]);
  card(T.label, bar(43), bar(49), L2, { label: 'breath-rule', opacity: 0.9 });

  finish(bar(41), bar(49), [
    { defId: 'grain', values: { amount: 0.2 } },
    { defId: 'vignette', values: { size: 0.55, amount: 0.7 } },
  ]);
}

/* =================================================================
 * 8. 叠层（bar 49-57）—— 多轨合成被看见
 * ===============================================================*/

function stackBuild() {
  const t0 = bar(49);
  const mergeAt = bar(53);
  const bands: { track: string; g: string; p: Record<string, number | string> }[] = [
    { track: T.base, g: 'gradient', p: { mode: 'linear', angle: 0.2, colorA: '#140a24', colorB: '#22d3ff', speed: 0.2 } },
    { track: T.base2, g: 'grid', p: { cells: 14, thickness: 0.05, colorLine: '#ff2e93', colorBg: '#000000' } },
    { track: T.bandA, g: 'bars', p: { count: 12, ramp: 0.2, saturation: 1, gain: 1.2 } },
    { track: T.bandB, g: 'streamlines', p: { density: 20, speed: 0.9, color: '#ffd400', bg: '#000000' } },
  ];
  const n = bands.length;

  bands.forEach((b, i) => {
    const s = t0 + i * 0.5;
    const y0 = 0.06 + (i * 0.9) / (n - 1);
    algo(b.track, s, mergeAt + 1.2, b.g, {
      params: b.p,
      blend: 'screen',
      opacity: 0.9,
      transform: { sy: 1 / n, y: y0 },
      curves: {
        // 藏起来等入场：sx/sy 阶梯，避免半条带占位
        'transform.sy': keys([
          [0, 0.001, 'step'],
          [0.05, 1 / n, 'linear'],
          [mergeAt + 1.2 - s, 1 / n, 'linear'],
          [mergeAt + 1.2 - s + 0.9, 1, 'smooth'],
        ]),
        'transform.y': keys([
          [0, y0, 'linear'],
          [mergeAt + 1.2 - s, y0, 'linear'],
          [mergeAt + 1.2 - s + 0.9, 0.5, 'smooth'],
        ]),
      },
    });
  });

  algo(T.bandC, mergeAt + 1.2, bar(57), 'mandelbulb', {
    params: { power: 8, iter: 9, dist: 2.2, push: 0.1, rate: 1.2 },
    curves: cam(bar(57) - mergeAt - 1.2, 1.0, 1.16),
    transitionOut: { defId: 'CrossZoom', duration: 0.22 },
  });

  const merged = doc([
    text('四条轨  ·  一次合成', { x: 150, y: 912, w: 1000 }, style({ size: 40, fontFamily: CN, fontWeight: 700, letterSpacing: 6, color: C.ink })),
    text('FOUR TRACKS / ONE COMPOSITE', { x: 150, y: 972, w: 1000 }, style({ size: 22, fontFamily: MONO, fontWeight: 400, letterSpacing: 5, color: C.dim })),
  ]);
  card(T.label, t0, mergeAt + 2.2, merged, {
    label: 'stack-label',
    opacity: 0.85,
    curves: { opacity: keys([[0, 0, 'linear'], [1.2, 1, 'linear']]) },
  });

  finish(bar(49), bar(57), [
    { defId: 'glow', values: { amount: 8, cutoff: 0.45, radius: 6 } },
    { defId: 'grain', values: { amount: 0.12 } },
  ]);
}

/* =================================================================
 * 9. 再临（bar 57-64）
 * ===============================================================*/

function dropTwo() {
  algo(T.base, bar(57), bar(60), 'tunnel-3d-three', {
    params: {},
    curves: { 'transform.rot': ramp(0, -0.08, bar(60) - bar(57), 0.08) },
    transitionOut: { defId: 'DoomScreenTransition', duration: 0.24 },
  });
  algo(T.base, bar(60), bar(62), 'apollonian', {
    params: { iter: 8, scale: 1.02, dist: 2.0, push: 0.4, rate: 0.9 },
    curves: cam(bar(62) - bar(60), 1.16, 1.0),
  });
  algo(T.base, bar(62), bar(64), 'particles', {
    params: { preset: 'spark', count: 40000, rate: 90, life: 3, speed: 1.4, gravityY: 0.4, pointSize: 2.6, opacity: 1, camYaw: 0, camPitch: 0 },
    blend: 'add',
  });

  // 版式 D：居中巨字 + 描边空心
  const D = doc([
    text('ARTMATIC', { x: 120, y: 380, w: 1680, h: 300 }, style({ size: 300, fontWeight: 700, letterSpacing: -16, align: 'center', color: C.pink })),
    text('0.4.0', { x: 120, y: 700, w: 1680 }, style({ size: 70, fontFamily: MONO, fontWeight: 400, letterSpacing: 18, align: 'center', color: C.ink })),
  ]);
  card(T.card, bar(58), bar(62), D, {
    label: 'drop2-title',
    curves: {
      opacity: keys([[0, 0, 'step'], [0.02, 1, 'linear']]),
      'transform.sx': keys([[0, 1.1, 'smooth'], [2.2, 1, 'linear']]),
      'transform.sy': keys([[0, 1.1, 'smooth'], [2.2, 1, 'linear']]),
    },
  });

  fx(T.fx, bar(57), bar(60), [{ defId: 'feedback', values: { decay: 0.55, scale: 0.1, rotate: 3, hue: 8 } }], { depth: 1, opacity: 0.6 });

  finish(bar(57), bar(64), [
    { defId: 'glow', values: { amount: 10, cutoff: 0.5, radius: 7 } },
    { defId: 'grain', values: { amount: 0.1 } },
    { defId: 'vignette', values: { size: 0.74, amount: 0.3 } },
  ]);
}

/* =================================================================
 * 10. 万象（bar 64-77）—— 一小节一种设计语言
 * ===============================================================*/

interface Look {
  g: string;
  p: Record<string, number | string>;
  fx?: { defId: string; values?: Record<string, number | string> }[];
  fxBound?: boolean;
  word?: string;
  sub?: string;
  color?: string;
  paperCard?: boolean;
  blend?: string;
  rot?: number;
}

function mashup() {
  const looks: Look[] = [
    // 01 瑞士海报
    {
      g: 'grid',
      p: { cells: 8, thickness: 0.03, major: 2, colorLine: '#141018', colorBg: '#f4f1ec', scroll: 0 },
      word: 'grid',
      sub: 'SWISS / 01',
      color: '#141018',
    },
    // 02 半调波普
    { g: 'kinetic-shapes', p: { shape: 'circle', layout: 'random', density: 10, size: 0.5, rate: 1.4, colorA: '#ff2e93', colorB: '#ffd400', bg: '#ffffff' }, fx: [{ defId: 'halftone', values: { scale: 7, angle: 30, contrast: 1.4 } }], word: 'dot', sub: 'POP / 02', color: '#141018' },
    // 03 蒸汽波
    { g: 'gradient', p: { mode: 'linear', angle: 0.0, colorA: '#ff2e93', colorB: '#22d3ff', bands: 12, speed: 0.3 }, fx: [{ defId: 'scanlines', values: { intensity: 0.35, spacing: 3 } }], word: 'vapor', sub: 'WAVE / 03', color: '#ffffff' },
    // 04 漫画分格
    { g: 'bars', p: { count: 5, ramp: 0.1, saturation: 0.7, gain: 1.6 }, fx: [{ defId: 'posterize', values: { levels: 4 } }, { defId: 'sobel-neon', values: { width: 1.2, neon: 1, bgColor: '#ffffff' } }], word: 'panel', sub: 'COMIC / 04', color: '#ffffff' },
    // 05 3D 场景
    { g: 'scene-3d', p: {}, word: '3d', sub: 'SCENE / 05', color: '#ffd400' },
    // 06 等距像素
    { g: 'grid', p: { cells: 32, thickness: 0.12, major: 0, colorLine: '#22d3ff', colorBg: '#05070d', scroll: 0.4 }, fx: [{ defId: 'pixelate', values: { size: 6 } }], word: 'iso', sub: 'VOXEL / 06', color: '#22d3ff' },
    // 07 有机流体
    { g: 'fluid', p: { nozzles: 6, inject: 1.2, radius: 0.14, force: 1.4, motion: 'sweep', hue: 0.55, hueSpread: 0.4, saturation: 1, brightness: 1.2, simRes: '256', shading: 1, glow: 0.7, bgMode: 'black', colorBg: '#000000' }, word: 'flow', sub: 'ORGANIC / 07', color: '#ffffff' },
    // 08 数据故障
    { g: 'noise-field', p: { family: 'simplex', scale: 6, octaves: 4, warp: 0.9, speed: 0.3, levels: 4 }, fx: [{ defId: 'slices', values: { count: 80, amount: 0.2 } }, { defId: 'channel-split', values: { amount: 14 } }], word: 'error', sub: 'GLITCH / 08', color: '#22d3ff' },
    // 09 黑金
    { g: 'apollonian', p: { iter: 9, scale: 1.0, dist: 2.2, push: 0.5, rate: 0.6, colorA: '#000000', colorB: '#ffd400' }, fx: [{ defId: 'glow', values: { amount: 18, cutoff: 0.4, radius: 8 } }], word: 'lux', sub: 'GOLD / 09', color: '#ffd400' },
    // 10 极简白（纸质卡片）
    { g: 'solid', p: {}, word: 'less', sub: 'MINIMAL / 10', color: '#141018', paperCard: true },
    // 11 霓虹描边
    { g: 'polyhedron', p: { speed: 1.6, scale: 0.9, weight: 2.4, glow: 1.4, color: '#ff2e93', bg: '#000000' }, fx: [{ defId: 'sobel-neon', values: { width: 1.6, neon: 1, brightness: 1.2, bgColor: '#000000' } }], word: 'neon', sub: 'NEON / 11', color: '#ff2e93' },
    // 12 印刷 CMYK
    { g: 'kinetic-shapes', p: { shape: 'triangle', layout: 'grid', density: 7, size: 0.42, rate: 0.9, colorA: '#00c2ff', colorB: '#ff2e93', bg: '#f4f1ec' }, fx: [{ defId: 'halftone', values: { scale: 5, angle: 45, contrast: 1.1 } }, { defId: 'duotone', values: { shadowColor: '#0066ff', highlightColor: '#ff2e93', intensity: 0.9 } }], word: 'print', sub: 'CMYK / 12', color: '#141018' },
    // 13 收束
    { g: 'solid', p: {}, word: '真', sub: 'TRUE / 13', color: '#ffd400' },
  ];

  for (let i = 0; i < looks.length; i += 1) {
    const l = looks[i]!;
    const s = bar(64 + i);
    const e = bar(65 + i);
    const dur = e - s;
    const isLast = i === looks.length - 1;

    if (l.g === 'solid') {
      solid(T.base, s, e, l.paperCard ? C.coal : C.void);
    } else {
      algo(T.base, s, e, l.g, {
        params: l.p,
        curves: cam(dur, 1.0, 1.09),
        transitionOut: isLast ? undefined : { defId: 'GlitchMemories', duration: 0.12 },
      });
    }
    if (l.fx) fx(T.fx, s, e, l.fx, { depth: 1, opacity: 1 });

    if (l.word) {
      const big = l.paperCard === true;
      const els: TypographyElement[] = [
        text(l.word, { x: 170, y: 300, w: 1400, h: 420 }, style({ size: big ? 300 : 260, fontFamily: SERIF, fontStyle: 'italic', fontWeight: 400, letterSpacing: -8, color: l.color ?? C.ink })),
        text(l.sub ?? '', { x: 176, y: 760, w: 900 }, style({ size: 26, fontFamily: MONO, fontWeight: 400, letterSpacing: 8, color: big ? '#6b6560' : C.dim })),
      ];
      if (big) {
        els.push(rect({ x: 170, y: 720, w: 120, h: 3 }, { kind: 'solid', color: '#141018' }));
      }
      const d = doc(els, big ? { bg: { kind: 'solid', color: C.paper } } : {});
      card(T.card, s, e, d, {
        label: `mash-${i + 1}`,
        opacity: 1,
        transform: big ? { sx: 0.72, sy: 0.72, x: 0.5, y: 0.44 } : {},
      });
    }
  }

  // 混剪段的统一收尾调色：不做，保持每种风格的原始色温
}

/* =================================================================
 * 11. 收束（bar 77-81）
 * ===============================================================*/

function tail() {
  algo(T.base, bar(77), bar(81), 'apollonian', {
    params: { iter: 8, scale: 0.96, dist: 2.3, push: 0.2, rate: 0.3, colorA: '#08060f', colorB: '#ffd400' },
    blend: 'normal',
    curves: cam(bar(81) - bar(77), 1.0, 1.08),
  });

  const d = doc([
    text('许愿式 PV  ·  一键成真', { x: 0, y: 400, w: 1920, h: 170 }, style({ size: 112, fontFamily: CN, fontWeight: 700, letterSpacing: 10, align: 'center', color: C.ink })),
    text('ARTMATIC 0.4.0', { x: 0, y: 596, w: 1920 }, style({ size: 40, fontFamily: MONO, fontWeight: 400, letterSpacing: 16, align: 'center', color: C.gold })),
  ]);
  card(T.card, bar(77), bar(81), d, {
    label: 'tail-slogan',
    curves: {
      opacity: keys([[0, 0, 'linear'], [0.9, 1, 'linear']]),
      'transform.sy': keys([[0, 1.04, 'smooth'], [4.2, 1, 'linear']]),
    },
  });

  finish(bar(77), bar(81), [
    { defId: 'glow', values: { amount: 7, cutoff: 0.5, radius: 6 } },
    { defId: 'vignette', values: { size: 0.6, amount: 0.55 } },
  ]);
}

/* =================================================================
 * 12. 落款（bar 81-84）
 * ===============================================================*/

function outro() {
  solid(T.base, bar(81), 176.54, C.void);
  const d = doc([
    text('ARTMATIC', { x: 0, y: 440, w: 1920, h: 200 }, style({ size: 150, fontWeight: 700, letterSpacing: -6, align: 'center', color: C.ink })),
    text('0.4.0', { x: 0, y: 640, w: 1920 }, style({ size: 32, fontFamily: MONO, fontWeight: 400, letterSpacing: 14, align: 'center', color: C.dim })),
  ]);
  card(T.card, bar(81), 176.54, d, {
    label: 'outro-mark',
    curves: { opacity: keys([[0, 0, 'linear'], [2.2, 1, 'linear'], [4.9, 1, 'linear'], [6.2, 0, 'linear']]) },
  });
}

/* --------------------------------------------------------------- 组装 */

intro();
buildUp();
dropOne();
typography();
generators();
accents();
breath();
stackBuild();
dropTwo();
mashup();
tail();
outro();

const project: Project = {
  schemaVersion: 25,
  name: 'Artmatic 0.4.0：许愿式PV一键成真',
  seed: 170369308,
  fps: FPS,
  resolution: { w: 1920, h: 1080 },
  duration: DURATION,
  beatGrid: { bpm: BPM, offset: OFFSET, beatsPerBar: 4 },
  overlapBehavior: 'reject',
  assets: {
    '91142e79-047e-4b3a-bc2b-510a0d3fd60e': {
      id: '91142e79-047e-4b3a-bc2b-510a0d3fd60e',
      kind: 'audio',
      name: '甜度爆表的魔法少女变身曲 - 1.甜度爆表的魔法少女变身曲(Av114900961658222,P1).mp3',
      durationSec: 176.54131519274375,
    },
  } as unknown as Project['assets'],
  tracks: [
    { kind: 'visual', id: T.flash, name: 'V8 闪', enabled: true, clips: [] },
    { kind: 'visual', id: T.over, name: 'V7 叠', enabled: true, clips: [] },
    { kind: 'visual', id: T.grade, name: 'V6 调', enabled: true, clips: [] },
    { kind: 'visual', id: T.fx, name: 'V5 效', enabled: true, clips: [] },
    { kind: 'visual', id: T.card, name: 'V4 主字', enabled: true, clips: [] },
    { kind: 'visual', id: T.label, name: 'V3 副字', enabled: true, clips: [] },
    { kind: 'visual', id: T.base2, name: 'V2 层', enabled: true, clips: [] },
    { kind: 'visual', id: T.base, name: 'V1 底', enabled: true, clips: [] },
    { kind: 'visual', id: T.bandA, name: 'V0a 带', enabled: true, clips: [] },
    { kind: 'visual', id: T.bandB, name: 'V0b 带', enabled: true, clips: [] },
    { kind: 'visual', id: T.bandC, name: 'V0c 带', enabled: true, clips: [] },
    {
      kind: 'audio',
      id: '72c934ba-4e10-4556-acb4-07a2ff97ea0a',
      name: 'A1',
      enabled: true,
      bus: 'master',
      clips: [
        {
          kind: 'audio',
          id: '7a0b88f4-ea1b-444d-bc4c-5abcbc1e8bfc',
          start: 0,
          end: 176.54131519274375,
          label: 'Kirara Magic - Magical Girl',
          fadeSec: 0,
          curves: {},
          assetId: '91142e79-047e-4b3a-bc2b-510a0d3fd60e',
          srcIn: 0,
        },
      ],
    },
  ] as unknown as Project['tracks'],
  sections: SECTIONS.map((s) => ({ id: s.id, name: s.name, start: s.start, color: s.color, source: 'auto' as const })),
  beatMarks: [],
  issues: [],
  modulators: [],
  typographyTheme: 'magenta',
} as unknown as Project;

for (const t of project.tracks as { kind: string; id: string; clips: Clip[] }[]) {
  if (t.kind !== 'visual') continue;
  const list = tracks.get(t.id) ?? [];
  list.sort((a, b) => a.start - b.start);
  t.clips = list as never;
}

mkdirSync('scratch/out', { recursive: true });
writeFileSync('scratch/out/project.json', JSON.stringify(project, null, 1));
const stat = (project.tracks as { kind: string; name: string; clips: unknown[] }[])
  .map((t) => `${t.name}:${t.clips.length}`)
  .join('  ');
console.log(stat);
console.log('sections', project.sections.length, 'duration', project.duration);
