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
  /** 一句话说明（界面短 gloss）。存**文案键**，理由同 `effects/types.ts` 的 `labelKey`。 */
  descKey: MessageKey;
  /**
   * Agent 专用的详细说明（能力清单 / 拼图候选），与界面短 gloss 是两套。
   *
   * 必须写清两件短 gloss 放不下的事：**输入条件**（什么素材上无效或被裁掉、
   * 需要运动 / 暗底 / 亮度边缘 / 不透明等）与**参数离开默认值后的质变**
   * （反向、模式切换、颜色可任意、归零是否恒等、跨模式被忽略的键）。
   * Agent 手里只有默认参数下的缩略图，缺了这一段就会把默认观感当成特效的全部。
   */
  agentDescKey: MessageKey;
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
  ascii: { base: 'ramp', descKey: 'fx.desc.ascii', agentDescKey: 'fx.agentDesc.ascii' },
  'audio-bars': {
    base: 'grid',
    descKey: 'fx.desc.audioBars',
    agentDescKey: 'fx.agentDesc.audioBars',
    // 被生成器「音频可视化」取代（那是一个画面来源，不需要底轨）。老工程照常渲染。
    archived: true,
  },
  'beat-pulse': {
    base: 'mandel',
    descKey: 'fx.desc.beatPulse',
    agentDescKey: 'fx.agentDesc.beatPulse',
    // 单帧定格时 t=0 正好是脉冲峰值（全白 + 最大位移），看不出「抖」。
    // 把相位挪到衰减中段，卡片上才是「被拍了一下」的样子。
    previewParams: { offset: 0.1 },
  },
  bleach: { base: 'bars', descKey: 'fx.desc.bleach', agentDescKey: 'fx.agentDesc.bleach' },
  blur: { base: 'photo', descKey: 'fx.desc.blur', agentDescKey: 'fx.agentDesc.blur' },
  // 散景只在**稀疏点光源**上读得出来：规整图案上每个亮像素都成了光源，圆盘互相盖满。
  'bokeh-defocus': { base: 'lights', descKey: 'fx.desc.bokehDefocus', agentDescKey: 'fx.agentDesc.bokehDefocus' },
  'box-tracker': { base: 'photo', descKey: 'fx.desc.boxTracker', agentDescKey: 'fx.agentDesc.boxTracker' },
  bulge: { base: 'grid', descKey: 'fx.desc.bulge', agentDescKey: 'fx.agentDesc.bulge' },
  /*
   * 镜头摇晃：定格的一帧只能看到「画面被挪了一下、转了一点」，默认的 0.6% / 0.5°
   * 在 640×360 的卡片上约等于没有。所以缩略图把幅度推大 —— 网格底图上那几度的
   * 倾斜与位移读得出来，正好也是这个特效在做的事。
   */
  'camera-shake': {
    base: 'grid',
    descKey: 'fx.desc.cameraShake',
    agentDescKey: 'fx.agentDesc.cameraShake',
    previewParams: { panX: 3, panY: 2, rot: 4 },
  },
  'channel-split': { base: 'mandel', descKey: 'fx.desc.channelSplit', agentDescKey: 'fx.agentDesc.channelSplit' },
  'channel-split-prism': { base: 'mandel', descKey: 'fx.desc.channelSplitPrism', agentDescKey: 'fx.agentDesc.channelSplitPrism' },
  'circle-warp': { base: 'grid', descKey: 'fx.desc.circleWarp', agentDescKey: 'fx.agentDesc.circleWarp' },
  'color-correction': { base: 'ramp', descKey: 'fx.desc.colorCorrection', agentDescKey: 'fx.agentDesc.colorCorrection' },
  'color-halves': { base: 'bars', descKey: 'fx.desc.colorHalves', agentDescKey: 'fx.agentDesc.colorHalves' },
  composite: { base: 'mandel', descKey: 'fx.desc.composite', agentDescKey: 'fx.agentDesc.composite' },
  'data-bend': { base: 'grid', descKey: 'fx.desc.dataBend', agentDescKey: 'fx.agentDesc.dataBend' },
  duotone: { base: 'ramp', descKey: 'fx.desc.duotone', agentDescKey: 'fx.agentDesc.duotone' },
  echo: { base: 'mandel', descKey: 'fx.desc.echo', agentDescKey: 'fx.agentDesc.echo' },
  edges: { base: 'photo', descKey: 'fx.desc.edges', agentDescKey: 'fx.agentDesc.edges' },
  emboss: { base: 'photo', descKey: 'fx.desc.emboss', agentDescKey: 'fx.agentDesc.emboss' },
  'fast-mosh': { base: 'scroll', descKey: 'fx.desc.fastMosh', agentDescKey: 'fx.agentDesc.fastMosh' },
  feedback: { base: 'photo', descKey: 'fx.desc.feedback', agentDescKey: 'fx.agentDesc.feedback' },
  'fiber-displace': { base: 'photo', descKey: 'fx.desc.fiberDisplace', agentDescKey: 'fx.agentDesc.fiberDisplace' },
  'grade-basic': { base: 'ramp', descKey: 'fx.desc.gradeBasic', agentDescKey: 'fx.agentDesc.gradeBasic' },
  'grade-curves': { base: 'bars', descKey: 'fx.desc.gradeCurves', agentDescKey: 'fx.agentDesc.gradeCurves' },
  'grade-lut': { base: 'mandel', descKey: 'fx.desc.gradeLut', agentDescKey: 'fx.agentDesc.gradeLut' },
  'grade-qualifier': { base: 'ramp', descKey: 'fx.desc.gradeQualifier', agentDescKey: 'fx.agentDesc.gradeQualifier' },
  fisheye: { base: 'grid', descKey: 'fx.desc.fisheye', agentDescKey: 'fx.agentDesc.fisheye' },
  flip: { base: 'grid', descKey: 'fx.desc.flip', agentDescKey: 'fx.agentDesc.flip' },
  'flash-glitch': { base: 'mandel', descKey: 'fx.desc.flashGlitch', agentDescKey: 'fx.agentDesc.flashGlitch' },
  'flow-contours': { base: 'photo', descKey: 'fx.desc.flowContours', agentDescKey: 'fx.agentDesc.flowContours' },
  ghosting: { base: 'grid', descKey: 'fx.desc.ghosting', agentDescKey: 'fx.agentDesc.ghosting' },
  glow: { base: 'rings', descKey: 'fx.desc.glow', agentDescKey: 'fx.agentDesc.glow' },
  godray: { base: 'mandel', descKey: 'fx.desc.godray', agentDescKey: 'fx.agentDesc.godray' },
  grain: { base: 'ramp', descKey: 'fx.desc.grain', agentDescKey: 'fx.agentDesc.grain' },
  halftone: { base: 'ramp', descKey: 'fx.desc.halftone', agentDescKey: 'fx.agentDesc.halftone' },
  'hold-trail': {
    // 唯一的「会动的底图」：副本要靠内容自己移动才叠得出来，静止图上是原图。
    base: 'scroll',
    descKey: 'fx.desc.holdTrail',
    agentDescKey: 'fx.agentDesc.holdTrail',
    // 底图是不透明的（整帧叠印等于原图），缩略图用「亮部留尾」才看得见尾迹。
    previewParams: { hold: 2, mode: 'lighten' },
  },
  'hsv-swap': { base: 'bars', descKey: 'fx.desc.hsvSwap', agentDescKey: 'fx.agentDesc.hsvSwap' },
  jitter: { base: 'mandel', descKey: 'fx.desc.jitter', agentDescKey: 'fx.agentDesc.jitter' },
  kaleido: { base: 'photo', descKey: 'fx.desc.kaleido', agentDescKey: 'fx.agentDesc.kaleido' },
  'kino-datamosh': { base: 'scroll', descKey: 'fx.desc.kinoDatamosh', agentDescKey: 'fx.agentDesc.kinoDatamosh' },
  'kino-feedback': { base: 'mandel', descKey: 'fx.desc.kinoFeedback', agentDescKey: 'fx.agentDesc.kinoFeedback' },
  lcd: { base: 'grid', descKey: 'fx.desc.lcd', agentDescKey: 'fx.agentDesc.lcd' },
  'lens-flare': { base: 'photo', descKey: 'fx.desc.lensFlare', agentDescKey: 'fx.agentDesc.lensFlare' },
  'liquid-light': { base: 'photo', descKey: 'fx.desc.liquidLight', agentDescKey: 'fx.agentDesc.liquidLight' },
  melt: { base: 'mandel', descKey: 'fx.desc.melt', agentDescKey: 'fx.agentDesc.melt' },
  mirror: { base: 'photo', descKey: 'fx.desc.mirror', agentDescKey: 'fx.agentDesc.mirror' },
  'motion-blur': { base: 'scroll', descKey: 'fx.desc.motionBlur', agentDescKey: 'fx.agentDesc.motionBlur' },
  'motion-mask': { base: 'scroll', descKey: 'fx.desc.motionMask', agentDescKey: 'fx.agentDesc.motionMask' },
  'neon-edges': { base: 'mandel', descKey: 'fx.desc.neonEdges', agentDescKey: 'fx.agentDesc.neonEdges' },
  'nested-shrink': {
    base: 'grid',
    descKey: 'fx.desc.nestedShrink',
    agentDescKey: 'fx.agentDesc.nestedShrink',
    // 默认只叠一层，卡片上就是一个「画中画」；三层才读出「一层套一层」这件事。
    previewParams: { count: 3, scale: 0.72 },
  },
  'optical-flow': { base: 'scroll', descKey: 'fx.desc.opticalFlow', agentDescKey: 'fx.agentDesc.opticalFlow' },
  petri: { base: 'photo', descKey: 'fx.desc.petri', agentDescKey: 'fx.agentDesc.petri' },
  'pixel-shifter': { base: 'mandel', descKey: 'fx.desc.pixelShifter', agentDescKey: 'fx.agentDesc.pixelShifter' },
  'pixel-sort': { base: 'photo', descKey: 'fx.desc.pixelSort', agentDescKey: 'fx.agentDesc.pixelSort' },
  pixelate: { base: 'ramp', descKey: 'fx.desc.pixelate', agentDescKey: 'fx.agentDesc.pixelate' },
  polar: { base: 'grid', descKey: 'fx.desc.polar', agentDescKey: 'fx.agentDesc.polar' },
  posterize: { base: 'ramp', descKey: 'fx.desc.posterize', agentDescKey: 'fx.agentDesc.posterize' },
  'radial-blur': { base: 'rings', descKey: 'fx.desc.radialBlur', agentDescKey: 'fx.agentDesc.radialBlur' },
  reflection: { base: 'photo', descKey: 'fx.desc.reflection', agentDescKey: 'fx.agentDesc.reflection' },
  relief: { base: 'photo', descKey: 'fx.desc.relief', agentDescKey: 'fx.agentDesc.relief' },
  'resize-glitch': { base: 'mandel', descKey: 'fx.desc.resizeGlitch', agentDescKey: 'fx.agentDesc.resizeGlitch' },
  'rgb-burst': { base: 'mandel', descKey: 'fx.desc.rgbBurst', agentDescKey: 'fx.agentDesc.rgbBurst' },
  'rgb-strobe': { base: 'bars', descKey: 'fx.desc.rgbStrobe', agentDescKey: 'fx.agentDesc.rgbStrobe' },
  'ring-warp': { base: 'grid', descKey: 'fx.desc.ringWarp', agentDescKey: 'fx.agentDesc.ringWarp' },
  ripple: { base: 'rings', descKey: 'fx.desc.ripple', agentDescKey: 'fx.agentDesc.ripple' },
  scanlines: { base: 'ramp', descKey: 'fx.desc.scanlines', agentDescKey: 'fx.agentDesc.scanlines' },
  'screen-jump': { base: 'mandel', descKey: 'fx.desc.screenJump', agentDescKey: 'fx.agentDesc.screenJump' },
  shake: { base: 'grid', descKey: 'fx.desc.shake', agentDescKey: 'fx.agentDesc.shake' },
  sharpen: { base: 'photo', descKey: 'fx.desc.sharpen', agentDescKey: 'fx.agentDesc.sharpen' },
  shockwave: { base: 'grid', descKey: 'fx.desc.shockwave', agentDescKey: 'fx.agentDesc.shockwave' },
  slices: { base: 'mandel', descKey: 'fx.desc.slices', agentDescKey: 'fx.agentDesc.slices' },
  smear: { base: 'photo', descKey: 'fx.desc.smear', agentDescKey: 'fx.agentDesc.smear' },
  'sobel-neon': { base: 'mandel', descKey: 'fx.desc.sobelNeon', agentDescKey: 'fx.agentDesc.sobelNeon' },
  'soft-glitch': { base: 'mandel', descKey: 'fx.desc.softGlitch', agentDescKey: 'fx.agentDesc.softGlitch' },
  solarize: { base: 'ramp', descKey: 'fx.desc.solarize', agentDescKey: 'fx.agentDesc.solarize' },
  // 1px 的细线在降采样 + 插值放大后被啃断、圆边被插成毛边 —— 「分辨率真的掉了」才一眼可见。
  // `photo`（低对比 fbm）压完只是一块糊，看不出发生了什么。
  'soviet-quality': {
    base: 'grid',
    descKey: 'fx.desc.sovietQuality',
    agentDescKey: 'fx.agentDesc.sovietQuality',
    // 卡片只有 640×360，默认 120 行在这一档上只剩一层「轻微模糊」；压到 64 行才看得见
    // 那种一块块被插值拉大的结构 —— 与 `stutter` 同一条理由：定格图上要读得出特效。
    previewParams: { lines: 64 },
  },
  stereoscopic: { base: 'photo', descKey: 'fx.desc.stereoscopic', agentDescKey: 'fx.agentDesc.stereoscopic' },
  strobe: { base: 'mandel', descKey: 'fx.desc.strobe', agentDescKey: 'fx.agentDesc.strobe' },
  stutter: {
    base: 'scroll',
    descKey: 'fx.desc.stutter',
    agentDescKey: 'fx.agentDesc.stutter',
    // 2fps + 全快门：定格画面的窗口跨 15 帧，拖影才在这一帧里读得出来。
    // 默认的 12fps 窗口只有 2.5 帧，缩略图与底图几乎一样。
    previewParams: { rate: 2, shutter: 1 },
  },
  'stylize-glitch': { base: 'mandel', descKey: 'fx.desc.stylizeGlitch', agentDescKey: 'fx.agentDesc.stylizeGlitch' },
  swirl: { base: 'rings', descKey: 'fx.desc.swirl', agentDescKey: 'fx.agentDesc.swirl' },
  thermal: { base: 'ramp', descKey: 'fx.desc.thermal', agentDescKey: 'fx.agentDesc.thermal' },
  tile: { base: 'mandel', descKey: 'fx.desc.tile', agentDescKey: 'fx.agentDesc.tile' },
  'tile-shuffle': { base: 'grid', descKey: 'fx.desc.tileShuffle', agentDescKey: 'fx.agentDesc.tileShuffle' },
  'transform-3d': { base: 'grid', descKey: 'fx.desc.transform3d', agentDescKey: 'fx.agentDesc.transform3d' },
  'trio-tone': { base: 'ramp', descKey: 'fx.desc.trioTone', agentDescKey: 'fx.agentDesc.trioTone' },
  tunnel: { base: 'rings', descKey: 'fx.desc.tunnel', agentDescKey: 'fx.agentDesc.tunnel' },
  vhs: { base: 'grid', descKey: 'fx.desc.vhs', agentDescKey: 'fx.agentDesc.vhs' },
  vignette: { base: 'photo', descKey: 'fx.desc.vignette', agentDescKey: 'fx.agentDesc.vignette' },
  wobble: { base: 'grid', descKey: 'fx.desc.wobble', agentDescKey: 'fx.agentDesc.wobble' },
  zoom: { base: 'grid', descKey: 'fx.desc.zoom', agentDescKey: 'fx.agentDesc.zoom' },
};

/** 目录里的归档标记。没条目的（插件）一律不算归档。 */
export function isEffectArchived(id: string): boolean {
  return EFFECT_CATALOG[id]?.archived === true;
}
