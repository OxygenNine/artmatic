/**
 * toolsets.mjs — 工具集：`tools/list` 只公布其中几组。
 *
 * ## 为什么要分组
 *
 * 全部描述符约 60 KB JSON（中英混排折 1.5–2 万 token），**每个客户端每次请求都
 * 要付**。其中排版占三十个、插件占十二个，剪片时几乎用不到 —— 默认不公布，要用时
 * 用 `artmatic_use_toolset` 挂上（MCP 的 `notifications/tools/list_changed`）。
 *
 * ## 公布 ≠ 权限
 *
 * 没公布的工具**照样能调**。网关不做「公布了才允许执行」的闸门：那会造出
 * 「模型从索引里读到名字 → 一调报未知工具」的假象，而这类失败看起来像工具坏了。
 * 公布表只决定上下文里有什么。
 *
 * ## 分类判据是名字前缀
 *
 * 不属于任何前缀的一律进 `core`，所以新增工具不用改这张表。要守的是划分本身：
 * `tests/unit/mcp-toolsets.test.ts` 断言每个工具恰好落在一组、且默认公布数在
 * 客户端的告警线（80）以下。
 */

import { TOOLS } from './tools.mjs';
import { toolAllowedInProfile, toolsetAllowedInProfile } from './profile.mjs';

export const TOOLSETS = {
  core: {
    label: '剪辑 / 渲染 / 导出 / 工程',
    prefix: null,
  },
  typography: {
    label: '排版编辑器',
    prefix: 'artmatic_typo_',
  },
  plugin: {
    label: '插件调试与安装',
    prefix: 'artmatic_plugin_',
  },
  /**
   * 3D 草稿（`layout3d`）。默认不公布：它是一整个建模子系统，剪片时用不到，
   * 而三个工具的 schema（尤其 `layout3d_edit` 的 op 枚举）会占掉上千 token。
   */
  layout3d: {
    label: '3D 草稿',
    prefix: 'artmatic_layout3d_',
  },
  /**
   * 感知层与配色资产：候选拼图 / 参数扫掠 / 分层对照 / 字体样张 / 配色方案拼图与
   * 色板 / Design Token 写入。默认不公布，按需挂上，避免每次请求都为看不到画面的任务白付这批 schema。
   */
  look: {
    label: '视觉与配色（拼图 / 字体 / 色板）',
    prefix: null,
    names: [
      'artmatic_variant_sheet',
      'artmatic_param_sweep',
      'artmatic_layer_sheet',
      'artmatic_font_sheet',
      'artmatic_palette_sheet',
      'artmatic_set_palette',
      'artmatic_save_palette',
      'artmatic_set_design_tokens',
      'artmatic_demo_search',
      'artmatic_demo_open',
      'artmatic_demo_close',
    ],
  },
};

/** 顺序即 `artmatic_toolsets` 与 `all` 的输出顺序。 */
export const TOOLSET_NAMES = Object.keys(TOOLSETS);

/** 某个 Profile 下可挂载的工具集（顺序稳定）。 */
export function toolsetsForProfile(profile = 'full') {
  return TOOLSET_NAMES.filter((name) => toolsetAllowedInProfile(name, profile));
}

/** 工具集自身的开关（`kind: 'meta'`）**永远公布**，否则第一句就没法开口问。 */
export const META_TOOL_NAMES = TOOLS.filter((t) => t.kind === 'meta').map((t) => t.name);

/** 某个工具属于哪一组。前缀都不匹配 = `core`。 */
export function toolsetOf(toolName) {
  for (const [name, def] of Object.entries(TOOLSETS)) {
    if (def.names && def.names.includes(toolName)) return name;
    if (def.prefix && toolName.startsWith(def.prefix)) return name;
  }
  return 'core';
}

/** 某一组里的工具名（不含 meta）；按 Profile 过滤被禁工具。 */
export function toolsInToolset(name, profile = 'full') {
  return TOOLS.filter(
    (t) => t.kind !== 'meta' && toolsetOf(t.name) === name && toolAllowedInProfile(t.name, profile),
  ).map((t) => t.name);
}

/**
 * 解析 `ARTMATIC_TOOLSET`：`core` / `core,typography` / `all`。空 = `core`。
 *
 * 不认识的名字**不阻断启动**（配置错不该让整个网关起不来），收集起来由调用方
 * 写进 stderr。
 */
export function parseToolsetSpec(raw, profile = 'full') {
  const names = String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (names.length === 0) return { active: ['core'], unknown: [] };
  const allowed = toolsetsForProfile(profile);
  if (names.includes('all')) return { active: [...allowed], unknown: [] };
  const active = [];
  const unknown = [];
  for (const n of names) {
    if (TOOLSETS[n] && toolsetAllowedInProfile(n, profile)) {
      if (!active.includes(n)) active.push(n);
    } else {
      unknown.push(n);
    }
  }
  return { active: active.length ? active : ['core'], unknown };
}

/** 当前该公布给客户端的工具名集合（meta 永远在内）。 */
export function advertisedNames(active, profile = 'full') {
  const out = new Set(META_TOOL_NAMES);
  for (const s of active) {
    if (!toolsetAllowedInProfile(s, profile)) continue;
    for (const n of toolsInToolset(s, profile)) out.add(n);
  }
  return out;
}
