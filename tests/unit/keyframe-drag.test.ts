import { describe, expect, it } from 'vitest';
import {
  dragDeltaCollides,
  nearestKeyTime,
} from '../../src/typography/animation-tracks';

/**
 * 关键帧拖拽的两个纯判定（面板手势的防覆盖与跨轨吸附都靠它们）。
 * 它们各自的失败形态都是「看着没报错，但旧关键帧消失 / 吸附到错的位置」。
 */
describe('nearestKeyTime', () => {
  it('取容差内最近的关键帧时刻', () => {
    expect(nearestKeyTime(0.38, [0, 0.37, 0.5], 0.03)).toBe(0.37);
    expect(nearestKeyTime(0.48, [0, 0.37, 0.5], 0.03)).toBe(0.5);
  });

  it('超出容差返回 null（不该把远处的帧当吸附点）', () => {
    expect(nearestKeyTime(0.42, [0, 0.37, 0.5], 0.03)).toBeNull();
    expect(nearestKeyTime(0, [], 0.1)).toBeNull();
  });

  it('距离相同时取较早的时刻（结果与遍历顺序无关）', () => {
    expect(nearestKeyTime(0.5, [0.6, 0.4], 0.2)).toBe(0.4);
    expect(nearestKeyTime(0.5, [0.4, 0.6], 0.2)).toBe(0.4);
  });
});

describe('dragDeltaCollides', () => {
  const origins = [{ animId: 'a', t: 0.6 }];

  it('落到同轨道已有关键帧上（含 1e-6 容差）判为碰撞', () => {
    const others = new Map([['a', [0, 0.5]]]);
    expect(dragDeltaCollides(origins, -0.1, others)).toBe(true);
    expect(dragDeltaCollides(origins, -0.1 + 5e-7, others)).toBe(true);
  });

  it('不同轨道可以共享同一时刻', () => {
    const others = new Map([['b', [0.5]]]);
    expect(dragDeltaCollides(origins, -0.1, others)).toBe(false);
  });

  it('同轨道但没撞上时不拦（可以停在两帧之间或越过）', () => {
    const others = new Map([['a', [0, 0.5]]]);
    expect(dragDeltaCollides(origins, -0.2, others)).toBe(false);
    expect(dragDeltaCollides(origins, -0.15, others)).toBe(false);
  });

  it('整组里任意一帧撞上都判碰撞', () => {
    const group = [
      { animId: 'a', t: 0.2 },
      { animId: 'a', t: 0.6 },
    ];
    const others = new Map([['a', [0.3]]]);
    expect(dragDeltaCollides(group, 0.1, others)).toBe(true);
    expect(dragDeltaCollides(group, 0.15, others)).toBe(false);
  });
});
