import { describe, expect, it } from 'vitest';
import { tunnelSource } from './_tunnel-src';

interface Geo {
  buildShell: (rings: number, segs: number) => {
    position: Float32Array;
    normal: Float32Array;
    index: Uint16Array;
    rings: number;
    segs: number;
  };
}

const api = tunnelSource<Geo>(['buildShell']);

/** 与 index.js 里的调用一致：145 环 × 64 段。 */
const RINGS = 145;
const SEGS = 64;

describe('几何：规范化管', () => {
  const g = api.buildShell(RINGS, SEGS);
  const per = SEGS + 1;

  it('顶点数与索引数符合公式', () => {
    expect(g.position.length).toBe(RINGS * per * 3);
    expect(g.normal.length).toBe(RINGS * per * 3);
    expect(g.index.length).toBe((RINGS - 1) * SEGS * 6);
  });

  it('索引不越界', () => {
    const max = g.position.length / 3 - 1;
    for (let i = 0; i < g.index.length; i++) {
      expect(g.index[i]!).toBeGreaterThanOrEqual(0);
      expect(g.index[i]!).toBeLessThanOrEqual(max);
    }
  });

  it('没有退化三角形 —— 退化面不产生像素，而且会毁掉法线差分', () => {
    let worst = Infinity;
    for (let i = 0; i < g.index.length; i += 3) {
      const a = g.index[i]! * 3;
      const b = g.index[i + 1]! * 3;
      const c = g.index[i + 2]! * 3;
      const abx = g.position[b]! - g.position[a]!;
      const aby = g.position[b + 1]! - g.position[a + 1]!;
      const abz = g.position[b + 2]! - g.position[a + 2]!;
      const acx = g.position[c]! - g.position[a]!;
      const acy = g.position[c + 1]! - g.position[a + 1]!;
      const acz = g.position[c + 2]! - g.position[a + 2]!;
      const cx = aby * acz - abz * acy;
      const cy = abz * acx - abx * acz;
      const cz = abx * acy - aby * acx;
      worst = Math.min(worst, Math.sqrt(cx * cx + cy * cy + cz * cz));
    }
    expect(worst).toBeGreaterThan(1e-6);
  });

  it('环上首尾点重合（没有环向接缝）', () => {
    for (const ring of [0, 7, RINGS - 1]) {
      const a = (ring * per) * 3;
      const b = (ring * per + SEGS) * 3;
      expect(g.position[a]).toBeCloseTo(g.position[b]!, 6);
      expect(g.position[a + 1]).toBeCloseTo(g.position[b + 1]!, 6);
      expect(g.position[a + 2]).toBeCloseTo(g.position[b + 2]!, 6);
    }
  });

  it('规范坐标：xy 在单位圆上，z 从 0 走到 48', () => {
    for (const ring of [0, 40, RINGS - 1]) {
      for (let j = 0; j < per; j += 17) {
        const o = (ring * per + j) * 3;
        const r = Math.hypot(g.position[o]!, g.position[o + 1]!);
        expect(r).toBeCloseTo(1, 5);
        expect(g.position[o + 2]).toBeCloseTo((ring * 48) / (RINGS - 1), 5);
      }
    }
  });

  it('首尾两环 xy 相同、z 差 48 —— 第二份副本才能无缝接上', () => {
    for (let j = 0; j < per; j += 13) {
      const a = j * 3;
      const b = ((RINGS - 1) * per + j) * 3;
      expect(g.position[a]).toBeCloseTo(g.position[b]!, 5);
      expect(g.position[a + 1]).toBeCloseTo(g.position[b + 1]!, 5);
      expect(g.position[b + 2]! - g.position[a + 2]!).toBeCloseTo(48, 5);
    }
  });

  it('占位法线是径向朝内（真法线在顶点着色器里重算）', () => {
    const o = (10 * per + 5) * 3;
    expect(g.normal[o]).toBeCloseTo(-g.position[o]!, 5);
    expect(g.normal[o + 1]).toBeCloseTo(-g.position[o + 1]!, 5);
    expect(g.normal[o + 2]).toBe(0);
  });

  it('另一种分段数也成立（不写死 64）', () => {
    const small = api.buildShell(10, 8);
    expect(small.position.length).toBe(10 * 9 * 3);
    expect(small.index.length).toBe(9 * 8 * 6);
  });
});
