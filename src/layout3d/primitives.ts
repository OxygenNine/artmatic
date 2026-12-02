/**
 * primitives.ts — 参数化几何的**目录**（唯一真源）。
 *
 * 一个形状 = `type` + `params`。参数表在这里声明，检查器据此画控件、Agent 据此
 * 校验键名、渲染侧据此取默认值。三处各写一份的形态是「界面上有个滑杆，改了
 * 画面不动」—— 而这正是这个项目最不愿意出现的失败。
 *
 * 本文件**不 import three**：它被 `core/schema.ts` 的清洗链用到，而 core 不许
 * 依赖渲染层。几何构建在 `geometry.ts`。
 */

import type { MessageKey } from '../i18n/locales';

export type ShapeType =
  /* 简单几何 */
  | 'platonic' | 'box' | 'sphere' | 'icosphere' | 'uvsphere' | 'dome'
  | 'capsule' | 'cylinder' | 'cone' | 'frustum' | 'torus' | 'pipe'
  | 'prism' | 'prismFrustum' | 'pyramid' | 'prismPipe'
  /* 复杂几何 */
  | 'gear' | 'spring' | 'torusKnot' | 'starPoly' | 'diamond'
  | 'spaceCurve' | 'catenary' | 'mobius' | 'klein'
  /* 参数建模 */
  | 'rock' | 'terrain' | 'crystal'
  /* 轮廓挤出 */
  | 'extrude' | 'text3d';

export type ParamKind = 'range' | 'int' | 'select';

export interface ParamSpec {
  key: string;
  labelKey: MessageKey;
  kind: ParamKind;
  min?: number;
  max?: number;
  step?: number;
  /** select 的取值。值进 `params`，标签走 i18n。 */
  options?: readonly { value: string; labelKey: MessageKey }[];
  default: number | string;
}

export type ShapeGroup = 'simple' | 'complex' | 'model' | 'outline';

export interface ShapeDef {
  type: ShapeType;
  labelKey: MessageKey;
  group: ShapeGroup;
  params: readonly ParamSpec[];
}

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

/** 半径类参数的统一上下界：0.01 就是「别把东西缩没」，20 足够摆一整个场景。 */
const R_MAX = 12;

export const SHAPES: readonly ShapeDef[] = [
  // ---------------------------------------------------------------- 简单几何
  {
    type: 'platonic',
    labelKey: 'l3d.shape.platonic',
    group: 'simple',
    params: [
      sel('form', 'l3d.p.form', [
        { value: 'tetra', labelKey: 'l3d.opt.tetra' },
        { value: 'cube', labelKey: 'l3d.opt.cube' },
        { value: 'octa', labelKey: 'l3d.opt.octa' },
        { value: 'dodeca', labelKey: 'l3d.opt.dodeca' },
        { value: 'icosa', labelKey: 'l3d.opt.icosa' },
      ], 'icosa'),
      r('radius', 'l3d.p.radius', 0.05, R_MAX, 1),
      i('detail', 'l3d.p.detail', 0, 4, 0),
    ],
  },
  {
    type: 'box',
    labelKey: 'l3d.shape.box',
    group: 'simple',
    params: [
      r('width', 'l3d.p.width', 0.02, 20, 1.6),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
      r('depth', 'l3d.p.depth', 0.02, 20, 1.6),
    ],
  },
  {
    type: 'sphere',
    labelKey: 'l3d.shape.sphere',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 1),
      i('segments', 'l3d.p.segments', 6, 128, 48),
    ],
  },
  {
    type: 'icosphere',
    labelKey: 'l3d.shape.icosphere',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 1),
      i('detail', 'l3d.p.detail', 0, 4, 1),
    ],
  },
  {
    type: 'uvsphere',
    labelKey: 'l3d.shape.uvsphere',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 1),
      i('lon', 'l3d.p.lon', 3, 64, 16),
      i('lat', 'l3d.p.lat', 2, 48, 10),
    ],
  },
  {
    type: 'dome',
    labelKey: 'l3d.shape.dome',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 1.2),
      r('latitude', 'l3d.p.latitude', 5, 180, 90, 1),
      i('segments', 'l3d.p.segments', 6, 128, 40),
    ],
  },
  {
    type: 'capsule',
    labelKey: 'l3d.shape.capsule',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, 6, 0.5),
      r('height', 'l3d.p.height', 0, 20, 1.2),
      i('segments', 'l3d.p.segments', 4, 64, 24),
    ],
  },
  {
    type: 'cylinder',
    labelKey: 'l3d.shape.cylinder',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 0.7),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
      i('segments', 'l3d.p.segments', 3, 128, 40),
    ],
  },
  {
    type: 'cone',
    labelKey: 'l3d.shape.cone',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 0.8),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
      i('segments', 'l3d.p.segments', 3, 128, 40),
    ],
  },
  {
    type: 'frustum',
    labelKey: 'l3d.shape.frustum',
    group: 'simple',
    params: [
      r('radiusTop', 'l3d.p.radiusTop', 0.01, R_MAX, 0.4),
      r('radiusBottom', 'l3d.p.radiusBottom', 0.01, R_MAX, 0.9),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
      i('segments', 'l3d.p.segments', 3, 128, 40),
    ],
  },
  {
    type: 'torus',
    labelKey: 'l3d.shape.torus',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.05, R_MAX, 1),
      r('tube', 'l3d.p.tube', 0.01, 4, 0.3),
      i('segments', 'l3d.p.segments', 6, 128, 48),
      i('radial', 'l3d.p.radial', 3, 64, 20),
    ],
  },
  {
    type: 'pipe',
    labelKey: 'l3d.shape.pipe',
    group: 'simple',
    params: [
      r('radius', 'l3d.p.radius', 0.05, R_MAX, 0.8),
      r('thickness', 'l3d.p.thickness', 0.01, 4, 0.2),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
      i('segments', 'l3d.p.segments', 3, 128, 32),
    ],
  },
  {
    type: 'prism',
    labelKey: 'l3d.shape.prism',
    group: 'simple',
    params: [
      i('sides', 'l3d.p.sides', 3, 24, 6),
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 0.9),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
    ],
  },
  {
    type: 'prismFrustum',
    labelKey: 'l3d.shape.prismFrustum',
    group: 'simple',
    params: [
      i('sides', 'l3d.p.sides', 3, 24, 6),
      r('radiusTop', 'l3d.p.radiusTop', 0.01, R_MAX, 0.4),
      r('radiusBottom', 'l3d.p.radiusBottom', 0.01, R_MAX, 0.9),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
    ],
  },
  {
    type: 'pyramid',
    labelKey: 'l3d.shape.pyramid',
    group: 'simple',
    params: [
      i('sides', 'l3d.p.sides', 3, 24, 4),
      r('radius', 'l3d.p.radius', 0.02, R_MAX, 1),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
    ],
  },
  {
    type: 'prismPipe',
    labelKey: 'l3d.shape.prismPipe',
    group: 'simple',
    params: [
      i('sides', 'l3d.p.sides', 3, 24, 6),
      r('radius', 'l3d.p.radius', 0.05, R_MAX, 0.9),
      r('thickness', 'l3d.p.thickness', 0.01, 4, 0.2),
      r('height', 'l3d.p.height', 0.02, 20, 1.6),
    ],
  },

  // ---------------------------------------------------------------- 复杂几何
  {
    type: 'gear',
    labelKey: 'l3d.shape.gear',
    group: 'complex',
    params: [
      i('teeth', 'l3d.p.teeth', 5, 64, 14),
      r('radius', 'l3d.p.radius', 0.1, R_MAX, 1),
      r('toothDepth', 'l3d.p.toothDepth', 0.01, 1, 0.24),
      r('thickness', 'l3d.p.thickness', 0.02, 4, 0.35),
      r('hole', 'l3d.p.hole', 0, 3, 0.3),
    ],
  },
  {
    type: 'spring',
    labelKey: 'l3d.shape.spring',
    group: 'complex',
    params: [
      r('coils', 'l3d.p.coils', 0.5, 40, 6, 0.5),
      r('radius', 'l3d.p.radius', 0.05, 4, 0.6),
      r('wire', 'l3d.p.wire', 0.01, 0.6, 0.09),
      r('height', 'l3d.p.height', 0.05, 20, 2.2),
    ],
  },
  {
    type: 'torusKnot',
    labelKey: 'l3d.shape.torusKnot',
    group: 'complex',
    params: [
      r('radius', 'l3d.p.radius', 0.1, 6, 1),
      r('tube', 'l3d.p.tube', 0.01, 2, 0.28),
      i('p', 'l3d.p.p', 1, 12, 2),
      i('q', 'l3d.p.q', 1, 12, 3),
    ],
  },
  {
    type: 'starPoly',
    labelKey: 'l3d.shape.starPoly',
    group: 'complex',
    params: [
      sel('form', 'l3d.p.form', [
        { value: 'icosa', labelKey: 'l3d.opt.icosa' },
        { value: 'dodeca', labelKey: 'l3d.opt.dodeca' },
        { value: 'octa', labelKey: 'l3d.opt.octa' },
      ], 'icosa'),
      r('radius', 'l3d.p.radius', 0.1, 6, 1),
      r('spike', 'l3d.p.spike', 0, 2, 0.7),
    ],
  },
  {
    type: 'diamond',
    labelKey: 'l3d.shape.diamond',
    group: 'complex',
    params: [
      r('radius', 'l3d.p.radius', 0.05, 6, 0.6),
      r('height', 'l3d.p.height', 0.05, 10, 1.1),
      r('table', 'l3d.p.table', 0.05, 0.95, 0.55),
      i('segments', 'l3d.p.segments', 4, 48, 16),
    ],
  },
  {
    type: 'spaceCurve',
    labelKey: 'l3d.shape.spaceCurve',
    group: 'complex',
    params: [
      sel('form', 'l3d.p.form', [
        { value: 'helix', labelKey: 'l3d.opt.helix' },
        { value: 'trefoil', labelKey: 'l3d.opt.trefoil' },
        { value: 'lissajous', labelKey: 'l3d.opt.lissajous' },
      ], 'trefoil'),
      r('size', 'l3d.p.size', 0.05, 5, 1),
      r('tube', 'l3d.p.tube', 0.01, 1, 0.12),
      r('turns', 'l3d.p.turns', 0.5, 24, 3, 0.5),
    ],
  },
  {
    type: 'catenary',
    labelKey: 'l3d.shape.catenary',
    group: 'complex',
    params: [
      r('span', 'l3d.p.span', 0.1, 20, 2.4),
      r('sag', 'l3d.p.sag', 0, 10, 0.8),
      r('tube', 'l3d.p.tube', 0.01, 1, 0.08),
    ],
  },
  {
    type: 'mobius',
    labelKey: 'l3d.shape.mobius',
    group: 'complex',
    params: [
      r('radius', 'l3d.p.radius', 0.1, 6, 1),
      r('width', 'l3d.p.width', 0.02, 4, 0.45),
      i('segments', 'l3d.p.segments', 12, 240, 96),
    ],
  },
  {
    type: 'klein',
    labelKey: 'l3d.shape.klein',
    group: 'complex',
    params: [
      r('size', 'l3d.p.size', 0.1, 5, 1),
      i('segments', 'l3d.p.segments', 12, 128, 36),
    ],
  },

  // ---------------------------------------------------------------- 参数建模
  {
    type: 'rock',
    labelKey: 'l3d.shape.rock',
    group: 'model',
    params: [
      r('radius', 'l3d.p.radius', 0.05, 8, 1),
      r('roughness', 'l3d.p.roughness', 0, 0.9, 0.35),
      i('detail', 'l3d.p.detail', 1, 5, 3),
    ],
  },
  {
    type: 'terrain',
    labelKey: 'l3d.shape.terrain',
    group: 'model',
    params: [
      r('size', 'l3d.p.size', 0.5, 40, 8),
      r('height', 'l3d.p.height', 0, 10, 1.2),
      r('roughness', 'l3d.p.roughness', 0, 1, 0.5),
      i('segments', 'l3d.p.segments', 8, 128, 32),
    ],
  },
  {
    type: 'crystal',
    labelKey: 'l3d.shape.crystal',
    group: 'model',
    params: [
      i('count', 'l3d.p.count', 1, 24, 6),
      r('radius', 'l3d.p.radius', 0.02, 2, 0.22),
      r('height', 'l3d.p.height', 0.05, 8, 1.1),
      r('spread', 'l3d.p.spread', 0, 4, 0.6),
    ],
  },

  // ---------------------------------------------------------------- 轮廓挤出
  {
    type: 'extrude',
    labelKey: 'l3d.shape.extrude',
    group: 'outline',
    params: [
      r('depth', 'l3d.p.depth', 0.01, 4, 0.25),
      r('bevel', 'l3d.p.bevel', 0, 0.3, 0, 0.005),
      r('scale', 'l3d.p.size', 0.05, 20, 1),
      r('rotation', 'l3d.p.rotation', -180, 180, 0, 1),
    ],
  },
  {
    type: 'text3d',
    labelKey: 'l3d.shape.text3d',
    group: 'outline',
    params: [
      r('depth', 'l3d.p.depth', 0.01, 4, 0.2),
      r('bevel', 'l3d.p.bevel', 0, 0.3, 0, 0.005),
      r('scale', 'l3d.p.size', 0.05, 20, 1),
      r('rotation', 'l3d.p.rotation', -180, 180, 0, 1),
    ],
  },
];

const BY_TYPE = new Map<string, ShapeDef>(SHAPES.map((s) => [s.type, s]));

export function shapeDef(type: string): ShapeDef | undefined {
  return BY_TYPE.get(type);
}

export function isShapeType(type: string): type is ShapeType {
  return BY_TYPE.has(type);
}

export function defaultShapeParams(type: ShapeType): Record<string, number | string> {
  const def = BY_TYPE.get(type);
  const out: Record<string, number | string> = {};
  for (const p of def?.params ?? []) out[p.key] = p.default;
  return out;
}

/** 按目录补默认值 + 丢掉未知键（与 `algos` 的逐键 `?? default` 同一口径）。 */
export function mergeShapeParams(
  type: ShapeType,
  values: Record<string, number | string> | undefined,
): Record<string, number | string> {
  const def = BY_TYPE.get(type);
  const out: Record<string, number | string> = {};
  for (const p of def?.params ?? []) {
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

/** 形状签名：几何缓存的键（值都已经被 `mergeShapeParams` 规范化过）。 */
export function shapeSignature(type: string, params: Record<string, number | string>, seed: number): string {
  const def = BY_TYPE.get(type);
  let s = `${type}|${seed}`;
  for (const p of def?.params ?? []) s += `|${p.key}=${params[p.key]}`;
  return s;
}
