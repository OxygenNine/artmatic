/**
 * def-aliases.ts — 「特效 / 生成器 / 转场」的**别名表**。
 *
 * 为什么需要：`defId` 是冻结的英文契约（`vhs` / `scene-ripple` / `CrossZoom`），
 * 而用户与模型说的是「辉光」「老电视」「淡入淡出」。控制平面只认 id，错一个字母
 * 就是 `not-found`；而**工程文件里已经写错的 id 在渲染层是静默的**（那一层不出
 * 画面，不报错）。所以两件事一起做：
 *
 * 1. **写入侧**：`resolveDefId()` 把别名折回 id（控制平面五个入口都先过它）；
 * 2. **发现侧**：能力清单里给出 `defAliases`（别名 → id），模型不必先猜一次。
 *
 * 别名有两个来源，缺一不可：
 *
 * - **显示名**（`nameKey` → `tr()`，如 `fx.glow` = 「辉光」）：中文名本来就是
 *   用户嘴里的那个词，自动派生，新增特效不必再登记；
 * - **手工同义词**（下面的 `EXTRA`）：显示名之外最常被说的那几种说法
 *   （「马赛克」→ `pixelate`、「虫洞」→ `tunnel`）。
 *
 * 三条纪律：
 * - **id 优先**：输入本身就是合法 id 时原样放行，别名永远不会劫持一个真 id；
 * - **歧义不进表**：同一个别名指向两个 id 时丢弃它（`tests/unit/agent-def-aliases.test.ts`
 *   还会把这件事变成红色 —— 静默取第一个正是最难查的那类错）；
 * - **未知输入原样返回**，让既有的 `not-found` + `validIds` 报错照旧触发。
 */

import { listEffects } from '../effects/registry';
import { getGenerator, listGenerators } from '../algos/registry';
import { listTransitions } from '../effects/transitions/registry';
import { TRANSITION_CATALOG } from '../effects/transitions/catalog-info';
import { resolveLabel } from '../i18n/label';
import { tr } from '../i18n/index.svelte';

export type DefKind = 'effect' | 'generator' | 'transition';

/**
 * 手工同义词：id → 说法（显示名之外的）。
 *
 * 数据住在语言表那一侧（`i18n/locales/zh-CN/aliases.ts`）：别名是**语言相关**
 * 的用户词汇，不是 def 的属性。键必须是真的 id（`tests/unit/agent-def-aliases.test.ts`
 * 逐个断言）；运行期对不存在的键**静默跳过** —— 插件被卸载之后它的同义词自然
 * 失效，在这里报错只会让「打开一个少装插件的工程」变成启动失败。
 */
import { DEF_SYNONYMS } from '../i18n/locales/zh-CN/aliases';

export { DEF_SYNONYMS };

/** 归一化：大小写、首尾空白、内部空白都不参与比较（「ASCII 滤镜」≡「ascii滤镜」）。 */
function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[\s\u3000]+/g, '');
}

/** 某一类 def 的显示名（解析不到的返回 null —— 插件被卸载之类的情况）。 */
function displayName(kind: DefKind, id: string): string | null {
  if (kind === 'effect') {
    const entry = listEffects().find((e) => e.id === id);
    return entry ? resolveLabel(entry.nameKey, tr) : null;
  }
  if (kind === 'generator') {
    const def = getGenerator(id);
    return def ? resolveLabel(def.nameKey, tr) : null;
  }
  const info = TRANSITION_CATALOG[id];
  return info ? resolveLabel(info.nameKey, tr) : null;
}

/** 现有 id 集合（id 本身永远优先，所以别名绝不会顶掉一个真 id）。 */
function knownIds(kind: DefKind): Set<string> {
  if (kind === 'effect') return new Set(listEffects().map((e) => e.id));
  if (kind === 'generator') return new Set(listGenerators().map((g) => g.id));
  return new Set(listTransitions().map((t) => t.id));
}

interface AliasIndex {
  /** 归一化别名 → id。歧义的别名不在里面。 */
  map: Map<string, string>;
  /** 展示用的「别名 → id」（保留原文，能力清单直接吐这份）。 */
  rows: Record<string, string>;
  /** 指向两个以上 id 的别名（守卫测试会读它并报红）。 */
  ambiguous: string[];
}

let cached: { key: string; index: Record<DefKind, AliasIndex> } | null = null;

function buildAll(): Record<DefKind, AliasIndex> {
  const effects = listEffects();
  const generators = listGenerators();
  const transitions = listTransitions();
  /*
   * 「谁先占住这个名字」是有讲究的：`archived` 的 three 版与它的 SDF 版同叫
   * 「黑洞」/「3D 隧道」，插件也能声明一个与内置同名的 def。**在用的、内置的
   * 优先**，归档 / 插件版同名时静默让位 —— 否则「黑洞」会变成歧义别名，
   * 用户写一个最普通的中文词却拿到 `not-found`。
   */
  const sets: Record<DefKind, { ids: string[]; secondary: Set<string> }> = {
    effect: {
      ids: effects.map((e) => e.id),
      secondary: new Set(effects.filter((e) => e.pluginId).map((e) => e.id)),
    },
    generator: {
      ids: generators.map((g) => g.id),
      secondary: new Set(generators.filter((g) => g.archived || g.pluginId).map((g) => g.id)),
    },
    transition: { ids: transitions.map((t) => t.id), secondary: new Set() },
  };
  const key = `${sets.effect.ids.join(',')}|${sets.generator.ids.join(',')}|${sets.transition.ids.join(',')}`;
  if (cached && cached.key === key) return cached.index;
  const index = {
    effect: buildOne('effect', sets.effect.ids, sets.effect.secondary),
    generator: buildOne('generator', sets.generator.ids, sets.generator.secondary),
    transition: buildOne('transition', sets.transition.ids, sets.transition.secondary),
  };
  cached = { key, index };
  return index;
}

function buildOne(kind: DefKind, ids: readonly string[], secondary: Set<string>): AliasIndex {
  const known = new Set(ids);
  const knownNorm = new Set(ids.map(norm));
  /** 归一化键 → 命中的原文 + 优先级（0 = 在用 / 内置）。 */
  const hits = new Map<string, { alias: string; ids: Set<string>; rank: number }>();
  const push = (alias: string, id: string) => {
    const k = norm(alias);
    if (!k || knownNorm.has(k)) return; // 别名撞上合法 id 时不必登记，id 优先会命中
    const rank = secondary.has(id) ? 1 : 0;
    const hit = hits.get(k);
    if (!hit) {
      hits.set(k, { alias, ids: new Set([id]), rank });
      return;
    }
    if (hit.ids.has(id)) return;
    if (rank < hit.rank) {
      // 优先级更高的来源顶掉先占的（例如插件版与内置同名）。
      hit.ids = new Set([id]);
      hit.rank = rank;
    } else if (rank === hit.rank) {
      hit.ids.add(id);
    }
    // rank > hit.rank：让位，不记歧义 —— 这是有意设计的丢弃。
  };

  for (const id of ids) {
    const name = displayName(kind, id);
    if (name) push(name, id);
  }
  for (const [id, extra] of Object.entries(DEF_SYNONYMS[kind])) {
    if (!known.has(id)) continue; // 插件卸载 / 改 id 之后这条同义词自然失效
    for (const alias of extra) push(alias, id);
  }

  const map = new Map<string, string>();
  const rows: Record<string, string> = {};
  const ambiguous: string[] = [];
  for (const [k, hit] of hits) {
    if (hit.ids.size > 1) {
      ambiguous.push(`${hit.alias} → ${[...hit.ids].join(' / ')}`);
      continue;
    }
    const id = [...hit.ids][0]!;
    map.set(k, id);
    rows[hit.alias] = id;
  }
  return { map, rows, ambiguous };
}

/**
 * 把用户 / 模型写的 `defId` 折回合法 id。
 *
 * 输入已经是合法 id（大小写完全一致）时原样返回；否则查别名表；查不到也原样
 * 返回 —— 调用方的 `not-found` 分支会照旧报错并列出 `validIds`。
 */
export function resolveDefId(kind: DefKind, input: string): string {
  const raw = input.trim();
  if (knownIds(kind).has(raw)) return raw;
  return buildAll()[kind].map.get(norm(raw)) ?? raw;
}

/** 能力清单里的三张别名表（别名 → id，原文键，便于模型与用户词对上）。 */
export function defAliasTables(): {
  effects: Record<string, string>;
  generators: Record<string, string>;
  transitions: Record<string, string>;
} {
  const all = buildAll();
  return {
    effects: { ...all.effect.rows },
    generators: { ...all.generator.rows },
    transitions: { ...all.transition.rows },
  };
}

/** 守卫测试用：指向多个 id 的别名（正常应为空）。 */
export function ambiguousAliases(): string[] {
  const all = buildAll();
  return [...all.effect.ambiguous, ...all.generator.ambiguous, ...all.transition.ambiguous];
}
