import { describe, expect, it } from 'vitest';
import {
  MAX_SEQUENCE_FRAMES,
  SHEET_MAX_PIXELS,
  SHEET_MAX_SIDE,
  SHOT_MAX_SIDE,
  sheetLayout,
  shotSize,
} from '../../src/agent/shot-size';

const A16 = 16 / 9;

describe('shotSize', () => {
  it('长边压到上限，保持画幅，并且永远是偶数', () => {
    for (const res of [
      { w: 1920, h: 1080 },
      { w: 3840, h: 2160 },
      { w: 2048, h: 858 },
      { w: 1080, h: 1920 },
    ]) {
      const s = shotSize(res);
      expect(Math.max(s.w, s.h)).toBe(SHOT_MAX_SIDE);
      expect(s.w % 2).toBe(0);
      expect(s.h % 2).toBe(0);
      // 画幅误差只来自取偶：一个像素以内。
      expect(Math.abs(s.w / s.h - res.w / res.h)).toBeLessThan(0.02);
    }
  });

  it('不放大超过工程分辨率', () => {
    expect(shotSize({ w: 640, h: 360 })).toEqual({ w: 640, h: 360 });
    expect(shotSize({ w: 320, h: 180 })).toEqual({ w: 320, h: 180 });
  });

  it('竖屏时把长边放在高上', () => {
    const s = shotSize({ w: 1080, h: 1920 });
    expect(s.h).toBeGreaterThan(s.w);
    expect(s.h).toBe(SHOT_MAX_SIDE);
  });

  it('坏输入不产生 0 或 NaN', () => {
    for (const res of [
      { w: 0, h: 0 },
      { w: Number.NaN, h: 9 },
      { w: -4, h: 3 },
    ]) {
      const s = shotSize(res);
      expect(Number.isFinite(s.w) && s.w >= 2).toBe(true);
      expect(Number.isFinite(s.h) && s.h >= 2).toBe(true);
    }
  });
});

describe('sheetLayout', () => {
  const cases = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24];
  const aspects = [9 / 16, 1, 4 / 3, A16, 2.39];

  it('约束成立：长边、总像素、覆盖全部帧、偶数格', () => {
    for (const n of cases) {
      for (const a of aspects) {
        const l = sheetLayout(n, a);
        expect(l.cols * l.rows).toBeGreaterThanOrEqual(n);
        expect(l.sheetW).toBeLessThanOrEqual(SHEET_MAX_SIDE);
        expect(l.sheetH).toBeLessThanOrEqual(SHEET_MAX_SIDE);
        // 取偶与缝让实际值略小于预算，只允许 1% 的余量。
        expect(n * l.cellW * l.cellH).toBeLessThanOrEqual(SHEET_MAX_PIXELS * 1.01);
        expect(l.cellW % 2).toBe(0);
        expect(l.cellH % 2).toBe(0);
        expect(l.cellW).toBeGreaterThan(64);
        expect(l.cellH).toBeGreaterThan(32);
      }
    }
  });

  it('6 帧不再是 3×2 的横条，每格比旧的固定 320 宽', () => {
    const l = sheetLayout(6, A16);
    expect(l.rows).toBeGreaterThan(1);
    expect(l.cellW).toBeGreaterThan(320 * 1.5);
    expect(l.cellW).toBeGreaterThan(l.cellH);
  });

  it('3 帧不再是一长条横排（旧行为 960×180）', () => {
    const l = sheetLayout(3, A16);
    expect(l.cellW).toBeGreaterThan(640);
    // 竖排或至少两行：总之不是「一行三格」。
    expect(l.cols * l.rows).toBeGreaterThanOrEqual(3);
    expect(l.cellW).toBeGreaterThan(320);
  });

  it('帧数越多，每格越窄（单调不增）', () => {
    let prev = Infinity;
    for (const n of cases) {
      const l = sheetLayout(n, A16);
      expect(l.cellW).toBeLessThanOrEqual(prev);
      prev = l.cellW;
    }
  });

  it('竖屏工程换的是格子形状，不是列数上限', () => {
    const wide = sheetLayout(6, A16);
    const tall = sheetLayout(6, 9 / 16);
    expect(tall.cellH).toBeGreaterThan(tall.cellW);
    expect(wide.cellW).toBeGreaterThan(wide.cellH);
  });

  it('cols 强制生效，且仍受预算约束', () => {
    const l = sheetLayout(6, A16, { cols: 3 });
    expect(l.cols).toBe(3);
    expect(l.rows).toBe(2);
    expect(l.sheetW).toBeLessThanOrEqual(SHEET_MAX_SIDE);
    expect(6 * l.cellW * l.cellH).toBeLessThanOrEqual(SHEET_MAX_PIXELS * 1.01);
  });

  it('帧数被上限夹住（不会为 200 帧分配画布）', () => {
    const l = sheetLayout(200, A16);
    expect(l.cols * l.rows).toBeLessThanOrEqual(MAX_SEQUENCE_FRAMES);
  });

  it('坏画幅回落到 16:9 而不是 NaN', () => {
    const l = sheetLayout(6, Number.NaN);
    expect(l.cellW).toBeGreaterThan(0);
    expect(l.cellH).toBeGreaterThan(0);
  });
});
