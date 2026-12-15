/**
 * taxonomy.ts — 特效与转场的**画面意图**分组（选择器与 Agent 共用的唯一分类）。
 *
 * 分的是「画面会变成什么」，不是「用了什么算法」：同一个扭曲可以由位移、
 * 极坐标或噪声实现，挑特效的人只关心结果。结构事实（反馈 / 多 pass / 吃音频）
 * 不在这里，它们在能力清单的 `flags` 里。
 *
 * 新特效 / 转场由覆盖率单测逼着在这里落组，漏登记会报错，而不是在选择器里
 * 落到一个看不见的分组。
 */

import type { MessageKey } from '../i18n/locales';

export interface IntentDef<T extends string> {
  id: T;
  labelKey: MessageKey;
  descKey: MessageKey;
}

export type EffectIntentId =
  | 'grade'
  | 'distort'
  | 'degrade'
  | 'channel-split'
  | 'color-glitch'
  | 'tear'
  | 'jitter'
  | 'fragment'
  | 'blur'
  | 'trail'
  | 'geometry'
  | 'texture'
  | 'stylize'
  | 'other';

export const EFFECT_INTENTS: readonly IntentDef<EffectIntentId>[] = [
  { id: 'grade', labelKey: 'fx.intent.grade', descKey: 'fx.intentDesc.grade' },
  { id: 'distort', labelKey: 'fx.intent.distort', descKey: 'fx.intentDesc.distort' },
  { id: 'degrade', labelKey: 'fx.intent.degrade', descKey: 'fx.intentDesc.degrade' },
  { id: 'channel-split', labelKey: 'fx.intent.channelSplit', descKey: 'fx.intentDesc.channelSplit' },
  { id: 'color-glitch', labelKey: 'fx.intent.colorGlitch', descKey: 'fx.intentDesc.colorGlitch' },
  { id: 'tear', labelKey: 'fx.intent.tear', descKey: 'fx.intentDesc.tear' },
  { id: 'jitter', labelKey: 'fx.intent.jitter', descKey: 'fx.intentDesc.jitter' },
  { id: 'fragment', labelKey: 'fx.intent.fragment', descKey: 'fx.intentDesc.fragment' },
  { id: 'blur', labelKey: 'fx.intent.blur', descKey: 'fx.intentDesc.blur' },
  { id: 'trail', labelKey: 'fx.intent.trail', descKey: 'fx.intentDesc.trail' },
  { id: 'geometry', labelKey: 'fx.intent.geometry', descKey: 'fx.intentDesc.geometry' },
  { id: 'texture', labelKey: 'fx.intent.texture', descKey: 'fx.intentDesc.texture' },
  { id: 'stylize', labelKey: 'fx.intent.stylize', descKey: 'fx.intentDesc.stylize' },
  { id: 'other', labelKey: 'fx.intent.other', descKey: 'fx.intentDesc.other' },
];

/** 每个内置特效的唯一意图。插件不在表里，落到 `other`。 */
export const EFFECT_INTENT_BY_ID: Readonly<Record<string, EffectIntentId>> = {
  ascii: 'stylize',
  'audio-bars': 'texture',
  'beat-pulse': 'jitter',
  bleach: 'grade',
  blur: 'blur',
  'bokeh-defocus': 'blur',
  'box-tracker': 'texture',
  bulge: 'distort',
  'camera-shake': 'jitter',
  'channel-split': 'channel-split',
  'channel-split-prism': 'channel-split',
  'circle-warp': 'distort',
  'color-correction': 'grade',
  'color-halves': 'color-glitch',
  composite: 'degrade',
  'data-bend': 'fragment',
  duotone: 'grade',
  echo: 'trail',
  edges: 'stylize',
  emboss: 'stylize',
  'fast-mosh': 'fragment',
  feedback: 'trail',
  'fiber-displace': 'distort',
  'grade-basic': 'grade',
  'grade-curves': 'grade',
  'grade-lut': 'grade',
  'grade-qualifier': 'grade',
  fisheye: 'distort',
  flip: 'geometry',
  'flash-glitch': 'color-glitch',
  'flow-contours': 'distort',
  ghosting: 'trail',
  glow: 'texture',
  godray: 'texture',
  grain: 'texture',
  halftone: 'stylize',
  'hold-trail': 'trail',
  'hsv-swap': 'color-glitch',
  jitter: 'jitter',
  kaleido: 'geometry',
  'kino-datamosh': 'fragment',
  'kino-feedback': 'trail',
  lcd: 'degrade',
  'lens-flare': 'texture',
  'liquid-light': 'texture',
  melt: 'distort',
  mirror: 'geometry',
  'motion-blur': 'blur',
  'motion-mask': 'trail',
  'neon-edges': 'stylize',
  'nested-shrink': 'geometry',
  'optical-flow': 'distort',
  petri: 'distort',
  'pixel-shifter': 'distort',
  'pixel-sort': 'fragment',
  pixelate: 'degrade',
  polar: 'geometry',
  posterize: 'degrade',
  'radial-blur': 'blur',
  reflection: 'texture',
  relief: 'stylize',
  'resize-glitch': 'tear',
  'rgb-burst': 'color-glitch',
  'rgb-strobe': 'color-glitch',
  'ring-warp': 'distort',
  ripple: 'distort',
  scanlines: 'texture',
  'screen-jump': 'tear',
  shake: 'jitter',
  sharpen: 'degrade',
  shockwave: 'distort',
  slices: 'tear',
  smear: 'distort',
  'sobel-neon': 'stylize',
  'soft-glitch': 'fragment',
  solarize: 'color-glitch',
  'soviet-quality': 'degrade',
  stereoscopic: 'geometry',
  strobe: 'trail',
  stutter: 'trail',
  'stylize-glitch': 'fragment',
  swirl: 'distort',
  thermal: 'grade',
  tile: 'geometry',
  'tile-shuffle': 'fragment',
  'transform-3d': 'geometry',
  'trio-tone': 'grade',
  tunnel: 'geometry',
  vhs: 'degrade',
  vignette: 'texture',
  wobble: 'distort',
  zoom: 'distort',
};

export function effectIntentOf(id: string): EffectIntentId {
  return EFFECT_INTENT_BY_ID[id] ?? 'other';
}

export type TransitionIntentId =
  | 'dissolve'
  | 'wipe'
  | 'shape'
  | 'zoom'
  | 'fold'
  | 'glitch'
  | 'light'
  | 'organic'
  | 'blur'
  | 'other';

export const TRANSITION_INTENTS: readonly IntentDef<TransitionIntentId>[] = [
  { id: 'dissolve', labelKey: 'tns.intent.dissolve', descKey: 'tns.intentDesc.dissolve' },
  { id: 'wipe', labelKey: 'tns.intent.wipe', descKey: 'tns.intentDesc.wipe' },
  { id: 'shape', labelKey: 'tns.intent.shape', descKey: 'tns.intentDesc.shape' },
  { id: 'zoom', labelKey: 'tns.intent.zoom', descKey: 'tns.intentDesc.zoom' },
  { id: 'fold', labelKey: 'tns.intent.fold', descKey: 'tns.intentDesc.fold' },
  { id: 'glitch', labelKey: 'tns.intent.glitch', descKey: 'tns.intentDesc.glitch' },
  { id: 'light', labelKey: 'tns.intent.light', descKey: 'tns.intentDesc.light' },
  { id: 'organic', labelKey: 'tns.intent.organic', descKey: 'tns.intentDesc.organic' },
  { id: 'blur', labelKey: 'tns.intent.blur', descKey: 'tns.intentDesc.blur' },
  { id: 'other', labelKey: 'tns.intent.other', descKey: 'tns.intentDesc.other' },
];

export const TRANSITION_INTENT_BY_ID: Readonly<Record<string, TransitionIntentId>> = {
  AdvancedMosaic: 'shape',
  angular: 'wipe',
  BlockDissolve: 'dissolve',
  BookFlip: 'fold',
  Bounce: 'zoom',
  BowTieHorizontal: 'shape',
  BowTieVertical: 'shape',
  BowTieWithParameter: 'shape',
  Box: 'shape',
  burn0: 'light',
  ButterflyWaveScrawler: 'organic',
  cannabisleaf: 'organic',
  chessboard: 'shape',
  circle: 'shape',
  CircleCrop: 'shape',
  circleopen: 'shape',
  colorphase: 'light',
  ColourDistance: 'dissolve',
  'coord-from-in': 'organic',
  CrazyParametricFun: 'organic',
  crosshatch: 'shape',
  crosswarp: 'organic',
  CrossZoom: 'zoom',
  cube: 'fold',
  DefocusBlur: 'blur',
  'directional-easing': 'wipe',
  Directional: 'wipe',
  DirectionalScaled: 'wipe',
  directionalwarp: 'wipe',
  directionalwipe: 'wipe',
  dissolve: 'dissolve',
  DoomScreenTransition: 'glitch',
  doorway: 'fold',
  Dreamy: 'blur',
  DreamyZoom: 'zoom',
  Drop_Zone_Flicker: 'glitch',
  EdgeTransition: 'wipe',
  fade: 'dissolve',
  fadecolor: 'dissolve',
  fadegrayscale: 'dissolve',
  FilmBurn: 'light',
  flyeye: 'shape',
  Fold: 'fold',
  fragment: 'glitch',
  GlitchDisplace: 'glitch',
  GlitchMemories: 'glitch',
  GridFlip: 'fold',
  heart: 'shape',
  hexagonalize: 'shape',
  HorizontalClose: 'wipe',
  HorizontalOpen: 'wipe',
  HSVfade: 'dissolve',
  InvertedPageCurl: 'fold',
  kaleidoscope: 'organic',
  LeftRight: 'wipe',
  LinearBlur: 'blur',
  luminance_melt: 'light',
  morph: 'organic',
  mosaic_transition: 'shape',
  Mosaic: 'shape',
  multiply_blend: 'dissolve',
  old_tv_lost_signal: 'glitch',
  Overexposure: 'light',
  parametric_glitch: 'glitch',
  perlin: 'organic',
  pinwheel: 'organic',
  pixelize: 'shape',
  polar_function: 'organic',
  PolkaDotsCurtain: 'shape',
  powerKaleido: 'organic',
  PuzzleRight: 'shape',
  Radial: 'shape',
  randomNoisex: 'glitch',
  randomsquares: 'glitch',
  Rectangle: 'shape',
  RectangleCrop: 'shape',
  Revolve_Left: 'fold',
  ripple: 'organic',
  Rolls: 'fold',
  'rotate_scale_fade': 'zoom',
  RotateScaleVanish: 'zoom',
  rotateTransition: 'fold',
  'scale-in': 'zoom',
  SimpleFlip: 'fold',
  SimpleZoom: 'zoom',
  SimpleZoomOut: 'zoom',
  Slides: 'wipe',
  splitSlideInHorizontal: 'wipe',
  splitSlideInOutHorizontal: 'wipe',
  splitSlideInOutVertical: 'wipe',
  splitSlideInVertical: 'wipe',
  splitSlideOutHorizontal: 'wipe',
  splitSlideOutVertical: 'wipe',
  squareswire: 'shape',
  squeeze: 'wipe',
  StarWipe: 'shape',
  static_wipe: 'glitch',
  StaticFade: 'dissolve',
  StereoViewer: 'fold',
  StripDatamoshGlitch: 'glitch',
  swap: 'dissolve',
  Swirl: 'organic',
  tangentMotionBlur: 'blur',
  TilesWave: 'shape',
  TopBottom: 'wipe',
  TVStatic: 'glitch',
  undulatingBurnOut: 'light',
  VerticalClose: 'wipe',
  VerticalOpen: 'wipe',
  WaterDrop: 'organic',
  wind: 'organic',
  windowblinds: 'wipe',
  windowslice: 'wipe',
  wipeDown: 'wipe',
  wipeLeft: 'wipe',
  wipeRight: 'wipe',
  wipeUp: 'wipe',
  x_axis_translation: 'wipe',
  ZoomInCircles: 'zoom',
  zoomInOut: 'zoom',
  ZoomLeftWipe: 'zoom',
  ZoomRigthWipe: 'zoom',
};

export function transitionIntentOf(id: string): TransitionIntentId {
  return TRANSITION_INTENT_BY_ID[id] ?? 'other';
}
