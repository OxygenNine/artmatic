import { describe, expect, it } from 'vitest';
import { tunnelSource } from './_tunnel-src';

interface Pat {
  DETAILS: Record<string, (u: number, v: number, s: number) => number>;
  detailKinds: () => string[];
  buildDetail: (kind: string, S: number, salt: number) => Uint8Array;
}

const api = tunnelSource<Pat>(['DETAILS', 'detailKinds', 'buildDetail']);
const SALT = 20261129;

describe('表面图案：可平铺的高度场', () => {
  const kinds = api.detailKinds();

  it('七种图案都在（none 也算一种）', () => {
    expect(kinds.sort()).toEqual(['brick', 'cable', 'circuit', 'glyph', 'none', 'panel', 'vein']);
  });

  it('每个图案在 u+1 / v+1 处给出同一个高度 —— 否则平铺会露接缝', () => {
    for (const kind of kinds) {
      const f = api.DETAILS[kind]!;
      for (const u of [0.0, 0.13, 0.5, 0.77, 0.99]) {
        for (const v of [0.0, 0.21, 0.5, 0.83, 0.97]) {
          const base = f(u, v, SALT);
          expect(f(u + 1, v, SALT), `${kind} 在 u 方向不平铺`).toBeCloseTo(base, 5);
          expect(f(u, v + 1, SALT), `${kind} 在 v 方向不平铺`).toBeCloseTo(base, 5);
        }
      }
    }
  });

  it('高度都落在 [0, 1]', () => {
    for (const kind of kinds) {
      const f = api.DETAILS[kind]!;
      for (let i = 0; i < 200; i++) {
        const u = (i * 0.017) % 1;
        const v = (i * 0.031) % 1;
        const h = f(u, v, SALT);
        expect(h, `${kind} 在 (${u},${v}) 给出 ${h}`).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThanOrEqual(1);
      }
    }
  });

  it('每种图案都有可见起伏（不是一张平坦的灰）', () => {
    for (const kind of kinds) {
      if (kind === 'none') continue;
      const f = api.DETAILS[kind]!;
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < 512; i++) {
        const h = f((i * 0.037) % 1, (i * 0.061) % 1, SALT);
        min = Math.min(min, h);
        max = Math.max(max, h);
      }
      expect(max - min, `${kind} 的高度只变了 ${(max - min).toFixed(3)}`).toBeGreaterThan(0.12);
    }
  });

  it('不同图案给出不同的图（不是全落到 none）', () => {
    const seen = new Set<string>();
    for (const kind of kinds) {
      const d = api.buildDetail(kind, 32, SALT);
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i]!;
      seen.add(`${kind}:${sum}`);
    }
    expect(seen.size).toBe(kinds.length);
  });
});

describe('表面图案：纹理字节', () => {
  it('尺寸正确，同参数两次生成逐字节相同', () => {
    const a = api.buildDetail('brick', 64, SALT);
    const b = api.buildDetail('brick', 64, SALT);
    expect(a.length).toBe(64 * 64 * 4);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('法线通道是单位向量（G/B 解码后 z ≥ 0）', () => {
    const S = 64;
    const d = api.buildDetail('panel', S, SALT);
    let checked = 0;
    for (let i = 0; i < S * S; i++) {
      const o = i * 4;
      const nx = (d[o + 1]! / 255) * 2 - 1;
      const ny = (d[o + 2]! / 255) * 2 - 1;
      const len = Math.sqrt(nx * nx + ny * ny);
      expect(len, `第 ${i} 个 texel 的法线 xy 长度 ${len}`).toBeLessThanOrEqual(1.02);
      checked++;
    }
    expect(checked).toBe(S * S);
  });

  it('none 是一张平坦的中灰，法线朝正前', () => {
    const d = api.buildDetail('none', 16, SALT);
    for (let i = 0; i < 16 * 16; i++) {
      const o = i * 4;
      expect(d[o]).toBe(128);
      expect(d[o + 1]).toBe(128);
      expect(d[o + 2]).toBe(128);
    }
  });

  it('未知图案退回 none，不抛', () => {
    const a = api.buildDetail('nope', 16, SALT);
    const b = api.buildDetail('none', 16, SALT);
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});
