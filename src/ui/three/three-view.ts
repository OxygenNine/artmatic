/**
 * three-view.ts — 操控页读一份 three 片段时的**公共派生**。
 *
 * 参数表、当前求值（含曲线 / 调制）、控件表与驱动集合在左栏、叠加层、检查器
 * 文案里要同一份答案。各自算一遍的形态是「左栏滑杆动了、叠加框还停在旧位置」，
 * 而两处都没报错。
 */

import { resolveParam, type ResolveCtx } from '../../core/modulation';
import type { SourceClip, ThreeSource } from '../../core/schema';
import {
  readThreeControls,
  readThreeParams,
  resolveThreeParams,
  type ThreeControlDef,
  type ThreeParamDef,
} from '../../three/code';
import { isThreeParamDriven } from '../../three/controls';
import { resolveThreeCode } from '../../three/ref';

export interface ThreeView {
  clip: SourceClip;
  source: ThreeSource;
  code: string | null;
  defs: ThreeParamDef[];
  /** 当前时刻求值后的参数值（含曲线 / 调制；与渲染侧同一入口）。 */
  values: Record<string, number | string>;
  controls: ThreeControlDef[];
  /** 被曲线或调制驱动的参数键。 */
  driven: Set<string>;
}

export function threeSourceOf(clip: SourceClip | null | undefined): SourceClip | null {
  return clip && clip.source.type === 'three' ? clip : null;
}

export function buildThreeView(args: {
  clip: SourceClip;
  code: string | null;
  rctx: ResolveCtx;
  /** 绝对秒（与 `playT` 同口径；曲线基准用 `clip.start`）。 */
  t: number;
}): ThreeView | null {
  const { clip, code, rctx, t } = args;
  if (clip.source.type !== 'three') return null;
  const source = clip.source;
  const defs = readThreeParams(code ?? '');
  const evalCtx: ResolveCtx = { ...rctx, clipStart: clip.start };
  const values = resolveThreeParams(defs, source.params, (key, base) =>
    resolveParam(clip, key, base, t, evalCtx),
  );
  const controls = code ? readThreeControls(code, values) : [];
  const driven = new Set<string>();
  for (const d of defs) {
    if (isThreeParamDriven(clip, d.key)) driven.add(d.key);
  }
  return { clip, source, code, defs, values, controls, driven };
}

export function resolveCodeFor(
  source: ThreeSource,
  threeCode: (ref: { plugin: string; name: string }) => string | null,
): string | null {
  return resolveThreeCode(source, threeCode);
}
