/**
 * profile.ts — 会话级 Agent Profile（完整 / 极简）。
 *
 * Profile 不是「少给几个工具」的开关，而是**整条会话的能力面**：
 * 工具公布、执行入口、子代理、MCP 网关与能力清单都按同一份规则收窄。
 *
 * 极简模式（minimal）只保留 three 片段一条创作路径：特效 / 转场 / 合成、
 * 观察与评估、过程协作照常；排版编辑器、生成器、3D 草稿关闭。插件仍可创建
 * 与挂载，但清单里只允许 effects 与 three，generators 与 typography 被拒绝。
 *
 * 纯数据 + 纯函数，不依赖运行期实例，可单测。
 */

import type { Capabilities } from './types';
import type { AgentMode } from './mode';
import type { ToolsetId } from './toolsets';

export type AgentProfileId = 'full' | 'minimal';
export const AGENT_PROFILE_IDS: readonly AgentProfileId[] = ['full', 'minimal'];

/** 界面上的三态：自动跟随 Wish/Edit，或强制开启 / 关闭。 */
export type ProfileChoice = 'auto' | AgentProfileId;
export const PROFILE_CHOICES: readonly ProfileChoice[] = ['auto', 'full', 'minimal'];

export function isAgentProfile(value: unknown): value is AgentProfileId {
  return value === 'full' || value === 'minimal';
}

export function isProfileChoice(value: unknown): value is ProfileChoice {
  return value === 'auto' || value === 'full' || value === 'minimal';
}

/** 三态 + 自主度 → 生效的 Profile：Wish 默认极简，Edit 默认完整。 */
export function resolveProfile(choice: ProfileChoice, mode: AgentMode): AgentProfileId {
  if (choice === 'auto') return mode === 'wish' ? 'minimal' : 'full';
  return choice;
}

/** 三态切换顺序：auto → minimal → full → auto。 */
export function nextProfileChoice(choice: ProfileChoice): ProfileChoice {
  if (choice === 'auto') return 'minimal';
  if (choice === 'minimal') return 'full';
  return 'auto';
}

/* ------------------------------------------------------------ 工具规则 */

export const ALL_ADD_CLIP_KINDS = [
  'algo',
  'solid',
  'image',
  'video',
  'text',
  'subtitle',
  'three',
  'layout',
] as const;
export type AddClipKind = (typeof ALL_ADD_CLIP_KINDS)[number];

/** 极简模式 `add_clip` 允许新建的源类型。 */
export const MINIMAL_ADD_CLIP_KINDS: readonly AddClipKind[] = ['three', 'solid', 'image', 'video'];

/** 生成器相关：换生成器、把素材采样成生成器图案。 */
const MINIMAL_FORBIDDEN_TOOLS = new Set(['set_generator', 'seed_pattern_from_asset']);

/** 排版与 3D 草稿的整组工具（含只读能力查询）。 */
const MINIMAL_FORBIDDEN_PREFIXES = ['typo_', 'layout3d_', 'get_typography_'];

export function toolAllowedInProfile(name: string, profile: AgentProfileId): boolean {
  if (profile === 'full') return true;
  if (MINIMAL_FORBIDDEN_TOOLS.has(name)) return false;
  return !MINIMAL_FORBIDDEN_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export function filterToolsForProfile<T extends { name: string }>(
  tools: readonly T[],
  profile: AgentProfileId,
): T[] {
  if (profile === 'full') return [...tools];
  return tools.filter((t) => toolAllowedInProfile(t.name, profile));
}

export const ALL_TOOLSETS: readonly ToolsetId[] = ['core', 'typography', 'plugin', 'layout3d', 'look'];

/** 极简模式下可挂载的工具集：插件保留（用户可创建与挂载插件），排版与 3D 草稿关闭。 */
export const MINIMAL_TOOLSETS: readonly ToolsetId[] = ['core', 'plugin', 'look'];

export function allowedToolsetsForProfile(profile: AgentProfileId): readonly ToolsetId[] {
  return profile === 'full' ? ALL_TOOLSETS : MINIMAL_TOOLSETS;
}

export function toolsetAllowedInProfile(id: ToolsetId, profile: AgentProfileId): boolean {
  return profile === 'full' || (MINIMAL_TOOLSETS as readonly ToolsetId[]).includes(id);
}

export function addClipKindsForProfile(profile: AgentProfileId): readonly AddClipKind[] {
  return profile === 'full' ? ALL_ADD_CLIP_KINDS : MINIMAL_ADD_CLIP_KINDS;
}

export function addClipKindAllowed(kind: string, profile: AgentProfileId): boolean {
  return (addClipKindsForProfile(profile) as readonly string[]).includes(kind);
}

/**
 * 极简模式下**已有片段的专用内容不可改**：这些源类型的参数/字幕/文档/草稿
 * 仍然照常渲染，但不再开放写入。three / solid 不受限。
 */
export function isFrozenSourceType(type: string, profile: AgentProfileId): boolean {
  if (profile !== 'minimal') return false;
  return type === 'algo' || type === 'subtitle' || type === 'text' || type === 'layout';
}

/** 冻结片段上仍允许的通用曲线键（片段几何与不透明度）。 */
export function frozenClipCurveKeyAllowed(key: string): boolean {
  return key === 'opacity' || key.startsWith('transform.');
}

/* --------------------------------------------------------- 插件清单规则 */

/** 插件清单里实际声明了的块（由静态检查给出）。 */
export interface PluginBlockUsage {
  effects?: boolean;
  generators?: boolean;
  three?: boolean;
  typography?: boolean;
}

export interface PluginBlockViolation {
  generators: boolean;
  typography: boolean;
}

/** 极简模式拒绝的插件块；null = 这份清单可用。 */
export function pluginBlockViolation(
  usage: PluginBlockUsage | undefined,
  profile: AgentProfileId,
): PluginBlockViolation | null {
  if (profile !== 'minimal' || !usage) return null;
  const generators = usage.generators === true;
  const typography = usage.typography === true;
  return generators || typography ? { generators, typography } : null;
}

/* ------------------------------------------------------------ 提示词片段 */

/**
 * Profile 附加提示词（英文，拼在系统提示末尾）。
 * 系统提示仍按整会话常量处理：Profile 是会话级配置，只在切换时整体替换。
 */
export const PROFILE_PROMPT_MINIMAL = `# Session profile: minimal (three-only)

This session runs in the MINIMAL profile. Where the base instructions above mention
typography, generators, the 3D sketch subsystem (layout3d) or plugin generator / typography
authoring, treat those parts as unavailable: their tools are not offered and direct calls are
refused.

## Default creation path
- Build the picture as three clips: \`add_clip({ kind: 'three', ... })\` + \`set_three_code\`.
  The full contract and a runnable example are in \`get_capabilities().features.three\`.
  Keep human-facing knobs in \`params()\` and write them with
  \`set_params({ clipId, target: 'source', params })\`.
- Composite with effects, effect clips, transitions, tracks, curves, modulators, palette and
  design tokens. Observation (\`render_frame\`, \`render_sequence\`, \`frame_signature\`,
  \`variant_sheet\`, \`param_sweep\`, \`layer_sheet\`, \`ui_screenshot\`), music analysis and export
  work as usual.
- Plugins remain available: create, try and install them with \`plugin_*\`. In this profile a
  plugin may only declare \`effects\` and \`three\` programs; \`generators\` (including SDF
  generators) and \`typography\` blocks are rejected.

## Boundaries
- Typography tools (\`typo_*\`, \`get_typography_*\`) and \`layout3d_*\` are unavailable.
- \`add_clip\` accepts only: \`three\`, \`solid\`, \`image\`, \`video\`.
- Existing text / subtitle / algo / layout clips still render and keep generic clip operations
  (move, resize, fade, blend, opacity, binding effects), but their specialised content cannot be
  created or edited: no generator swaps, no subtitle or generator parameter writes.
- The demo library is read-only study material. \`demo_open\` returns a \`reading\` list
  (single-variable study, bad cases, monochrome as a control variable) — use it instead of
  depending on the create-mv skill.`;

export function profilePrompt(profile: AgentProfileId): string {
  return profile === 'minimal' ? PROFILE_PROMPT_MINIMAL : '';
}

/** 在基础系统提示末尾拼上 Profile 提示词（full 原样返回）。 */
export function withProfilePrompt(base: string, profile: AgentProfileId): string {
  const extra = profilePrompt(profile);
  return extra ? `${base}\n\n${extra}` : base;
}

/* ------------------------------------------------------------ 能力清单裁剪 */

/**
 * 能力清单按 Profile 裁剪（纯函数，不修改入参）。
 *
 * 极简模式：
 * - 清空 `generators` / `defAliases`，隐藏 `layout3d`，收窄 `sourceTypes`；
 * - 去掉 subtitle / particles / fluid / issues / modulation 说明段（表达式词表走
 *   `list_modulators`、批注走工具描述），把 `features.three` 放在最前；
 * - `palette` 只留 id / name / builtin（详情走 `palette_sheet`），`demos` 只留索引
 *   字段（说明与解读方法走 `demo_search` / `demo_open`）；
 * - 整份清单必须落在工具结果 20k 上限内（否则会被 `clip` 从中间剪成非法 JSON）。
 */
export function applyProfileToCapabilities(caps: Capabilities, profile: AgentProfileId): Capabilities {
  if (profile === 'full') return caps;
  const {
    subtitle: _subtitle,
    particles: _particles,
    fluid: _fluid,
    issues: _issues,
    modulation: _modulation,
    three: threeFeature,
    ...restFeatures
  } = caps.features;
  const features = { three: threeFeature, ...restFeatures } as unknown as Capabilities['features'];
  const palette = caps.palette
    ? {
        roles: caps.palette.roles,
        roleSlots: caps.palette.roleSlots,
        current: caps.palette.current,
        themes: caps.palette.themes.map((t) => ({
          id: t.id,
          name: t.name,
          builtin: t.builtin,
        })),
      }
    : undefined;
  const demos = caps.demos
    ? caps.demos.map((d) => ({
        id: d.id,
        title: d.title,
        when: d.when,
        mood: d.mood,
        tags: d.tags,
        ...(d.palette ? { palette: d.palette } : {}),
        coverT: d.coverT,
        kind: d.kind,
      }))
    : undefined;
  const ordered = {
    profile: 'minimal',
    features,
    generators: [],
    effects: caps.effects,
    transitions: caps.transitions,
    intents: {
      effects: caps.intents.effects,
      transitions: caps.intents.transitions,
      generators: [],
    },
    blendModes: caps.blendModes,
    fits: caps.fits,
    curveModes: caps.curveModes,
    sourceTypes: [...MINIMAL_ADD_CLIP_KINDS],
    defAliases: { effects: {}, generators: {}, transitions: {} },
    ...(caps.plugins ? { plugins: caps.plugins } : {}),
    ...(demos ? { demos } : {}),
    ...(palette ? { palette } : {}),
  };
  return ordered as unknown as Capabilities;
}
