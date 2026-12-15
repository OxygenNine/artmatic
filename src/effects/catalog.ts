/**
 * catalog.ts — 特效的**展示信息**目录：缩略图底图 + 一句话说明 + 分类 + 叠加标记。
 *
 * ## 为什么不放在各自的 `defs/<id>.ts` 里
 *
 * 两条理由：
 * 1. 七十多条说明要**成批读一遍**才能保证语气与长度一致（"把画面变成黑白色。"
 *    这种句式），散在七十多个文件里做不到这件事。
 * 2. 这些是**展示信息**，不是 shader 协议 —— `defs/` 讲的是这个特效的着色器要什么，
 *    这里讲的是怎么把它介绍给人看。两件事的读者不同。
 *
 * 代价是「新增一个特效 = 三个地方」（def + glsl + 这里）。摩擦用两条守卫变成
 * **明确报错**而不是默默漏掉：`effect-catalog.test.ts` 断言
 * 「每个注册的特效都有条目」+「每个条目都对应真实特效（没有孤儿）」。
 *
 * ## 分组不在这里
 *
 * 画面意图（扭曲 / 降质 / 撕裂 …）只记在 `taxonomy.ts` 一处 —— 选择器与 Agent
 * 共用同一份，新增特效漏登记会被覆盖率守卫抓住。这里只留缩略图底图、说明与
 * 归档标记，不再维护旧的分类 / 标签字段。
 */

import type { MessageKey } from '../i18n/locales';
import type { ThumbBaseId } from './thumbnails/bases';
import type { EffectIntentId } from './taxonomy';

/** 归档组。不是并列分类，而是「已归档」单独成组、默认折叠、永远排在最后。 */
export const ARCHIVE_EFFECT_GROUP = 'archive' as const;
export type EffectGroupId = EffectIntentId | typeof ARCHIVE_EFFECT_GROUP;

export interface EffectCatalogEntry {
  /**
   * 缩略图底图（见 `thumbnails/bases.ts` 的择图理由表）。
   *
   * ⚠️ 这是**批量导出的自动选择**，不等于仓库里那套图用的底图 ——
   * `src/assets/effect-thumbnails/` 里那套是**逐张手挑**过的（会连同参数一起
   * 调，比如 `bleach` 拉到完全去色才是它最好的示意）。
   * 所以「批量导出缩略图」会得到**另一套**，别当成重建同名的资源直接覆盖。
   */
  base: ThumbBaseId;
  /** 一句话说明。存**文案键**，理由同 `effects/types.ts` 的 `labelKey`。 */
  descKey: MessageKey;
  /**
   * 已归档：**不再维护，只为老工程保留**。与 `GeneratorDef.archived` 同义。
   *
   * 判据同样是「有没有被更好的实现替换」：`audio-bars` 被生成器「音频可视化」
   * 取代之后进归档 —— 老工程里那一层照常渲染，选择器里沉到最后那个默认折叠的
   * 归档组，Agent 能力清单里不列。
   */
  archived?: true;
  /**
   * 缩略图的参数覆盖（与该特效的默认值合并）。
   *
   * **「默认参数下这张定格画面看不出特效」的才要写。** 时域特效是典型：`stutter`
   * 在 12fps 下窗口只有两三帧，缩略图与原始画面几乎逐像素相同 —— 卡片等于没有图。
   * 与 `algos/catalog.ts` 的同名字段一个用途（那边的理由是「第 0 秒是空屏」）。
   *
   * 键必须是该特效真的有的参数：写错的键会被 `?? defaultValue` 静默忽略，
   * 于是又回到「卡片是空的」而没人报错（`effect-catalog.test.ts` 守这一条）。
   */
  previewParams?: Record<string, number | string>;
}

/**
 * 目录表。**结构标签不在这里**（自动推导），这里只写人才能判断的三项。
 *
 * 新增特效时照着最后一行补一条 —— `base` 的选择看
 * `thumbnails/bases.ts` 顶部那张表：**先问这个特效改的是颜色、阶调、形状、
 * 细节、径向还是运动**，再选底图。选错的表现是缩略图看不出变化。
 */
export const EFFECT_CATALOG: Record<string, EffectCatalogEntry> = {
  ascii: { base: 'ramp', descKey: 'fx.desc.ascii' },
  'audio-bars': {
    base: 'grid',
    descKey: 'fx.desc.audioBars',
    // 被生成器「音频可视化」取代（那是一个画面来源，不需要底轨）。老工程照常渲染。
    archived: true,
  },
  'beat-pulse': {
    base: 'mandel',
    descKey: 'fx.desc.beatPulse',
    // 单帧定格时 t=0 正好是脉冲峰值（全白 + 最大位移），看不出「抖」。
    // 把相位挪到衰减中段，卡片上才是「被拍了一下」的样子。
    previewParams: { offset: 0.1 },
  },
  bleach: { base: 'bars', descKey: 'fx.desc.bleach' },
  blur: { base: 'photo', descKey: 'fx.desc.blur' },
  // 散景只在**稀疏点光源**上读得出来：规整图案上每个亮像素都成了光源，圆盘互相盖满。
  'bokeh-defocus': { base: 'lights', descKey: 'fx.desc.bokehDefocus' },
  'box-tracker': { base: 'photo', descKey: 'fx.desc.boxTracker' },
  bulge: { base: 'grid', descKey: 'fx.desc.bulge' },
  /*
   * 镜头摇晃：定格的一帧只能看到「画面被挪了一下、转了一点」，默认的 0.6% / 0.5°
   * 在 640×360 的卡片上约等于没有。所以缩略图把幅度推大 —— 网格底图上那几度的
   * 倾斜与位移读得出来，正好也是这个特效在做的事。
   */
  'camera-shake': {
    base: 'grid',
    descKey: 'fx.desc.cameraShake',
    previewParams: { panX: 3, panY: 2, rot: 4 },
  },
  'channel-split': { base: 'mandel', descKey: 'fx.desc.channelSplit' },
  'channel-split-prism': { base: 'mandel', descKey: 'fx.desc.channelSplitPrism' },
  'circle-warp': { base: 'grid', descKey: 'fx.desc.circleWarp' },
  'color-correction': { base: 'ramp', descKey: 'fx.desc.colorCorrection' },
  'color-halves': { base: 'bars', descKey: 'fx.desc.colorHalves' },
  composite: { base: 'mandel', descKey: 'fx.desc.composite' },
  'data-bend': { base: 'grid', descKey: 'fx.desc.dataBend' },
  duotone: { base: 'ramp', descKey: 'fx.desc.duotone' },
  echo: { base: 'mandel', descKey: 'fx.desc.echo' },
  edges: { base: 'photo', descKey: 'fx.desc.edges' },
  emboss: { base: 'photo', descKey: 'fx.desc.emboss' },
  'fast-mosh': { base: 'scroll', descKey: 'fx.desc.fastMosh' },
  feedback: { base: 'photo', descKey: 'fx.desc.feedback' },
  'fiber-displace': { base: 'photo', descKey: 'fx.desc.fiberDisplace' },
  'grade-basic': { base: 'ramp', descKey: 'fx.desc.gradeBasic' },
  'grade-curves': { base: 'bars', descKey: 'fx.desc.gradeCurves' },
  'grade-lut': { base: 'mandel', descKey: 'fx.desc.gradeLut' },
  'grade-qualifier': { base: 'ramp', descKey: 'fx.desc.gradeQualifier' },
  fisheye: { base: 'grid', descKey: 'fx.desc.fisheye' },
  flip: { base: 'grid', descKey: 'fx.desc.flip' },
  'flash-glitch': { base: 'mandel', descKey: 'fx.desc.flashGlitch' },
  'flow-contours': { base: 'photo', descKey: 'fx.desc.flowContours' },
  ghosting: { base: 'grid', descKey: 'fx.desc.ghosting' },
  glow: { base: 'rings', descKey: 'fx.desc.glow' },
  godray: { base: 'mandel', descKey: 'fx.desc.godray' },
  grain: { base: 'ramp', descKey: 'fx.desc.grain' },
  halftone: { base: 'ramp', descKey: 'fx.desc.halftone' },
  'hold-trail': {
    // 唯一的「会动的底图」：副本要靠内容自己移动才叠得出来，静止图上是原图。
    base: 'scroll',
    descKey: 'fx.desc.holdTrail',
    // 底图是不透明的（整帧叠印等于原图），缩略图用「亮部留尾」才看得见尾迹。
    previewParams: { hold: 2, mode: 'lighten' },
  },
  'hsv-swap': { base: 'bars', descKey: 'fx.desc.hsvSwap' },
  jitter: { base: 'mandel', descKey: 'fx.desc.jitter' },
  kaleido: { base: 'photo', descKey: 'fx.desc.kaleido' },
  'kino-datamosh': { base: 'scroll', descKey: 'fx.desc.kinoDatamosh' },
  'kino-feedback': { base: 'mandel', descKey: 'fx.desc.kinoFeedback' },
  lcd: { base: 'grid', descKey: 'fx.desc.lcd' },
  'lens-flare': { base: 'photo', descKey: 'fx.desc.lensFlare' },
  'liquid-light': { base: 'photo', descKey: 'fx.desc.liquidLight' },
  melt: { base: 'mandel', descKey: 'fx.desc.melt' },
  mirror: { base: 'photo', descKey: 'fx.desc.mirror' },
  'motion-blur': { base: 'scroll', descKey: 'fx.desc.motionBlur' },
  'motion-mask': { base: 'scroll', descKey: 'fx.desc.motionMask' },
  'neon-edges': { base: 'mandel', descKey: 'fx.desc.neonEdges' },
  'nested-shrink': {
    base: 'grid',
    descKey: 'fx.desc.nestedShrink',
    // 默认只叠一层，卡片上就是一个「画中画」；三层才读出「一层套一层」这件事。
    previewParams: { count: 3, scale: 0.72 },
  },
  'optical-flow': { base: 'scroll', descKey: 'fx.desc.opticalFlow' },
  petri: { base: 'photo', descKey: 'fx.desc.petri' },
  'pixel-shifter': { base: 'mandel', descKey: 'fx.desc.pixelShifter' },
  'pixel-sort': { base: 'photo', descKey: 'fx.desc.pixelSort' },
  pixelate: { base: 'ramp', descKey: 'fx.desc.pixelate' },
  polar: { base: 'grid', descKey: 'fx.desc.polar' },
  posterize: { base: 'ramp', descKey: 'fx.desc.posterize' },
  'radial-blur': { base: 'rings', descKey: 'fx.desc.radialBlur' },
  reflection: { base: 'photo', descKey: 'fx.desc.reflection' },
  relief: { base: 'photo', descKey: 'fx.desc.relief' },
  'resize-glitch': { base: 'mandel', descKey: 'fx.desc.resizeGlitch' },
  'rgb-burst': { base: 'mandel', descKey: 'fx.desc.rgbBurst' },
  'rgb-strobe': { base: 'bars', descKey: 'fx.desc.rgbStrobe' },
  'ring-warp': { base: 'grid', descKey: 'fx.desc.ringWarp' },
  ripple: { base: 'rings', descKey: 'fx.desc.ripple' },
  scanlines: { base: 'ramp', descKey: 'fx.desc.scanlines' },
  'screen-jump': { base: 'mandel', descKey: 'fx.desc.screenJump' },
  shake: { base: 'grid', descKey: 'fx.desc.shake' },
  sharpen: { base: 'photo', descKey: 'fx.desc.sharpen' },
  shockwave: { base: 'grid', descKey: 'fx.desc.shockwave' },
  slices: { base: 'mandel', descKey: 'fx.desc.slices' },
  smear: { base: 'photo', descKey: 'fx.desc.smear' },
  'sobel-neon': { base: 'mandel', descKey: 'fx.desc.sobelNeon' },
  'soft-glitch': { base: 'mandel', descKey: 'fx.desc.softGlitch' },
  solarize: { base: 'ramp', descKey: 'fx.desc.solarize' },
  // 1px 的细线在降采样 + 插值放大后被啃断、圆边被插成毛边 —— 「分辨率真的掉了」才一眼可见。
  // `photo`（低对比 fbm）压完只是一块糊，看不出发生了什么。
  'soviet-quality': {
    base: 'grid',
    descKey: 'fx.desc.sovietQuality',
    // 卡片只有 640×360，默认 120 行在这一档上只剩一层「轻微模糊」；压到 64 行才看得见
    // 那种一块块被插值拉大的结构 —— 与 `stutter` 同一条理由：定格图上要读得出特效。
    previewParams: { lines: 64 },
  },
  stereoscopic: { base: 'photo', descKey: 'fx.desc.stereoscopic' },
  strobe: { base: 'mandel', descKey: 'fx.desc.strobe' },
  stutter: {
    base: 'scroll',
    descKey: 'fx.desc.stutter',
    // 2fps + 全快门：定格画面的窗口跨 15 帧，拖影才在这一帧里读得出来。
    // 默认的 12fps 窗口只有 2.5 帧，缩略图与底图几乎一样。
    previewParams: { rate: 2, shutter: 1 },
  },
  'stylize-glitch': { base: 'mandel', descKey: 'fx.desc.stylizeGlitch' },
  swirl: { base: 'rings', descKey: 'fx.desc.swirl' },
  thermal: { base: 'ramp', descKey: 'fx.desc.thermal' },
  tile: { base: 'mandel', descKey: 'fx.desc.tile' },
  'tile-shuffle': { base: 'grid', descKey: 'fx.desc.tileShuffle' },
  'transform-3d': { base: 'grid', descKey: 'fx.desc.transform3d' },
  'trio-tone': { base: 'ramp', descKey: 'fx.desc.trioTone' },
  tunnel: { base: 'rings', descKey: 'fx.desc.tunnel' },
  vhs: { base: 'grid', descKey: 'fx.desc.vhs' },
  vignette: { base: 'photo', descKey: 'fx.desc.vignette' },
  wobble: { base: 'grid', descKey: 'fx.desc.wobble' },
  zoom: { base: 'grid', descKey: 'fx.desc.zoom' },
};

/** 目录里的归档标记。没条目的（插件）一律不算归档。 */
export function isEffectArchived(id: string): boolean {
  return EFFECT_CATALOG[id]?.archived === true;
}
