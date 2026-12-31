/**
 * export-alpha.ts — 离屏导出回读像素的 Alpha 处理（纯函数，无 DOM / WebGL，可单测）。
 *
 * `Compositor` 的 `BLEND_FRAG` 在透明目标上执行 source-over 合成，输出的是
 * **预乘 Alpha** 的 RGBA8 字节（rgb 已乘覆盖度）。
 * - `transparent = true`（PNG 等需要真透明通道的输出）：将预乘 RGB 反预乘回直通 Alpha，
 *   防止半透明边缘在外部软件 / 浏览器中发黑。
 * - `transparent = false`（MP4 / GIF 等不透明输出）：直接以纯黑底拍平（Alpha 置 255），
 *   保留已预乘的 RGB 即可。
 */

/**
 * 将 `Compositor` 回读的预乘 RGBA8 像素转换为导出画布所需的像素缓冲。
 * 返回新建的 `Uint8ClampedArray`（可直接交给 `ImageData`）。
 */
export function finalizeExportRgba(
  rgba: Uint8Array,
  transparent: boolean,
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(new ArrayBuffer(rgba.length));
  if (!transparent) {
    out.set(rgba);
    for (let i = 3; i < out.length; i += 4) {
      out[i] = 255;
    }
    return out;
  }

  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]!;
    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    } else if (a === 255) {
      out[i] = rgba[i]!;
      out[i + 1] = rgba[i + 1]!;
      out[i + 2] = rgba[i + 2]!;
      out[i + 3] = 255;
    } else {
      const r = Math.round((rgba[i]! * 255) / a);
      const g = Math.round((rgba[i + 1]! * 255) / a);
      const b = Math.round((rgba[i + 2]! * 255) / a);
      out[i] = r > 255 ? 255 : r;
      out[i + 1] = g > 255 ? 255 : g;
      out[i + 2] = b > 255 ? 255 : b;
      out[i + 3] = a;
    }
  }
  return out;
}
