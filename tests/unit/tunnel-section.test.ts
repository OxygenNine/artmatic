import { describe, expect, it } from 'vitest';
import { tunnelSource } from './_tunnel-src';

interface Sec {
  SECTIONS: Record<string, number[]>;
  sectionCoeffs: (id: string) => number[];
  pathCoeffs: (seed: number) => { k1: number; k2: number; ph1: number; ph2: number };
  pathAmp: (bend: number, cell: number, radius: number) => number;
  quantizeTwist: (twist: number, cell: number) => number;
  pathAtJS: (pc: unknown, amp: number, zc: number) => { x: number; y: number };
}

const api = tunnelSource<Sec>([
  'SECTIONS',
  'sectionCoeffs',
  'pathCoeffs',
  'pathAmp',
  'quantizeTwist',
  'pathAtJS',
]);

/** `r(θ) = 1 + a1·cos(k1θ) + a2·cos(k2θ) + a3·cos(k3θ + φ)` —— 与着色器同一式。 */
function radiusAt(c: number[], theta: number): number {
  return (
    1 +
    c[0]! * Math.cos(c[1]! * theta) +
    c[2]! * Math.cos(c[3]! * theta) +
    c[4]! * Math.cos(c[5]! * theta + c[6]!)
  );
}

describe('截面：三阶谐波', () => {
  const ids = Object.keys(api.SECTIONS);

  it('七种截面都在（round / polygon / star / gear / wave / cross / petal）', () => {
    expect(ids.sort()).toEqual(['cross', 'gear', 'petal', 'polygon', 'round', 'star', 'wave']);
  });

  it('每种截面的 r(θ) 恒正 —— 否则管道会自交', () => {
    for (const id of ids) {
      const c = api.SECTIONS[id]!;
      let min = Infinity;
      for (let i = 0; i < 720; i++) min = Math.min(min, radiusAt(c, (i / 720) * Math.PI * 2));
      expect(min, `${id} 的最小半径是 ${min.toFixed(3)}`).toBeGreaterThan(0.3);
    }
  });

  it('除了 round，每种截面的 r(θ) 都有可见起伏（不是「改了系数还是圆」）', () => {
    for (const id of ids) {
      if (id === 'round') continue;
      const c = api.SECTIONS[id]!;
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < 720; i++) {
        const r = radiusAt(c, (i / 720) * Math.PI * 2);
        min = Math.min(min, r);
        max = Math.max(max, r);
      }
      expect(max - min, `${id} 的起伏只有 ${(max - min).toFixed(3)}`).toBeGreaterThan(0.05);
    }
  });

  it('round 就是圆 —— 起伏必须是 0（否则「圆」这个选项名是假的）', () => {
    const c = api.SECTIONS.round!;
    for (let i = 0; i < 64; i++) {
      expect(radiusAt(c, (i / 64) * Math.PI * 2)).toBeCloseTo(1, 12);
    }
  });

  it('r(θ) 是 2π 周期的', () => {
    for (const id of ids) {
      const c = api.SECTIONS[id]!;
      for (const t of [0.3, 1.1, 2.7, 4.9]) {
        expect(radiusAt(c, t)).toBeCloseTo(radiusAt(c, t + Math.PI * 2), 10);
      }
    }
  });

  it('未知 id 退回 round，不抛', () => {
    expect(api.sectionCoeffs('not-a-section')).toEqual(api.SECTIONS.round);
  });
});

describe('路径：整数倍频 + 周期', () => {
  it('频点是整数 —— 非整数会让回绕那一帧整条隧道错位', () => {
    for (let s = 0; s < 40; s++) {
      const pc = api.pathCoeffs(s);
      expect(Number.isInteger(pc.k1)).toBe(true);
      expect(Number.isInteger(pc.k2)).toBe(true);
      expect(pc.k1).toBeGreaterThan(1);
      expect(pc.k2).toBeGreaterThan(pc.k1!);
    }
  });

  it('path(z + 48) === path(z)（规范空间一整个周期）', () => {
    for (const s of [0, 3, 17, 4242]) {
      const pc = api.pathCoeffs(s);
      const amp = api.pathAmp(1.2, 4, 2.2);
      for (const zc of [0, 5.5, 19.25, 33]) {
        const a = api.pathAtJS(pc, amp, zc);
        const b = api.pathAtJS(pc, amp, zc + 48);
        expect(a.x).toBeCloseTo(b.x, 10);
        expect(a.y).toBeCloseTo(b.y, 10);
      }
    }
  });

  it('摆幅被半径夹住 —— 小 cell + 大 bend 不许把管子弯穿', () => {
    const amp = api.pathAmp(2.4, 2, 1.2);
    expect(amp).toBeLessThanOrEqual(1.2 * 1.2 + 1e-9);
  });

  it('bend = 0 时路径是直线', () => {
    const pc = api.pathCoeffs(9);
    const p = api.pathAtJS(pc, api.pathAmp(0, 4, 2.2), 13.7);
    expect(Math.abs(p.x)).toBe(0);
    expect(Math.abs(p.y)).toBe(0);
  });
});

describe('扭转：必须量化成整圈', () => {
  it('量化后的总扭转是 2π 的整数倍', () => {
    for (const cell of [2, 4, 6.5, 10]) {
      for (const twist of [-1.2, -0.31, 0, 0.12, 0.87, 1.2]) {
        const q = api.quantizeTwist(twist, cell);
        const turns = (q * 48 * cell) / (Math.PI * 2);
        expect(Math.abs(turns - Math.round(turns)), `cell=${cell} twist=${twist}`).toBeLessThan(1e-9);
      }
    }
  });

  it('量化误差不超过半圈', () => {
    for (const cell of [2, 4, 10]) {
      for (const twist of [-1.2, 0.12, 1.2]) {
        const q = api.quantizeTwist(twist, cell);
        const L = 48 * cell;
        expect(Math.abs(q * L - twist * L)).toBeLessThanOrEqual((Math.PI * 2) / 2 / 1 + 1e-9);
      }
    }
  });

  it('twist = 0 保持 0', () => {
    expect(api.quantizeTwist(0, 4)).toBe(0);
  });
});
