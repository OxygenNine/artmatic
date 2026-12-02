/**
 * generators.ts — 「生成器」的**参数目录**（唯一真源）。
 *
 * 生成器是挂在元素**下面**的节点（`kind:'gen'`，见 `document.ts`），它不改元素
 * 自己的参数，而是对「元素当前的几何」再做一遍：阵列复制、扭曲变形、沿边框排布。
 * 多个生成器按树里的顺序依次作用 —— 第二个吃的是第一个的结果。
 *
 * 三处共用这份表：检查器画控件、Agent 校验键名与取值域、几何构建取默认值。
 * 各写一份的形态是「界面上有滑杆，拖了画面不动」。
 *
 * 本文件**不 import three**：它被 `document.ts` 的清洗链用到，而那条链在 core 层。
 * 实际变形/复制在 `geometry.ts`。
 */

import type { MessageKey } from '../i18n/locales';
import type { ParamSpec } from './primitives';

export type GenType = 'array' | 'twist' | 'bevel' | 'wireframe';

export interface GenDef {
  type: GenType;
  labelKey: MessageKey;
  params: readonly ParamSpec[];
}

/** 单个元素能挂的生成器上限。它管的是重建耗时，不是审美。 */
export const GEN_MAX_PER_SHAPE = 8;
/** 一次阵列最多复制多少份（含原件）。 */
export const GEN_MAX_INSTANCES = 48;
/** 生成之后的三角面上限：超了**减少份数**并标记，而不是让页面卡死。 */
export const GEN_MAX_TRIS = 240_000;

const r = (key: string, labelKey: MessageKey, min: number, max: number, def: number, step = 0.01): ParamSpec =>
  ({ key, labelKey, kind: 'range', min, max, step, default: def });
const i = (key: string, labelKey: MessageKey, min: number, max: number, def: number): ParamSpec =>
  ({ key, labelKey, kind: 'int', min, max, default: def });
const sel = (
  key: string,
  labelKey: MessageKey,
  options: readonly { value: string; labelKey: MessageKey }[],
  def: string,
): ParamSpec => ({ key, labelKey, kind: 'select', options, default: def });

const AXIS_OPTIONS = [
  { value: 'x', labelKey: 'l3d.opt.x' },
  { value: 'y', labelKey: 'l3d.opt.y' },
  { value: 'z', labelKey: 'l3d.opt.z' },
] as const;

export const GENERATORS: readonly GenDef[] = [
  {
    type: 'array',
    labelKey: 'l3d.gen.array',
    params: [
      sel('mode', 'l3d.p.mode', [
        { value: 'linear', labelKey: 'l3d.opt.linear' },
        { value: 'radial', labelKey: 'l3d.opt.radial' },
      ], 'linear'),
      sel('axis', 'l3d.p.axis', AXIS_OPTIONS, 'x'),
      i('count', 'l3d.p.count', 2, GEN_MAX_INSTANCES, 6),
      r('spacing', 'l3d.p.spacing', -8, 8, 1.8, 0.05),
      r('radius', 'l3d.p.radius', 0.05, 20, 2.4, 0.05),
      r('sweep', 'l3d.p.sweep', 10, 360, 360, 1),
      r('spin', 'l3d.p.spin', -180, 180, 0, 1),
      r('stepScale', 'l3d.p.stepScale', 0.8, 1.25, 1, 0.005),
    ],
  },
  {
    type: 'twist',
    labelKey: 'l3d.gen.twist',
    params: [
      r('angle', 'l3d.p.angle', -1440, 1440, 360, 5),
      sel('axis', 'l3d.p.axis', AXIS_OPTIONS, 'y'),
      r('taper', 'l3d.p.taper', 0.2, 3, 1, 0.01),
    ],
  },
  {
    type: 'bevel',
    labelKey: 'l3d.gen.bevel',
    params: [
      r('width', 'l3d.p.width', 0.002, 0.5, 0.06, 0.002),
      r('angle', 'l3d.p.angle', 0, 89, 30, 1),
    ],
  },
  {
    type: 'wireframe',
    labelKey: 'l3d.gen.wireframe',
    params: [
      r('thickness', 'l3d.p.lineWidth', 0.002, 0.3, 0.035, 0.001),
      sel('mode', 'l3d.p.edgeMode', [
        { value: 'all', labelKey: 'l3d.opt.allEdges' },
        { value: 'sharp', labelKey: 'l3d.opt.sharpEdges' },
      ], 'all'),
      r('angle', 'l3d.p.angle', 1, 89, 30, 1),
      sel('surface', 'l3d.p.surface', [
        { value: 'frame', labelKey: 'l3d.opt.frameOnly' },
        { value: 'both', labelKey: 'l3d.opt.keepSurface' },
      ], 'frame'),
    ],
  },
];

const BY_TYPE = new Map<string, GenDef>(GENERATORS.map((g) => [g.type, g]));

export function genDef(type: string): GenDef | undefined {
  return BY_TYPE.get(type);
}

export function isGenType(type: string): type is GenType {
  return BY_TYPE.has(type);
}

export function defaultGenParams(type: GenType): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const p of BY_TYPE.get(type)?.params ?? []) out[p.key] = p.default;
  return out;
}

/** 补默认值 + 丢掉未知键（与 `mergeShapeParams` 同一口径）。 */
export function mergeGenParams(
  type: GenType,
  values: Record<string, number | string> | undefined,
): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const p of BY_TYPE.get(type)?.params ?? []) {
    const v = values?.[p.key];
    if (p.kind === 'select') {
      const ok = p.options?.some((o) => o.value === v);
      out[p.key] = ok ? (v as string) : p.default;
    } else {
      const n = typeof v === 'number' ? v : Number(v);
      out[p.key] = Number.isFinite(n) ? Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, n)) : p.default;
    }
  }
  return out;
}

/** 生成器签名：几何缓存键的一部分（值已被 `mergeGenParams` 规范化）。 */
export function genSignature(type: string, params: Record<string, number | string>): string {
  let s = type;
  for (const p of BY_TYPE.get(type)?.params ?? []) s += `|${p.key}=${params[p.key]}`;
  return s;
}
