/**
 * image-geometry.ts — 图片元素的**裁剪 / 对齐画布 / 调整大小**（纯几何）。
 *
 * 与 `image-effects.ts` 一样是纯函数：界面（Ribbon 浮层）与 agent 写入共用
 * 同一份算式，所以「面板上裁成 16:9」与「模型写 crop」不可能给出两个结果。
 *
 * ## 两条必须记住的约定
 *
 * 1. **`ImageElement.crop` 是源图比例（0..1），不是像素**。裁剪窗要「看起来
 *    就是那个比例」，必须把源图的原始宽高比算进去 —— 直接按 `w/h` 取窗口的话，
 *    16:9 的图裁成 1:1 会变成一条竖条。
 * 2. **裁比例时顺带把 `fit` 设成 `cover`**。`contain` 下裁出来的窗口会留黑边，
 *    用户会觉得「裁剪没生效」；`cover` 下窗口正好铺满元素框（推导见
 *    `cropForAspect` 的注释）。
 */

import type { MessageKey } from '../i18n/locales';
import type { ImageElement, Size, TextureFrame } from './document';

export interface ImageCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CROP_ASPECTS: { id: string; labelKey: MessageKey; ratio: number | null }[] = [
  { id: 'original', labelKey: 'rib.cropOriginal', ratio: null },
  { id: '1-1', labelKey: 'rib.cropSquare', ratio: 1 },
  { id: '4-3', labelKey: 'rib.crop4x3', ratio: 4 / 3 },
  { id: '3-4', labelKey: 'rib.crop3x4', ratio: 3 / 4 },
  { id: '16-9', labelKey: 'rib.crop16x9', ratio: 16 / 9 },
  { id: '9-16', labelKey: 'rib.crop9x16', ratio: 9 / 16 },
  { id: '3-2', labelKey: 'rib.crop3x2', ratio: 3 / 2 },
  { id: '2-3', labelKey: 'rib.crop2x3', ratio: 2 / 3 },
];

/**
 * 目标宽高比（源像素口径）→ 居中的裁剪窗。
 *
 * 推导：元素框 W×H、裁剪窗 cw×ch 时，内层图片被放大到 `100/cw %` × `100/ch %`，
 * 于是内层盒的宽高比是 `(W·ch)/(H·cw)`；源窗口的宽高比是 `(cw·nw)/(ch·nh)`。
 * 两者相等时 `cover` 恰好不裁也不留边 —— 解出 `cw/ch = r·nh/nw`。
 *
 * `ratio = null`（原始比例）返回 null：调用方据此**删掉 crop 字段**。
 */
export function cropForAspect(natural: Size, ratio: number | null): ImageCropRect | null {
  if (ratio === null) return null;
  const nw = natural?.w ?? 0;
  const nh = natural?.h ?? 0;
  if (!(nw > 0) || !(nh > 0) || !(ratio > 0)) return null;
  const k = (ratio * nh) / nw;
  let cw: number;
  let ch: number;
  if (k >= 1) {
    cw = 1;
    ch = 1 / k;
  } else {
    ch = 1;
    cw = k;
  }
  cw = Math.min(1, Math.max(0.02, cw));
  ch = Math.min(1, Math.max(0.02, ch));
  return { x: (1 - cw) / 2, y: (1 - ch) / 2, w: cw, h: ch };
}

/** 对齐画布的六种方式。 */
export type ImageAlignMode = 'center' | 'center-h' | 'center-v' | 'fit' | 'fill' | 'stretch';

/**
 * 按对齐方式算新的 frame（只给需要改的键）。
 *
 * `fit` / `fill` 保持元素自身的宽高比缩放（contain / cover 的手工版），
 * `stretch` 直接铺满（配合 `fit: 'fill'` 才是「拉伸」，所以调用方要一起写）。
 */
export function frameForAlign(
  frame: TextureFrame,
  canvas: Size,
  mode: ImageAlignMode,
): Partial<TextureFrame> {
  const w = Math.max(1, frame.w);
  const h = Math.max(1, frame.h);
  const cw = Math.max(1, canvas.w);
  const ch = Math.max(1, canvas.h);
  switch (mode) {
    case 'center':
      return { x: (cw - w) / 2, y: (ch - h) / 2 };
    case 'center-h':
      return { x: (cw - w) / 2 };
    case 'center-v':
      return { y: (ch - h) / 2 };
    case 'fit': {
      const k = Math.min(cw / w, ch / h);
      const nw = w * k;
      const nh = h * k;
      return { x: (cw - nw) / 2, y: (ch - nh) / 2, w: nw, h: nh };
    }
    case 'fill': {
      const k = Math.max(cw / w, ch / h);
      const nw = w * k;
      const nh = h * k;
      return { x: (cw - nw) / 2, y: (ch - nh) / 2, w: nw, h: nh };
    }
    case 'stretch':
      return { x: 0, y: 0, w: cw, h: ch };
    default:
      return {};
  }
}

/**
 * 改元素宽高、**保持中心不动**。
 *
 * 锚在左上角的话，缩小时图会往左上「跑」（用户报过「调大小之后位置也变了」）。
 * `lockAspect` 时按当前宽高比推另一边。
 */
export function resizeFrameCentered(
  frame: TextureFrame,
  next: { w?: number; h?: number },
  lockAspect: boolean,
): Partial<TextureFrame> {
  const w0 = Math.max(1, frame.w);
  const h0 = Math.max(1, frame.h);
  let w = Math.max(1, next.w ?? w0);
  let h = Math.max(1, next.h ?? h0);
  if (lockAspect) {
    const k = w0 / h0;
    if (next.w !== undefined) h = Math.max(1, w / k);
    else w = Math.max(1, h * k);
  }
  return {
    x: frame.x + (w0 - w) / 2,
    y: frame.y + (h0 - h) / 2,
    w,
    h,
  };
}

/* ------------------------------------------------------------ 拖拽裁剪 */

/** 元素**局部坐标系**（未旋转、原点在 frame 左上角）里的裁剪框，单位 px。 */
export interface LocalCropBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CropBoxResult {
  /** 缩小到裁剪框后的新框（保持原旋转，中心落在裁剪框中心）。 */
  frame: TextureFrame;
  /** 新裁剪窗（源图 0..1）。 */
  crop: ImageCropRect;
  /** 确认后的 `fit`（`none` 无法铺满新框，提成 `cover`）。 */
  fit: 'fill' | 'contain' | 'cover';
}

/**
 * 画布上拖出的裁剪框 → 新 frame + 新 crop。
 *
 * 映射按**实际渲染几何**算（与 `css.ts::imageStyle` 的 crop + object-fit 一致）：
 *   - 外层裁窗 crop（缺省整图）把源图 0..1 映射到元素框；
 *   - `fill` 直接拉伸；`cover` / `contain` 按比例居中；`none` 按原始像素居中。
 * 拖出的框对应源图上的一块矩形，结果把元素框缩到那块区域、crop 设成那块源矩形：
 * 新框的宽高比 = 源矩形宽高比 ⇒ 内层 `<img>` 无论 cover / contain / fill 都
 * 恰好铺满，没有二次裁切，也不会留黑边。
 *
 * 框拖出图片外（contain 的留边）时自动夹到可见图像范围内，frame 跟着缩成夹取
 * 后的那块区域。太小（源图 < 1%）返回 null（调用方当作「取消」）。
 */
export function cropImageToBox(
  frame: TextureFrame,
  natural: Size,
  crop: ImageCropRect | null,
  fit: 'fill' | 'contain' | 'cover' | 'none',
  box: LocalCropBox,
): CropBoxResult | null {
  const nw = natural?.w ?? 0;
  const nh = natural?.h ?? 0;
  const W = Math.max(1e-6, frame.w);
  const H = Math.max(1e-6, frame.h);
  if (!(nw > 0) || !(nh > 0) || !(W > 0) || !(H > 0)) return null;

  const c =
    crop && crop.w > 0 && crop.h > 0
      ? crop
      : { x: 0, y: 0, w: 1, h: 1 };
  const Bw = W / c.w;
  const Bh = H / c.h;

  // object-fit 的缩放与居中偏移（与 CSS 同一套几何）。
  let sx: number;
  let sy: number;
  if (fit === 'fill') {
    sx = Bw / nw;
    sy = Bh / nh;
  } else if (fit === 'none') {
    sx = 1;
    sy = 1;
  } else if (fit === 'contain') {
    sx = sy = Math.min(Bw / nw, Bh / nh);
  } else {
    sx = sy = Math.max(Bw / nw, Bh / nh);
  }
  const ox = (Bw - nw * sx) / 2;
  const oy = (Bh - nh * sy) / 2;

  /** 元素局部 px → 源图 0..1。 */
  const toSource = (lx: number, ly: number): { u: number; v: number } => {
    const bpx = lx + c.x * Bw;
    const bpy = ly + c.y * Bh;
    return {
      u: (bpx - ox) / (sx * nw),
      v: (bpy - oy) / (sy * nh),
    };
  };
  /** 源图 0..1 → 元素局部 px（`toSource` 的逆）。 */
  const toLocal = (u: number, v: number): { x: number; y: number } => ({
    x: ox + u * nw * sx - c.x * Bw,
    y: oy + v * nh * sy - c.y * Bh,
  });

  const x0 = Math.min(box.x0, box.x1);
  const x1 = Math.max(box.x0, box.x1);
  const y0 = Math.min(box.y0, box.y1);
  const y1 = Math.max(box.y0, box.y1);
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;

  const a = toSource(x0, y0);
  const b = toSource(x1, y1);
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
  const u0 = clamp01(Math.min(a.u, b.u));
  const u1 = clamp01(Math.max(a.u, b.u));
  const v0 = clamp01(Math.min(a.v, b.v));
  const v1 = clamp01(Math.max(a.v, b.v));
  if (u1 - u0 < 0.01 || v1 - v0 < 0.01) return null;

  const tl = toLocal(u0, v0);
  const br = toLocal(u1, v1);
  const lw = Math.max(1, br.x - tl.x);
  const lh = Math.max(1, br.y - tl.y);
  const rot = frame.rot ?? 0;
  const cxL = (tl.x + br.x) / 2;
  const cyL = (tl.y + br.y) / 2;
  // 局部中心 → 文档坐标（与 `geometry.ts::localToDoc` 同一套绕中心旋转）。
  let cxW: number;
  let cyW: number;
  if (!rot) {
    cxW = frame.x + cxL;
    cyW = frame.y + cyL;
  } else {
    const dx = cxL - W / 2;
    const dy = cyL - H / 2;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    cxW = frame.x + W / 2 + dx * cos - dy * sin;
    cyW = frame.y + H / 2 + dx * sin + dy * cos;
  }
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const r5 = (v: number): number => Math.round(v * 100000) / 100000;
  return {
    frame: {
      x: r2(cxW - lw / 2),
      y: r2(cyW - lh / 2),
      w: Math.max(1, r2(lw)),
      h: Math.max(1, r2(lh)),
      rot,
    },
    crop: {
      x: r5(u0),
      y: r5(v0),
      w: r5(Math.max(0.01, u1 - u0)),
      h: r5(Math.max(0.01, v1 - v0)),
    },
    fit: fit === 'none' ? 'cover' : fit,
  };
}

/* ------------------------------------------------- 元素级操作（编辑器与 Agent 共用） */

/**
 * 把图片元素裁到某个**源图比例**（宽 / 高）。
 *
 * `ratio = null` = 恢复整图（删 `crop` 字段）。非 null 时必须有原始像素尺寸：
 * 拿不到就什么都不改（返回 false）—— 按框的比例硬算会把图裁错。
 * 与编辑器旧行为一致：裁比例后 `contain` / `none` 提成 `cover`（不然窗口留边）。
 */
export function setImageCropAspect(el: ImageElement, natural: Size | null, ratio: number | null): boolean {
  const before = JSON.stringify({ crop: el.crop, fit: el.fit });
  if (ratio === null) {
    delete el.crop;
  } else {
    const rect = cropForAspect(natural ?? { w: 0, h: 0 }, ratio);
    if (!rect) return false;
    el.crop = rect;
    if (el.fit === 'contain' || el.fit === 'none') el.fit = 'cover';
  }
  return JSON.stringify({ crop: el.crop, fit: el.fit }) !== before;
}

/**
 * 把图片元素框缩到局部 px 裁剪框代表的区域（画布上拖出裁剪框的同一套语义）。
 * 返回是否真的改了；退化裁剪框 / 缺原图尺寸 = false（调用方当作取消）。
 */
export function cropImageElementToBox(el: ImageElement, natural: Size | null, box: LocalCropBox): boolean {
  const before = JSON.stringify({ frame: el.frame, crop: el.crop, fit: el.fit });
  const res = cropImageToBox(el.frame, natural ?? { w: 0, h: 0 }, el.crop ?? null, el.fit, box);
  if (!res) return false;
  el.frame = res.frame;
  el.crop = res.crop;
  el.fit = res.fit;
  return JSON.stringify({ frame: el.frame, crop: el.crop, fit: el.fit }) !== before;
}

/**
 * 对齐画布：`center` / `center-h` / `center-v` 只移动框，`fit` / `fill` / `stretch`
 * 改框并顺带把 `fit` 设成对应模式（`cover` / `fill`）。`rot` 保持不动。
 */
export function alignImageToCanvas(el: ImageElement, canvas: Size, mode: ImageAlignMode): boolean {
  const before = JSON.stringify({ frame: el.frame, fit: el.fit });
  const next = frameForAlign(el.frame, canvas, mode);
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  el.frame = {
    x: r2(next.x ?? el.frame.x),
    y: r2(next.y ?? el.frame.y),
    w: Math.max(1, r2(next.w ?? el.frame.w)),
    h: Math.max(1, r2(next.h ?? el.frame.h)),
    rot: el.frame.rot,
  };
  if (mode === 'stretch') el.fit = 'fill';
  else if (mode === 'fit' && el.fit === 'fill') el.fit = 'contain';
  else if (mode === 'fill' && el.fit !== 'cover') el.fit = 'cover';
  return JSON.stringify({ frame: el.frame, fit: el.fit }) !== before;
}
