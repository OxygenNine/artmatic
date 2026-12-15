/**
 * font-inventory.ts — 字体三档清单（内置 / 平台预装 / 用户自装）与角色推荐。
 *
 * 纯函数、JSON 安全：给 `get_typography_capabilities().fonts` 与 `font_sheet`
 * 共用同一套分类，别在控制平面里另写一份（两份会漂）。
 *
 * ## 「用户自装」怎么判
 *
 * Local Font Access 只给「本机有哪些族」，不给来源。判定只能是**集合差**：
 * 不在 `system-fonts.ts` 的 OS 预装目录（含本地化别名）里的族 → 归到 tier C。
 * 因此它是启发式而不是事实：
 *  - 随其他软件（Office / Adobe / 设计工具）带进来的字体也会落进 tier C；
 *  - 与系统字体同名的「更新版 / 用户替换」无法识别（只比族名）。
 * 证据写进 `local.note`，同时类别与 CJK 覆盖都只是**按族名猜**，落地前用
 * `font_sheet({ families })` 看真样张。
 */

import { DEFAULT_FONT_FAMILY } from './document';
import { BUILTIN_FONTS } from './font-registry';
import type { LocalFontProfile, LocalFontsSnapshot } from './local-fonts';
import {
  BUILTIN_FONT_DEFS,
  fontRoleRecommendations,
  preinstalledFontNames,
  systemFontDefs,
  type FontOs,
  type FontRecommendRole,
  type FontRole,
  type FontScript,
} from './system-fonts';

export type FontTier = 'builtin' | 'platform' | 'user';

export interface FontInventoryEntry {
  family: string;
  tier: FontTier;
  role: FontRole;
  scripts: FontScript[];
  /** 给模型读的性格与适用场景（本地字体是按族名猜的，带 caveat）。 */
  description: string;
  /** true = 随软件分发、任何机器上都能渲染； false = 只在这台机器上有。 */
  portable: boolean;
  weights?: number[];
  aliases?: string[];
}

export interface FontInventory {
  default: string;
  note: string;
  builtin: FontInventoryEntry[];
  platform: {
    os: FontOs;
    /** 至少有一个平台族真的能渲染。 */
    available: boolean;
    families: FontInventoryEntry[];
  };
  local: {
    supported: boolean;
    enumerated: boolean;
    userInstalled: FontInventoryEntry[];
    preinstalledCount: number;
    note: string;
  };
  recommended: Record<FontRecommendRole, string[]>;
  howToCheck: string;
}

export interface FontInventoryInput {
  os: FontOs;
  /** 平台族校验器（浏览器里传 `familyRenders`）；省略 = 不校验。 */
  renderable?: (family: string) => boolean;
  /** Local Font Access 的状态（由 UI 注入）。 */
  local?: LocalFontsSnapshot | null;
}

/** 族名归一化：大小写 / 引号 / 连续空白。只用于匹配，不用于展示。 */
export function fontFamilyKey(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ');
}

const CJK_NAME_RE =
  /[\u3400-\u9fff]|\b(?:sc|tc|hk|cn|cjk|jp|kr)\b|yahei|jhenghei|dengxian|simsun|simhei|kaiti|fangsong|pingfang|hiragino|heiti|songti|mincho|meiryo|malgun|sarasa|source han|wenquanyi|harmonyos|alibaba puhuiti|smiley sans|zcool|yu\s*gothic|ms\s*gothic|(?:hei|song|kai|fang|ming)\b/i;

const MONO_NAME_RE =
  /mono|code|courier|consolas|menlo|monaco|terminal|console|fixed|iosevka|hack|fira\s*code|cascadia|source code|jetbrains/i;

const DISPLAY_NAME_RE =
  /display|headline|poster|deco|black|heavy|script|hand|brush|comic|impact|logo|banner|title|pixel|outfit|futura|didot|rockwell|optima|stencil|neue haas|bebas|oswald|anton/i;

/** 从族名猜角色与语言覆盖（tier C 自动描述的唯一来源）。 */
export function inferFontTraits(family: string): { role: FontRole; scripts: FontScript[] } {
  const s = String(family ?? '');
  const role: FontRole = MONO_NAME_RE.test(s) ? 'mono' : DISPLAY_NAME_RE.test(s) ? 'display' : 'text';
  const scripts: FontScript[] = CJK_NAME_RE.test(s) ? ['cjk', 'latin'] : ['latin'];
  return { role, scripts };
}

/** 平台预装族名集合（归一化后的 key）。 */
export function preinstalledKeySet(os: FontOs): Set<string> {
  return new Set(preinstalledFontNames(os).map(fontFamilyKey));
}

export interface LocalFontClassification {
  preinstalled: string[];
  userInstalled: string[];
}

/** 把本机枚举到的族名分成「系统预装」与「用户自装」（按族名集合差）。 */
export function classifyLocalFamilies(families: readonly string[], os: FontOs): LocalFontClassification {
  const known = preinstalledKeySet(os);
  const preinstalled: string[] = [];
  const userInstalled: string[] = [];
  const seen = new Set<string>();
  for (const raw of families) {
    const family = String(raw ?? '').trim();
    const key = fontFamilyKey(family);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (known.has(key)) preinstalled.push(family);
    else userInstalled.push(family);
  }
  return { preinstalled, userInstalled };
}

function osLabel(os: FontOs): string {
  return os === 'windows' ? 'Windows' : os === 'macos' ? 'macOS' : 'the current OS';
}

function localEntry(
  family: string,
  profile: LocalFontProfile | undefined,
): FontInventoryEntry {
  const traits = inferFontTraits(family);
  const weights = profile?.weights?.length ? profile.weights : undefined;
  const weightText = weights ? `; recorded weights: ${weights.join(', ')}` : '';
  const italicText = profile?.italic ? '; italic present' : '';
  return {
    family,
    tier: 'user',
    role: traits.role,
    scripts: traits.scripts,
    description:
      `Locally installed (not in the OS preinstalled catalog); category and script coverage guessed from ` +
      `the family name: ${traits.role}, ${traits.scripts.join('+')}${weightText}${italicText}. ` +
      `Render it with font_sheet before relying on it; it does not exist on other machines.`,
    portable: false,
    ...(weights ? { weights } : {}),
  };
}

/**
 * 组装三档字体清单。
 *
 * `renderable` 只作用于平台档：没装的平台字体不会出现在能力清单里（模型不该
 * 看到「本机有」但画面上回落成别的字体）。内置档永远在（随包分发）。
 */
export function buildFontInventory(input: FontInventoryInput): FontInventory {
  const { os } = input;
  const weightsByFamily = new Map<string, number[]>();
  for (const f of BUILTIN_FONTS) {
    const key = fontFamilyKey(f.family);
    const list = weightsByFamily.get(key) ?? [];
    if (!list.includes(f.weight)) list.push(f.weight);
    weightsByFamily.set(key, list);
  }
  const builtin: FontInventoryEntry[] = BUILTIN_FONT_DEFS.map((d) => {
    const weights = weightsByFamily.get(fontFamilyKey(d.family));
    return {
      family: d.family,
      tier: 'builtin',
      role: d.role,
      scripts: [...d.scripts],
      description: d.description,
      portable: true,
      ...(weights?.length ? { weights: [...weights].sort((a, b) => a - b) } : {}),
    };
  });

  const canRender = input.renderable ?? (() => true);
  const platformDefs = systemFontDefs(os).filter((d) => canRender(d.family));
  const platform: FontInventory['platform'] = {
    os,
    available: platformDefs.length > 0,
    families: platformDefs.map((d) => ({
      family: d.family,
      tier: 'platform',
      role: d.role,
      scripts: [...d.scripts],
      description: d.description,
      portable: false,
      ...(d.aliases?.length ? { aliases: [...d.aliases] } : {}),
    })),
  };

  const snapshot = input.local ?? null;
  const supported = snapshot?.supported ?? false;
  const enumerated = snapshot?.enumerated ?? false;
  let userInstalled: FontInventoryEntry[] = [];
  let preinstalledCount = 0;
  let localNote: string;
  if (!enumerated) {
    localNote = supported
      ? 'Local fonts have not been enumerated in this session. The user can load them once from the font ' +
        'menu ("Load local fonts"); ask the user to do so before assuming no local font exists.'
      : 'This host has no Local Font Access (Chromium desktop only). Only builtin and verifiable platform ' +
        'fonts are listed.';
  } else {
    const families = snapshot?.families ?? [];
    const cls = classifyLocalFamilies(families, os);
    preinstalledCount = cls.preinstalled.length;
    const profiles = new Map<string, LocalFontProfile>();
    for (const p of snapshot?.profiles ?? []) profiles.set(fontFamilyKey(p.family), p);
    // 内置族已在 tier A 出现 —— 本机也装了 Inter 不再重复列进「用户自装」。
    const builtinKeys = new Set(builtin.map((e) => fontFamilyKey(e.family)));
    userInstalled = cls.userInstalled
      .filter((f) => !builtinKeys.has(fontFamilyKey(f)))
      .map((f) => localEntry(f, profiles.get(fontFamilyKey(f))));
    localNote =
      `userInstalled = families enumerated by Local Font Access that are NOT in the known ${osLabel(os)} ` +
      `preinstalled catalog (${preinstalledCount} matched preinstalled). Fonts bundled with other apps also ` +
      'land here, and role / script coverage are guesses from the family name — render with font_sheet ' +
      'before relying on them. They exist only on this machine.';
  }

  const available = new Map<string, string>();
  for (const e of [...builtin, ...platform.families]) available.set(fontFamilyKey(e.family), e.family);
  const recs = fontRoleRecommendations(os);
  const recommended = Object.fromEntries(
    (Object.keys(recs) as FontRecommendRole[]).map((role) => [
      role,
      recs[role].map((f) => available.get(fontFamilyKey(f))).filter((x): x is string => Boolean(x)),
    ]),
  ) as Record<FontRecommendRole, string[]>;

  return {
    default: DEFAULT_FONT_FAMILY,
    note:
      'Font tiers: builtin ships with Artmatic and renders on every machine; platform fonts are OS-gated and ' +
      'listed only when they actually render here; local.userInstalled comes from Local Font Access on this ' +
      'machine. Platform and local fonts are NOT portable — a project using them falls back to another face ' +
      'on other machines. Prefer builtin for deliverables that will be shared, or declare the font ' +
      'dependency in the project note.',
    builtin,
    platform,
    local: { supported, enumerated, userInstalled, preinstalledCount, note: localNote },
    recommended,
    howToCheck:
      'Never assume a family exists: typo_measure reports fontResolved (false = declared family is missing ' +
      'and the text is being measured in a fallback face) and summary.unresolvedFonts; font_sheet({ families }) ' +
      'draws explicit candidates (missing ones are reported, not silently substituted); font_sheet({ scope: ' +
      "'user' }) pages user-installed fonts and scope 'builtin' the four bundled ones.",
  };
}
