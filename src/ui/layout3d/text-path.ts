/**
 * text-path.ts — 文本 → SVG 轮廓路径（3D 文本那一支）。
 *
 * ## 为什么在**编辑时**就把字转成路径
 *
 * 片段渲染走的是主线程同步路径，而字体是异步的（HarfBuzz wasm + 字体字节）。
 * 让渲染侧去转字等于把「这一帧有没有字」变成竞态。所以文本节点存的是**轮廓**
 * （`node.path`），渲染侧只做挤出 —— 与 SVG 挤出完全同一条路。
 *
 * 代价是改字要回编辑器重转（这就是它的行为：改完点确定，路径重算）。这也让
 * 3D 文本在别的机器上打开时不依赖本机字体。
 *
 * ## 布局
 *
 * 自己走一遍前进宽度（`advanceOf`），不做整形（kerning / 连字）。理由与
 * `typography/text-outline.ts` 一致：草图的 3D 文本是**造型**而不是排版，
 * 差一两个单位的字距看不出来，而引入整形要把 cluster 与浏览器位置对齐一遍。
 */

import { appState } from '../app-state.svelte';
import { glyphFaceFor, type GlyphFace } from '../../typography/font/outline-hb';

/** 文字的默认字族：优先工程里的第一个内置字体，没有就用系统无衬线。 */
export function defaultTextFamily(): string {
  const families = appState.fonts.families();
  return families[0] ?? 'sans-serif';
}

/** 一段路径的坐标变换：平移到笔位、翻 y、按 upem 归一。 */
function transformPath(d: string, dx: number, scale: number): string {
  const out: string[] = [];
  const tokens = d.match(/[MLQCZmlqcz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  let cmd = '';
  let i = 0;
  const num = (): number => {
    const v = Number(tokens[i++]);
    return Number.isFinite(v) ? v : 0;
  };
  const point = (): string => {
    const x = (num() + dx) * scale;
    /*
     * **不翻 y**：HarfBuzz 的轮廓是 y 向上（基线为 0、字形在上方为正），而
     * three 的世界也是 y 向上。SVG 那套「y 向下」只对能渲染 SVG 的引擎成立，
     * 我们只是借 `SVGLoader` 把 `d` 拆成子路径 —— 翻一次反而把字上下颠倒，
     * 还顺手把外轮廓的绕向反过来（`toShapes` 于是把字腔当成实心）。
     */
    const y = num() * scale;
    return `${x.toFixed(3)} ${y.toFixed(3)}`;
  };
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (/^[MLQCZmlqcz]$/.test(t)) {
      cmd = t.toUpperCase();
      i++;
      if (cmd === 'Z') {
        out.push('Z');
        continue;
      }
      // 相对命令（小写）在 HarfBuzz 的输出里不会出现，出现也按绝对处理：
      // 这是造型用的路径，差一个偏移立刻看得出来，不会静默错。
      if (cmd === 'M' || cmd === 'L') out.push(`${cmd} ${point()}`);
      else if (cmd === 'Q') out.push(`Q ${point()} ${point()}`);
      else if (cmd === 'C') out.push(`C ${point()} ${point()} ${point()}`);
      continue;
    }
    i++;
  }
  return out.join(' ');
}

export interface TextPathResult {
  ok: boolean;
  path: string;
  error?: string;
}

/**
 * @param family 字族名（必须已在 `FontRegistry` 里）
 * @param text 支持 `\n` 换行；空格只推进笔位
 */
export async function textToPath(family: string, text: string): Promise<TextPathResult> {
  const pick = appState.fonts.pickFace(family, 400, 'normal');
  if (!pick) return { ok: false, path: '', error: `font "${family}" is not registered` };
  const bytes = await appState.fonts.sfntBytes(pick.face);
  if (!bytes) return { ok: false, path: '', error: `no sfnt bytes for "${family}"` };
  let face: GlyphFace;
  try {
    face = await glyphFaceFor(bytes);
  } catch (err) {
    return { ok: false, path: '', error: err instanceof Error ? err.message : String(err) };
  }

  const scale = 100 / face.upem;
  const lineHeight = (face.ascent - face.descent) * 1.15;
  const parts: string[] = [];
  let penX = 0;
  let penY = 0;

  for (const ch of text) {
    if (ch === '\n') {
      penX = 0;
      penY += lineHeight;
      continue;
    }
    const cp = ch.codePointAt(0) ?? 32;
    const gid = face.glyphFor(cp);
    if (gid === null) continue;
    const advance = face.advanceOf(gid);
    if (gid !== 0 && ch.trim()) {
      const d = face.pathOf(gid);
      if (d) parts.push(transformPath(d, penX, scale));
    }
    penX += advance;
  }

  if (!parts.length) return { ok: false, path: '', error: 'no glyphs' };
  return { ok: true, path: parts.join(' ') };
}
