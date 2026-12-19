/**
 * three/controls.ts — 操控页的纯逻辑：分组、驱动判断、拖拽映射。
 *
 * 协议与归一化在 `code.ts`；这里只放「拿到已归一化的参数表与控件表之后」的
 * 纯计算，方便单测，也避免 UI 组件里散落换算公式。
 */

import type {
  ThreeControlDef,
  ThreeControlDrag,
  ThreeParamDef,
} from './code';

/** 片段上带曲线 / 调制的那一小部分（`SourceClip` 天然满足）。 */
export interface ThreeDriveHost {
  curves?: Record<string, unknown>;
  mods?: Record<string, unknown[]>;
}

/** 这个参数是否被曲线或调制器驱动（驱动中的参数在操控页禁止手拖）。 */
export function isThreeParamDriven(host: ThreeDriveHost | null | undefined, key: string): boolean {
  if (!host) return false;
  if (host.curves && host.curves[key]) return true;
  const slots = host.mods?.[key];
  return Array.isArray(slots) && slots.length > 0;
}

/** 当前片段上所有被驱动的参数键。 */
export function drivenThreeKeys(host: ThreeDriveHost | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!host) return out;
  for (const key of Object.keys(host.curves ?? {})) {
    if (host.curves?.[key]) out.add(key);
  }
  for (const [key, slots] of Object.entries(host.mods ?? {})) {
    if (Array.isArray(slots) && slots.length > 0) out.add(key);
  }
  return out;
}

export interface ThreeParamGroup {
  /** 分组名；空串 = 默认组（未声明 `group` 的参数）。 */
  id: string;
  params: ThreeParamDef[];
}

/** 按声明顺序分组：组的顺序 = 该组第一个参数出现的顺序。 */
export function groupThreeParams(defs: readonly ThreeParamDef[]): ThreeParamGroup[] {
  const out: ThreeParamGroup[] = [];
  const byId = new Map<string, ThreeParamGroup>();
  for (const d of defs) {
    const id = d.group ?? '';
    let g = byId.get(id);
    if (!g) {
      g = { id, params: [] };
      byId.set(id, g);
      out.push(g);
    }
    g.params.push(d);
  }
  return out;
}

export type ThreeControlHandle = 'move' | 'resize';

export interface ThreeControlCapability {
  /** 至少有一根可用的平移轴（x / y 绑定且未被驱动）。 */
  move: boolean;
  /** 至少有一根可用的缩放宽高轴（w / h 绑定且未被驱动）。 */
  resize: boolean;
  /** 绑定了但被曲线 / 调制驱动的键（只列一次）。 */
  locked: string[];
}

function boundDef(
  control: ThreeControlDef,
  defs: readonly ThreeParamDef[],
  axis: keyof ThreeControlDrag,
): ThreeParamDef | null {
  const key = control.drag?.[axis];
  if (!key) return null;
  const def = defs.find((d) => d.key === key);
  if (!def || def.type !== 'range' || def.rebuild) return null;
  return def;
}

/** 一条控件当前能拖什么、什么被锁住。 */
export function controlCapability(
  control: ThreeControlDef,
  defs: readonly ThreeParamDef[],
  driven: ReadonlySet<string>,
): ThreeControlCapability {
  let move = false;
  let resize = false;
  const locked: string[] = [];
  for (const axis of ['x', 'y', 'w', 'h'] as const) {
    const def = boundDef(control, defs, axis);
    if (!def) continue;
    if (driven.has(def.key)) {
      if (!locked.includes(def.key)) locked.push(def.key);
      continue;
    }
    if (axis === 'x' || axis === 'y') move = true;
    else resize = true;
  }
  return { move, resize, locked };
}

export interface ThreeControlDragInput {
  control: ThreeControlDef;
  defs: readonly ThreeParamDef[];
  /** 手势开始时 `source.params` 的快照（不随拖动变化，避免累计漂移）。 */
  startValues: Record<string, number | string>;
  driven: ReadonlySet<string>;
  handle: ThreeControlHandle;
  /** 归一化位移（画面宽度 / 高度的比例）。 */
  dx: number;
  dy: number;
}

export interface ThreeControlDragResult {
  /** 要写进 `source.params` 的键值（已夹到参数区间）。 */
  patch: Record<string, number>;
  /** 被驱动而拒绝手拖的键。 */
  locked: string[];
}

/**
 * 把一次指针位移换算成参数值补丁。
 *
 * move 用 x / y 轴绑定，resize 用 w / h 轴绑定；位移乘该参数的 `max - min`
 * 跨度后加到手势开始时的基值上，再夹回 `[min, max]`。
 */
export function dragThreeControl(input: ThreeControlDragInput): ThreeControlDragResult {
  const { control, defs, startValues, driven, handle, dx, dy } = input;
  const axes: readonly (readonly [keyof ThreeControlDrag, number])[] =
    handle === 'move'
      ? [
          ['x', dx],
          ['y', dy],
        ]
      : [
          ['w', dx],
          ['h', dy],
        ];
  const patch: Record<string, number> = {};
  const locked: string[] = [];
  for (const [axis, delta] of axes) {
    const def = boundDef(control, defs, axis);
    if (!def) continue;
    if (driven.has(def.key)) {
      if (!locked.includes(def.key)) locked.push(def.key);
      continue;
    }
    if (!Number.isFinite(delta) || delta === 0) continue;
    const min = def.min ?? 0;
    const max = def.max ?? 1;
    const rawStart = Number(startValues[def.key] ?? def.defaultValue);
    const start = Number.isFinite(rawStart) ? rawStart : Number(def.defaultValue);
    const next = Math.min(max, Math.max(min, start + delta * (max - min)));
    if (Number.isFinite(next) && next !== start) patch[def.key] = next;
  }
  return { patch, locked };
}
