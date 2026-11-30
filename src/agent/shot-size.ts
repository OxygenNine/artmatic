/**
 * shot-size.ts — Agent 截图的**尺寸与拼图网格**（纯函数，可单测）。
 *
 * 这里每一个数字的来源都是视觉编码器的输入约束，不是审美：
 *
 *  - 长边超过 ~1024 只是白付字节：上游会把整图缩到「总像素约 1300×1300」，
 *    多出来的细节读不出来，base64 却实打实翻倍。
 *  - 短边小于 ~544 的图会被上游**放大**再喂给模型 —— 更糊，而且 token 一分不少。
 *
 * 所以单帧是「长边 1024、短边尽量 ≥544」，拼图是「长边 1400、总像素 ≤1.15 Mpx、
 * 用近正方形的网格」。后者是反直觉的那一条：**格子面积由总数和画幅定死**，
 * 网格只决定每格的长宽比 —— 排成一条横条时每格被压到 320 宽，排成 2×3 时每格
 * 能有 510 宽，同样的 token 换 2.5 倍像素。
 */

export interface Size {
  w: number;
  h: number;
}

/** 长边上限（单帧截图的视觉编码器盒子）。 */
export const SHOT_MAX_SIDE = 1024;
/**
 * 拼图的长边上限。**比单帧大**，因为整张表的预算是「总像素」而不是「边长」：
 * 上游把图缩到总像素约 1300×1300（1.69 Mpx），一张 1400×989 的表比它**小**，
 * 不会被二次采样。用一个 1024 的方盒子会白白丢掉 24 帧那种高表的分辨率。
 */
export const SHEET_MAX_SIDE = 1400;
/**
 * 拼图总像素上限。取 1.15 Mpx 是几家共同的下界（Claude 约 1.15、DeepSeek 约 1.69），
 * 保证在严格的那一家上也不被缩。
 */
export const SHEET_MAX_PIXELS = 1_150_000;
/** 拼图单元之间的缝（px），只是为了让相邻帧的边界看得出来。 */
export const SHEET_GAP = 4;
/** 一次序列渲染的帧数上限：再多就该用 export 了。 */
export const MAX_SEQUENCE_FRAMES = 24;

const ceilEven = (n: number): number => Math.max(2, Math.ceil(n / 2) * 2);
const floorEven = (n: number): number => Math.max(2, Math.floor(n / 2) * 2);

/**
 * 单帧截图的默认尺寸：长边 `maxSide`，但**不超过工程自身分辨率的长边**
 * （截得比成片更清楚是没有意义的，只是把 GPU 的像素搬进 base64）。
 *
 * 短边可能低于 `SHOT_MIN_SIDE`（2.39:1 的工程在 1024 盒子里只有 428）——
 * 那是硬上限之间的取舍，不是疏漏。
 */
export function shotSize(res: Size, maxSide = SHOT_MAX_SIDE): Size {
  const rw = Math.max(2, Math.round(res.w) || 16);
  const rh = Math.max(2, Math.round(res.h) || 9);
  const aspect = rw / rh;
  const long = Math.max(2, Math.min(Math.max(rw, rh), Math.round(maxSide)));
  const short = Math.round(long / Math.max(1, aspect >= 1 ? aspect : 1 / aspect));
  return aspect >= 1 ? { w: ceilEven(long), h: ceilEven(short) } : { w: ceilEven(short), h: ceilEven(long) };
}

export interface SheetLayout {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  sheetW: number;
  sheetH: number;
}

export interface SheetOptions {
  /** 强制列数（模型可以用 `cols` 参数指定）。省略则按「每格最宽」求最优。 */
  cols?: number;
  gap?: number;
  maxSide?: number;
  maxPixels?: number;
  /** 帧数上限，防止调用方传一个离谱的数字去分配 canvas。 */
  maxFrames?: number;
}

/**
 * 拼图网格：在「长边 `maxSide` + 总像素 `maxPixels`」的预算里，让**每一格尽可能宽**。
 *
 * 为什么不是「`cols` 固定、`rows` 由帧数推出」：那条公式在帧数少时会把整张表
 * 拉成一条横条（3 帧 = 960×180），格子宽度被列数直接砍死；帧数多时又浪费高度。
 * 枚举列数、按三条约束取最大格宽，才能让「同样一张图的 token」换到最多像素。
 */
export function sheetLayout(n: number, frameAspect: number, opts: SheetOptions = {}): SheetLayout {
  const gap = Math.max(0, Math.round(opts.gap ?? SHEET_GAP));
  const maxSide = Math.max(64, Math.round(opts.maxSide ?? SHEET_MAX_SIDE));
  const maxPixels = Math.max(4096, Math.round(opts.maxPixels ?? SHEET_MAX_PIXELS));
  const cap = Math.max(1, Math.round(opts.maxFrames ?? MAX_SEQUENCE_FRAMES));
  const count = Math.max(1, Math.min(cap, Math.round(n) || 1));
  const aspect = Math.min(6, Math.max(0.2, Number.isFinite(frameAspect) ? frameAspect : 16 / 9));

  const forced = opts.cols === undefined ? 0 : Math.max(1, Math.min(6, Math.min(count, Math.round(opts.cols))));
  const candidates = forced ? [forced] : Array.from({ length: Math.min(6, count) }, (_, i) => i + 1);

  let best: SheetLayout | null = null;
  let bestWaste = Infinity;
  let bestSquare = Infinity;
  for (const cols of candidates) {
    const rows = Math.ceil(count / cols);
    // ① 宽度：cols*cellW + (cols-1)*gap <= maxSide
    // ② 高度：rows*cellH + (rows-1)*gap <= maxSide，且 cellH = cellW/aspect
    // ③ 总像素：count*cellW*cellH <= maxPixels
    const wLimit = (maxSide - (cols - 1) * gap) / cols;
    const hLimit = ((maxSide - (rows - 1) * gap) / rows) * aspect;
    const pxLimit = Math.sqrt((maxPixels * aspect) / count);
    const cellW = floorEven(Math.max(2, Math.min(wLimit, hLimit, pxLimit)));
    const cellH = floorEven(cellW / aspect);
    const sheetW = cols * cellW + (cols - 1) * gap;
    const sheetH = rows * cellH + (rows - 1) * gap;
    /*
     * 主判据是格宽（细节就是宽度）；平手时先看有没有空格子，再看整张表有多方 ——
     * 两个方案格子面积相同时，选不浪费格子、排得更像方块的那一个。
     */
    const waste = cols * rows - count;
    const square = Math.abs(Math.log(sheetW / Math.max(1, sheetH)));
    const better =
      !best ||
      cellW > best.cellW + 0.5 ||
      (Math.abs(cellW - best.cellW) <= 0.5 &&
        (waste < bestWaste || (waste === bestWaste && square < bestSquare)));
    if (better) {
      best = { cols, rows, cellW, cellH, sheetW, sheetH };
      bestWaste = waste;
      bestSquare = square;
    }
  }
  return best!;
}
