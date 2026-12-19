import { describe, expect, it } from 'vitest';
import { normalizeThreeControls, normalizeThreeParams } from '../../src/three/code';
import {
  controlCapability,
  dragThreeControl,
  drivenThreeKeys,
  groupThreeParams,
  isThreeParamDriven,
} from '../../src/three/controls';

const DEFS = normalizeThreeParams([
  { key: 'x', type: 'range', min: 0, max: 10, defaultValue: 2 },
  { key: 'y', type: 'range', min: -1, max: 1, defaultValue: 0 },
  { key: 'w', type: 'range', min: 0.1, max: 1, defaultValue: 0.5, group: 'Layout' },
  { key: 'h', type: 'range', min: 0.1, max: 1, defaultValue: 0.25, group: 'Layout' },
  { key: 'segs', type: 'range', min: 1, max: 64, defaultValue: 16, rebuild: true },
  { key: 'mode', type: 'select', options: [{ value: 'a' }], defaultValue: 'a' },
]);

function control(drag: Record<string, string>) {
  return normalizeThreeControls([
    { id: 'box', label: 'Box', rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, drag },
  ])[0]!;
}

describe('参数驱动判断', () => {
  it('曲线或调制槽任一存在即驱动', () => {
    expect(isThreeParamDriven({ curves: {} }, 'x')).toBe(false);
    expect(isThreeParamDriven({ curves: { x: { keys: [] } } }, 'x')).toBe(true);
    expect(isThreeParamDriven({ mods: { x: [{ ref: 'm', gain: 1, mode: 'add' }] } }, 'x')).toBe(true);
    expect(isThreeParamDriven({ mods: { x: [] } }, 'x')).toBe(false);
    expect([...drivenThreeKeys({ curves: { y: {} }, mods: { x: [{ ref: 'm' }] } })].sort()).toEqual(['x', 'y']);
  });
});

describe('groupThreeParams', () => {
  it('按首次声明顺序分组，未声明者进默认组', () => {
    const groups = groupThreeParams([
      ...DEFS.slice(0, 2),
      DEFS[2]!,
      { ...DEFS[1]!, key: 'z' },
      DEFS[3]!,
    ]);
    expect(groups.map((g) => g.id)).toEqual(['', 'Layout']);
    expect(groups[0]!.params.map((p) => p.key)).toEqual(['x', 'y', 'z']);
    expect(groups[1]!.params.map((p) => p.key)).toEqual(['w', 'h']);
  });
});

describe('controlCapability', () => {
  it('move / resize 分别看 x,y 与 w,h；被驱动的键进 locked', () => {
    const c = control({ x: 'x', y: 'y', w: 'w', h: 'h' });
    expect(controlCapability(c, DEFS, new Set())).toEqual({ move: true, resize: true, locked: [] });
    const driven = new Set(['x', 'w']);
    expect(controlCapability(c, DEFS, driven)).toEqual({ move: true, resize: true, locked: ['x', 'w'] });
    expect(controlCapability(control({ x: 'x' }), DEFS, new Set(['x']))).toEqual({
      move: false,
      resize: false,
      locked: ['x'],
    });
  });

  it('绑定到 rebuild / select / 不存在的键不算可拖也不算锁', () => {
    const c = control({ x: 'segs', y: 'mode', w: 'ghost' });
    expect(controlCapability(c, DEFS, new Set(['segs']))).toEqual({ move: false, resize: false, locked: [] });
  });
});

describe('dragThreeControl', () => {
  it('move：位移 × (max - min) 加到手势起点值上', () => {
    const c = control({ x: 'x', y: 'y' });
    const out = dragThreeControl({
      control: c,
      defs: DEFS,
      startValues: { x: 2, y: 0 },
      driven: new Set(),
      handle: 'move',
      dx: 0.1,
      dy: -0.25,
    });
    expect(out.patch.x).toBeCloseTo(3);
    expect(out.patch.y).toBeCloseTo(-0.5);
    expect(out.locked).toEqual([]);
  });

  it('resize：用 w / h 轴绑定，结果夹回参数区间', () => {
    const c = control({ x: 'x', y: 'y', w: 'w', h: 'h' });
    const out = dragThreeControl({
      control: c,
      defs: DEFS,
      startValues: { w: 0.5, h: 0.25 },
      driven: new Set(),
      handle: 'resize',
      dx: 5,
      dy: -0.5,
    });
    expect(out.patch.w).toBe(1);
    expect(out.patch.h).toBeCloseTo(0.1);
    expect(out.patch.x).toBeUndefined();
  });

  it('驱动中的键不写补丁并报 locked', () => {
    const c = control({ x: 'x', y: 'y', w: 'w' });
    const out = dragThreeControl({
      control: c,
      defs: DEFS,
      startValues: { x: 2, y: 0, w: 0.5 },
      driven: new Set(['x']),
      handle: 'move',
      dx: 0.1,
      dy: 0.1,
    });
    expect(out.patch.x).toBeUndefined();
    expect(out.patch.y).toBeCloseTo(0.2);
    expect(out.locked).toEqual(['x']);
  });

  it('rebuild / 非 range / 不存在的绑定不产生补丁', () => {
    const c = control({ x: 'segs', y: 'mode', w: 'w' });
    const out = dragThreeControl({
      control: c,
      defs: DEFS,
      startValues: { w: 0.5 },
      driven: new Set(),
      handle: 'move',
      dx: 0.5,
      dy: 0.5,
    });
    expect(out.patch).toEqual({});
    const resized = dragThreeControl({
      control: c,
      defs: DEFS,
      startValues: { w: 0.5 },
      driven: new Set(),
      handle: 'resize',
      dx: 0.25,
      dy: 1,
    });
    expect(resized.patch.w).toBeCloseTo(0.725);
  });
});
