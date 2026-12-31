import { describe, expect, it } from 'vitest';
import { finalizeExportRgba } from '../../src/render/export-alpha';

describe('finalizeExportRgba', () => {
  it('transparent=true 时将预乘 RGB 反预乘回直通 Alpha，a=0 清零、a=255 原样保留', () => {
    const src = new Uint8Array([
      12, 34, 56, 0, // 全透明：RGB 必须清零
      64, 128, 32, 128, // 半透明：预乘 → 直通（约 ×255/128）
      200, 100, 50, 255, // 完全不透明：逐字节保持
      250, 10, 0, 128, // 溢出时钳制到 255
    ]);
    const out = finalizeExportRgba(src, true);
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([128, 255, 64, 128]);
    expect(Array.from(out.slice(8, 12))).toEqual([200, 100, 50, 255]);
    expect(Array.from(out.slice(12, 16))).toEqual([255, 20, 0, 128]);
  });

  it('transparent=false 时保留已预乘到纯黑底的 RGB 并将 Alpha 置 255', () => {
    const src = new Uint8Array([
      0, 0, 0, 0,
      64, 128, 32, 128,
      200, 100, 50, 255,
    ]);
    const out = finalizeExportRgba(src, false);
    expect(Array.from(out)).toEqual([
      0, 0, 0, 255,
      64, 128, 32, 255,
      200, 100, 50, 255,
    ]);
  });
});
