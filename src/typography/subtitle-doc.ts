/**
 * subtitle-doc.ts — 字幕源 → 单元素排版文档（渲染前的最后一步）。
 *
 * 字幕的数据模型住在 `core/subtitle.ts`（一行文字 + 一套字符样式），而画面
 * 仍然走排版那条光栅化管线（字体就绪 / 超采样 / LRU 缓存 / 导出预热全在
 * `typography/runtime.ts`）。这个文件是两者之间**唯一**的转换点。
 *
 * 坐标系取「实际渲染尺寸」而不是工程分辨率：样式里的 px 以
 * `SUBTITLE_REF_HEIGHT`（1080）为基准，按高度等比缩放，所以同一份字幕在
 * 960×540 的预览与 1920×1080 的导出里占的画面比例完全一致，字体也各自清晰。
 */

import { SUBTITLE_REF_HEIGHT } from '../core/subtitle';
import type { SubtitleSource } from '../core/schema';
import {
  createTextElement,
  createTypographyDocument,
  defaultTextStyle,
  type Size,
  type TypographyDocument,
} from './document';

/** 文本框左右留白（画布宽度的比例）。字幕贴边会读得很累。 */
const MARGIN_X = 0.06;
/** 文本框高度（画布高度的比例）。 */
const BOX_H = 0.4;
/**
 * 三档纵向位置的顶边。底档仍是 0.52（历史值，老工程逐像素不变）；
 * 顶档留一点边距，否则再配合描边会贴到画布外。
 */
const BOX_TOP: Record<'top' | 'middle' | 'bottom', number> = {
  top: 0.06,
  middle: 0.3,
  bottom: 0.52,
};

/**
 * 合成结果缓存。
 *
 * 必须缓存：`createTextElement` 每次调用都会生成一个新 id，而 `docHash`
 * 把 id 算进哈希 —— 每帧新建一份文档 = 每帧一个新缓存键 = **每帧重新光栅化**，
 * 画面会一直闪，CPU 也一直被吃满。缓存键是「源对象 + 内容签名 + 渲染尺寸」，
 * 三者任一变化才重建（尺寸最多留三档，窗口缩放不会把它撑成字典）。
 */
const CACHE = new WeakMap<object, { sig: string; docs: Map<string, TypographyDocument> }>();
const MAX_SIZE_VARIANTS = 3;

function signature(src: SubtitleSource): string {
  const s = src.style;
  return [
    src.text,
    s.fontFamily,
    s.size,
    s.weight,
    s.color,
    s.align,
    s.vertical,
    s.writingMode,
    s.lineHeight,
    s.tracking,
    s.strokeWidth,
    s.strokeColor,
    s.shadow ? 1 : 0,
    s.shadowColor,
    s.shadowOffsetX,
    s.shadowOffsetY,
    s.shadowBlur,
    s.background ? 1 : 0,
    s.backgroundColor,
    s.backgroundRadius,
    s.backgroundPadding,
    s.backgroundOpacity,
  ].join('\u0000');
}

export function subtitleDocument(src: SubtitleSource, size: Size): TypographyDocument {
  const sig = signature(src);
  const sizeKey = `${size.w}x${size.h}`;
  let entry = CACHE.get(src);
  if (!entry || entry.sig !== sig) {
    entry = { sig, docs: new Map() };
    CACHE.set(src, entry);
  }
  const hit = entry.docs.get(sizeKey);
  if (hit) return hit;

  const doc = createTypographyDocument(size);
  const k = Math.max(0.0001, size.h / SUBTITLE_REF_HEIGHT);
  const style = src.style;
  const marginX = Math.round(size.w * MARGIN_X);
  const vertical = style.vertical ?? 'bottom';
  /*
   * 框内对齐跟着位置走：底档仍是「底对齐、长句向上长」；顶档反过来
   * （顶对齐、长句向下长），否则贴顶时多行字幕会从框底往上堆。
   */
  const vAlign = vertical === 'top' ? 'top' : vertical === 'middle' ? 'middle' : 'bottom';
  const fontSize = Math.max(1, style.size * k);
  const el = createTextElement(size, {
    frame: {
      x: marginX,
      y: Math.round(size.h * BOX_TOP[vertical]),
      w: Math.max(2, size.w - marginX * 2),
      h: Math.max(2, Math.round(size.h * BOX_H)),
      rot: 0,
    },
    text: src.text,
    autoHeight: false,
    style: {
      ...defaultTextStyle(size),
      fontFamily: style.fontFamily,
      fontSize,
      fontWeight: style.weight,
      letterSpacing: style.tracking * k,
      lineHeight: style.lineHeight,
      align: style.align,
      vAlign,
      color: style.color,
      writingMode: style.writingMode,
      /*
       * 阴影尺寸在 TextStyleShadow 里是**字号倍数**；字幕的阴影参数是参考
       * 画布 px，这里统一按 k 缩放后再除以实际字号折回倍数。
       */
      shadow: style.shadow
        ? [
            {
              color: style.shadowColor,
              dx: (style.shadowOffsetX * k) / fontSize,
              dy: (style.shadowOffsetY * k) / fontSize,
              blur: Math.max(0, style.shadowBlur * k) / fontSize,
            },
          ]
        : undefined,
    },
  });
  if (style.strokeWidth > 0) {
    // 描边是**居中**的（-webkit-text-stroke），会吃掉字形一半宽度；
    // 这里按「向外扩」的一半取值，观感与用户填的数字接近。
    el.glyphStroke = { color: style.strokeColor, width: style.strokeWidth * k };
  }
  if (style.background) {
    // 贴合文字的圆角底板：走内层盒（textBackdrop），不是外壳整框的 boxFill。
    el.textBackdrop = {
      fill: { kind: 'solid', color: style.backgroundColor, opacity: style.backgroundOpacity },
      radius: Math.max(0, style.backgroundRadius * k),
      padding: Math.max(0, style.backgroundPadding * k),
    };
  }
  doc.elements = [el];
  entry.docs.set(sizeKey, doc);
  // 只留最近几档尺寸：窗口缩放每跨一档都会产生一个新键。
  while (entry.docs.size > MAX_SIZE_VARIANTS) {
    const oldest = entry.docs.keys().next().value;
    if (oldest === undefined) break;
    entry.docs.delete(oldest);
  }
  return doc;
}
