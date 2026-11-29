/**
 * core/randomize.ts — 「一键随机」的纯函数层。
 *
 * ## 缺省表
 *
 * | type | 缺省行为 |
 * |---|---|
 * | `range` | 在自身 `[min, max]` 里抽，按 `step` 吸附 |
 * | `select` | 从选项里挑，**排除 `auto`** —— 它通常是「跟随预设」，抽到它等于没抽 |
 * | `checkbox` | 五成 |
 * | `color` | **不参与**。必须显式给 `{kind:'hsl'}` 窗口；自由 RGB 必然出灾难配色 |
 * | 其余（pattern / text / asset / bitmask） | 不参与。图案是手绘、素材是引用、掩码是语义 |
 *
 * `rebuild: true` 的参数**永远不参与**：它们会重建几何 / 场景，一次随机把
 * 几个大重建叠在一起就是「点一下卡十秒」。
 *
 * @remarks
 *
 * ## 为什么规则住在参数表里
 *
 * 宿主写一张「哪些参数可以随机」的白名单，每加一个参数就要同步一次；漏掉的
 * 表现是「随机按钮对这个滑杆无效」，而且没有任何测试抓得住。所以规则跟着
 * `ParamDef` 走（`ParamBase.random`），这里只负责**按类型推断缺省**。
 *
 * ## 为什么不是 `Math.random()`
 *
 * 根 AGENTS §1.2 禁裸 `Math.random()`，判据是「预览与导出必须是同一次随机」。
 * 这里是**用户的一次编辑动作**：结果落在工程里，之后不再随机，所以不涉及那条
 * 约束。但入口仍然收一个 `rand` 函数，调用方给 `mulberry32(seed)`，于是
 * 「同一个种子点两次得到同一组值」—— 复现用户报的「这个组合好看」需要它。
 */

import { hslToRgb, rgbToHex } from './color';
import type { ParamDef, RandomSpec } from '../effects/types';

function lerp2(range: [number, number], t: number): number {
  return range[0] + (range[1] - range[0]) * t;
}

/** 参数自己的缺省规则。返回 null = 不参与随机。 */
export function defaultRandomSpec(p: ParamDef): RandomSpec | null {
  if (p.random === false) return null;
  if (p.random) return p.random;
  /* 重建几何的参数一次随机就是一次大重建，几个叠在一起会卡住整页。 */
  if (p.rebuild) return null;

  switch (p.type) {
    case 'range':
      return { kind: 'range' };
    case 'select': {
      /* `auto` 是「跟随预设」，抽到它等于这一步什么也没发生。 */
      const values = p.options.map((o) => o.value).filter((v) => v !== 'auto');
      return values.length ? { kind: 'options', values } : null;
    }
    case 'checkbox':
      return { kind: 'chance', p: 0.5 };
    default:
      return null;
  }
}

/** 这个参数会不会被「一键随机」动到。界面用它决定要不要提示。 */
export function isRandomizable(p: ParamDef): boolean {
  return defaultRandomSpec(p) !== null;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 抽一组新值。返回的是**部分更新**：只含被随机到的键，调用方合并进现有值。
 *
 * 不返回全量是刻意的 —— 全量会把「用户手动钉死的某个值」一起覆盖掉，而
 * 「钉死」正是这套参数表唯一的控制手段。
 */
export function randomizeValues(
  params: readonly ParamDef[],
  rand: () => number,
): Record<string, number | string> {
  const out: Record<string, number | string> = {};

  for (const p of params) {
    const spec = defaultRandomSpec(p);
    if (!spec) continue;

    if (spec.kind === 'range' && p.type === 'range') {
      const lo = Math.max(p.min, spec.min ?? p.min);
      const hi = Math.min(p.max, spec.max ?? p.max);
      if (!(hi > lo)) continue;
      let v = lo + rand() * (hi - lo);
      if (p.step > 0) v = lo + Math.round((v - lo) / p.step) * p.step;
      out[p.key] = clamp(Number(v.toFixed(6)), p.min, p.max);
      continue;
    }

    if (spec.kind === 'hsl' && p.type === 'color') {
      const h = lerp2(spec.h, rand());
      const s = lerp2(spec.s, rand());
      const l = lerp2(spec.l, rand());
      out[p.key] = rgbToHex(hslToRgb(h, s, l));
      continue;
    }

    if (spec.kind === 'options' && p.type === 'select') {
      const values = spec.values.filter((v) => p.options.some((o) => o.value === v));
      if (!values.length) continue;
      out[p.key] = values[Math.floor(rand() * values.length)] ?? values[0]!;
      continue;
    }

    if (spec.kind === 'chance' && p.type === 'checkbox') {
      out[p.key] = rand() < spec.p ? 1 : 0;
    }
  }

  return out;
}
