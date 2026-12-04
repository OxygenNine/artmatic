/**
 * anim-catalog.ts — 动画预设的**展示信息**：分组 + 图标（纯数据 + 纯函数）。
 *
 * 为什么不放进 `typography/animation.ts` 的 `ANIM_PRESETS`：那张表是**模型**
 * （预设 id → 时长 / 缓动 / 参数），会被渲染层、schema 迁移、agent 一起读；
 * 而分组名与示意图形是**界面**的事，改一个图标不该动模型。与特效目录
 * （`effects/catalog.ts` 而不是各 `defs/`）同一条理由。
 *
 * 图标本身按「进入 / 强调 / 退出」分在 `anim-icons/` 三个文件里，共用
 * `anim-icons/prims.ts` 那一套图元；这个文件只做**归组与汇总** —— 五十多个
 * 图标全堆在一个对象里的话，加一个「强调」动画也要动这份大家都在改的表。
 *
 * 图形语言：见 `anim-icons/prims.ts` 的文件头（圆角方形 + 运动提示）。
 */

import type { MessageKey } from '../../i18n/locales';
import { ANIM_PRESETS, type AnimPreset } from '../../typography/animation';
import type { AnimIconPrim } from './anim-icons/prims';
import { ENTER_ICONS } from './anim-icons/enter';
import { EMPHASIS_ICONS } from './anim-icons/emphasis';
import { EXIT_ICONS } from './anim-icons/exit';

export type { AnimIconPrim } from './anim-icons/prims';

/** 图库分组（顺序即渲染顺序）。 */
export type AnimGroupId = 'enter' | 'emphasis' | 'exit';

export const ANIM_GROUPS: { id: AnimGroupId; labelKey: MessageKey }[] = [
  { id: 'enter', labelKey: 'anim.groupEnter' },
  { id: 'emphasis', labelKey: 'anim.groupEmphasis' },
  { id: 'exit', labelKey: 'anim.groupExit' },
];

/**
 * 预设 → 分组。
 *
 * 顺序与 `ANIM_PRESETS`（`typography/animation.ts` 的 id 清单）一致：常驻条按
 * 那张表的顺序平铺，所以这里写乱的后果是「条里进入组后面又冒出个进入动画」。
 */
export const ANIM_PRESET_GROUP: Record<AnimPreset, AnimGroupId> = {
  /* ---- 进入 ---- */
  'fade-in': 'enter',
  'slide-in-left': 'enter',
  'slide-in-right': 'enter',
  'slide-in-up': 'enter',
  'slide-in-down': 'enter',
  'zoom-in': 'enter',
  'zoom-out': 'enter',
  pop: 'enter',
  'blur-in': 'enter',
  'flip-in-x': 'enter',
  'flip-in-y': 'enter',
  'swivel-in': 'enter',
  'stretch-in-x': 'enter',
  'stretch-in-y': 'enter',
  'sweep-in': 'enter',
  'sweep-in-right': 'enter',
  'sweep-in-up': 'enter',
  'sweep-in-down': 'enter',
  'iris-in': 'enter',
  'skew-in': 'enter',
  'skew-in-right': 'enter',
  'skew-in-up': 'enter',
  'skew-in-down': 'enter',
  'cut-in': 'enter',
  'bounce-in': 'enter',
  'drop-in': 'enter',
  'tracking-in': 'enter',
  'roll-in': 'enter',
  'roll-in-right': 'enter',

  /* ---- 强调 ---- */
  'fade-in-out': 'emphasis',
  pulse: 'emphasis',
  spin: 'emphasis',
  shake: 'emphasis',
  contract: 'emphasis',
  beat: 'emphasis',
  flash: 'emphasis',
  swing: 'emphasis',
  wobble: 'emphasis',
  jello: 'emphasis',
  float: 'emphasis',
  circulate: 'emphasis',
  swirl: 'emphasis',
  flip: 'emphasis',
  'hue-cycle': 'emphasis',
  'brightness-pulse': 'emphasis',
  glow: 'emphasis',
  'blur-pulse': 'emphasis',
  'tracking-out': 'emphasis',
  jitter: 'emphasis',
  squash: 'emphasis',
  hop: 'emphasis',

  /* ---- 退出 ---- */
  'fade-out': 'exit',
  'slide-out-left': 'exit',
  'slide-out-right': 'exit',
  'slide-out-up': 'exit',
  'slide-out-down': 'exit',
  'shrink-out': 'exit',
  'grow-out': 'exit',
  'flip-out-x': 'exit',
  'flip-out-y': 'exit',
  'sweep-out': 'exit',
  'sweep-out-right': 'exit',
  'sweep-out-up': 'exit',
  'sweep-out-down': 'exit',
  'iris-out': 'exit',
  'blur-out': 'exit',
  'roll-out': 'exit',
  'roll-out-left': 'exit',
  'cut-out': 'exit',
};

/**
 * 预设 → 图元列表（三个分组文件拼起来）。
 *
 * 类型故意是 `Record<string, …>` 而不是 `Record<AnimPreset, …>`：**缺一条不该
 * 让整个应用编译不过**（加预设的中间状态就是缺图标的），缺口由
 * `tests/unit/anim-catalog.test.ts` 点名报到具体 id 上。
 */
export const ANIM_PRESET_ICONS: Record<string, AnimIconPrim[]> = {
  ...ENTER_ICONS,
  ...EMPHASIS_ICONS,
  ...EXIT_ICONS,
};

/**
 * 某个预设的图标（未知 id 给空数组：卡片退化成只有名字，不抛错）。
 *
 * **方向变体继承族图标**：四个方向共用同一张示意图形，靠 hover 浮窗里的方向名
 * 区分。为每个方向各画一张图不是不行 —— 但「方向」本身已经由按钮文字说清楚了，
 * 再画四张几乎一样的图只会让 30px 的卡片更难认。
 */
export function animIconOf(preset: string): AnimIconPrim[] {
  const direct = ANIM_PRESET_ICONS[preset];
  if (direct) return direct;
  const fam = animFamilyOf(preset);
  if (!fam) return [];
  for (const v of fam.variants) {
    const icon = ANIM_PRESET_ICONS[v.id];
    if (icon) return icon;
  }
  return [];
}

/* ------------------------------------------------------------ 方向族 */

/**
 * 一个「方向族」：**同一个动画的几种方向**。
 *
 * 展示层按族渲染卡片：卡片本身是族里第一个变体，hover 时弹出其余方向。
 * 之前每个方向都是一张并列的卡，四个滑入把动画条占掉了三页的一大截 ——
 * 而用户在挑的时候想的是「滑入」，不是「从左边还是右边」。
 */
export type AnimDir = 'left' | 'right' | 'up' | 'down' | 'x' | 'y';

export interface AnimFamily {
  /** 族 id（不是预设 id；单成员族的 key 就是那个预设 id）。 */
  key: string;
  /** 卡片上的名字（族名，例如「滑入」）。 */
  labelKey: MessageKey;
  /** 变体，顺序即浮窗里的按钮顺序。`dir` 为 null = 单成员族（没有方向）。 */
  variants: { id: AnimPreset; dir: AnimDir | null }[];
}

interface FamilySpec {
  key: string;
  labelKey: MessageKey;
  variants: readonly (readonly [AnimPreset, AnimDir])[];
}

/** 方向族表。**只登记有方向的**，其余预设自动成为单成员族（顺序按 ANIM_PRESETS）。 */
const FAMILY_SPECS: readonly FamilySpec[] = [
  {
    key: 'slide-in',
    labelKey: 'anim.family.slideIn',
    variants: [
      ['slide-in-left', 'left'],
      ['slide-in-right', 'right'],
      ['slide-in-up', 'up'],
      ['slide-in-down', 'down'],
    ],
  },
  {
    key: 'slide-out',
    labelKey: 'anim.family.slideOut',
    variants: [
      ['slide-out-left', 'left'],
      ['slide-out-right', 'right'],
      ['slide-out-up', 'up'],
      ['slide-out-down', 'down'],
    ],
  },
  {
    key: 'sweep-in',
    labelKey: 'anim.family.sweepIn',
    variants: [
      ['sweep-in', 'left'],
      ['sweep-in-right', 'right'],
      ['sweep-in-up', 'up'],
      ['sweep-in-down', 'down'],
    ],
  },
  {
    key: 'sweep-out',
    labelKey: 'anim.family.sweepOut',
    variants: [
      ['sweep-out', 'left'],
      ['sweep-out-right', 'right'],
      ['sweep-out-up', 'up'],
      ['sweep-out-down', 'down'],
    ],
  },
  {
    key: 'skew-in',
    labelKey: 'anim.family.skewIn',
    variants: [
      ['skew-in', 'left'],
      ['skew-in-right', 'right'],
      ['skew-in-up', 'up'],
      ['skew-in-down', 'down'],
    ],
  },
  {
    key: 'flip-in',
    labelKey: 'anim.family.flipIn',
    variants: [
      ['flip-in-x', 'x'],
      ['flip-in-y', 'y'],
    ],
  },
  {
    key: 'flip-out',
    labelKey: 'anim.family.flipOut',
    variants: [
      ['flip-out-x', 'x'],
      ['flip-out-y', 'y'],
    ],
  },
  {
    key: 'stretch-in',
    labelKey: 'anim.family.stretchIn',
    variants: [
      ['stretch-in-x', 'x'],
      ['stretch-in-y', 'y'],
    ],
  },
  {
    key: 'roll-in',
    labelKey: 'anim.family.rollIn',
    variants: [
      ['roll-in', 'left'],
      ['roll-in-right', 'right'],
    ],
  },
  {
    key: 'roll-out',
    labelKey: 'anim.family.rollOut',
    variants: [
      ['roll-out', 'right'],
      ['roll-out-left', 'left'],
    ],
  },
];

const SPEC_BY_ID = new Map<string, { spec: FamilySpec; dir: AnimDir }>();
for (const spec of FAMILY_SPECS) {
  for (const [id, dir] of spec.variants) SPEC_BY_ID.set(id, { spec, dir });
}

/** 全部族，按 `ANIM_PRESETS` 里第一次出现的顺序（= 与既有卡片顺序一致）。 */
export const ANIM_FAMILIES: readonly AnimFamily[] = (() => {
  const out: AnimFamily[] = [];
  const byKey = new Map<string, AnimFamily>();
  for (const p of ANIM_PRESETS) {
    const known = SPEC_BY_ID.get(p.id);
    const key = known?.spec.key ?? p.id;
    let fam = byKey.get(key);
    if (!fam) {
      fam = {
        key,
        labelKey: known?.spec.labelKey ?? p.labelKey,
        variants: [],
      };
      byKey.set(key, fam);
      out.push(fam);
    }
    fam.variants.push({ id: p.id, dir: known?.dir ?? null });
  }
  return out;
})();

const FAMILY_BY_ID = new Map<string, AnimFamily>();
for (const fam of ANIM_FAMILIES) for (const v of fam.variants) FAMILY_BY_ID.set(v.id, fam);

/** 某个预设所属的方向族（未知 id 返回 null）。 */
export function animFamilyOf(preset: string): AnimFamily | null {
  return FAMILY_BY_ID.get(preset as AnimPreset) ?? null;
}

const DIR_LABELS: Record<AnimDir, MessageKey> = {
  left: 'anim.dir.left',
  right: 'anim.dir.right',
  up: 'anim.dir.up',
  down: 'anim.dir.down',
  x: 'anim.dir.x',
  y: 'anim.dir.y',
};

/** 方向名（浮窗按钮上的字）。 */
export function animDirLabel(dir: AnimDir): MessageKey {
  return DIR_LABELS[dir];
}

/** 某个预设的分组（未知 id 归到「进入」，图库的孤儿条目不会消失）。 */
export function animGroupOf(preset: string): AnimGroupId {
  return ANIM_PRESET_GROUP[preset as AnimPreset] ?? 'enter';
}
