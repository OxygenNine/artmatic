/**
 * manifest.ts — 插件清单的**契约与校验**。
 *
 * 一个插件就是一个 ESM 文件，导出一个 `plugin` 对象：
 *
 * ```js
 * // my-plugin.js —— 放进 <工程目录>/plugins/
 * export const plugin = {
 *   format: 'artmatic-plugin',
 *   apiVersion: 3,
 *   id: 'my-plugin',              // [a-z0-9][a-z0-9._-]*，长度 ≤ 64
 *   name: '我的插件',
 *   author: '…', version: '1.0.0', license: 'MIT',
 *   effects: [
 *     {
 *       id: 'scanline',           // 对外 id = 'my-plugin/scanline'
 *       name: '扫描线',
 *       desc: '一条会走的亮线。',
 *       intent: 'texture',         // 可选：画面意图，见能力清单；缺省归入「其它」
 *       params: [
 *         { key: 'amount', labelKey: '强度', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
 *       ],
 *       shader: {
 *         fragment: `void main() { outColor = texture(u_texture, vUv); }`,  // 不含头
 *         setUniforms: (gl, locs, values) => { … },
 *       },
 *     },
 *   ],
 *   generators: [
 *     {
 *       id: 'waves', name: '波纹', params: [],
 *       fragment: `void main() { … }`,                                       // 不含头
 *       setUniforms: () => {},
 *       // 可选：宿主替它绑的素材纹理（配合 `type: 'asset'` 的参数，见 §4.1 文档）
 *       auxTextures: [{ uniform: 'u_tex', kind: 'asset-image', assetParam: 'srcAsset' }],
 *     },
 *   ],
 * };
 * ```
 *
 * ## API v3：面板 / 动作 / 激活
 *
 * ```js
 * export const plugin = {
 *   …,
 *   // 面板只是动作的一种触发方式：同一个动作还能被 plugin_invoke 调
 *   panels: [
 *     { id: 'browser', name: '字体', icon: 'type', kind: 'float',
 *       render: (el, api) => { el.textContent = '…'; return () => {}; } },
 *   ],
 *   actions: [{ id: 'apply', name: '应用', params: [], run: (api, args) => { … } }],
 *   activate(api) { … },   // 可选；返回值当 dispose
 * };
 * ```
 *
 * ## 三条设计约束
 *
 * 1. **这个文件是纯函数**，不碰 DOM / GL / 文件系统 —— 校验逻辑是插件系统里
 *    最多分支的一段，必须能脱离浏览器单测（与 `project/layout.ts` 同一条纪律）。
 * 2. **问题一律用 `code` 表达，不写整句中文**。理由有两条：注册表/校验层不该
 *    依赖 i18n 的运行期模块；`src/` 下不许出现面向用户的中文字面量（`i18n.test.ts`
 *    守卫）。句子由 UI 按 code 查表（`ui/plugin-manager/plugin-panel-model.ts`）。
 * 3. **校验只做「能不能安全地交给运行期」这一件事**，不做语义检查：着色器能不能
 *    编译由 `PluginHost` 用真 GL 编译回答（见 `plugins/host.ts`），参数的业务约束
 *    （默认值是否在选项里之类）由 `algo-params.test.ts` 那一族守卫内置数据 —— 
 *    插件数据没有构建期守卫，所以这里只保证「不会让 Inspector 抛异常」。
 */

import { EFFECT_INTENTS, type EffectIntentId } from '../effects/taxonomy';
import type { EffectShaderDef } from '../effects/shader-def';
import type { ParamDef } from '../effects/types';
import type { AlgoAuxRef } from '../algos/types';
import type { AlgoSetUniforms } from '../algos/shader-lib';
import { labelText, normalizeLabel, type Label } from '../i18n/label';
import { compileThreeCode } from '../three/code';
import { isValidPluginSegment } from '../core/plugin-id';
import {
  TYPO_HOOK_PHASES,
  type TypoHookDef,
  type TypoHookPhase,
  type TypoHookRun,
} from '../typography/hook-types';
import {
  PLUGIN_PERMISSIONS,
  type PluginActionDef,
  type PluginActionParam,
  type PluginActionParamType,
  type PluginActivate,
  type PluginDockSide,
  type PluginExportOutputMode,
  type PluginExporterDef,
  type PluginImporterDef,
  type PluginPanelDef,
  type PluginPanelKind,
  type PluginPermission,
} from './api-types';

/** 清单里的格式标记。写错一律拒收（避免把别的 JSON 当插件喂进来）。 */
export const PLUGIN_FORMAT = 'artmatic-plugin';

/**
 * 本宿主能理解的最高 API 版本。
 *
 * 插件写更高的版本 = 它用了宿主还没有的能力，**必须拒收**而不是「尽力而为」——
 * 半个插件挂上去的表现是「某些参数拨了没反应」，那比明确拒收难查十倍。
 *
 * 反过来，**低版本不报错**：`apiVersion` 只决定解析哪几块能力（见
 * `validateManifest` 末尾）。v1 / v2 的插件是项目还没发布时的测试产物，
 * 不值得为它们写一套兼容分支与提示。
 */
export const PLUGIN_API_VERSION = 5;

/** 每块能力从哪一版开始存在。低于它的声明**直接不解析**，不产生 issue。 */
const MIN_VERSION = {
  hooks: 2,
  panels: 3,
  actions: 3,
  activate: 3,
  /** `three` 代码池（v4）：片段可以引用插件提供的 three 程序。 */
  three: 4,
  /** v5：声明式权限、导出器、导入器、引用型参数。 */
  permissions: 5,
  exporters: 5,
  importers: 5,
  refParams: 5,
} as const;

/* ------------------------------------------------------------- 问题码 */

export type PluginIssueCode =
  /** 导出的不是对象。 */
  | 'not-object'
  /** `format` 不是 'artmatic-plugin'。 */
  | 'bad-format'
  /** `apiVersion` 不是 1..PLUGIN_API_VERSION 的整数。 */
  | 'bad-api-version'
  /** `id` 不符合 `[a-z0-9][a-z0-9._-]*`（≤ 64）。 */
  | 'bad-id'
  /** `name` 不是非空字符串。 */
  | 'bad-name'
  /** `effects` / `generators` / `three` 不是数组。 */
  | 'bad-list'
  /** 两个列表都空 —— 挂上去什么也不会发生，多半是写错了字段名。 */
  | 'no-defs'
  /** 条目不是对象 / 缺 id / id 非法 / 缺 name。 */
  | 'bad-def'
  /** 同一个插件里 id 重复（后面的会被丢掉）。 */
  | 'duplicate-id'
  /** 参数表里有一项结构不合法（会让检查器渲染不出来）。 */
  | 'bad-param'
  /** 着色器定义不合法（`three` 段里指代码编译不过）。 */
  | 'bad-shader'
  /** 分类 / 标签不认识（**只警告**，那一项被丢掉，条目照常挂载）。 */
  | 'unknown-meta'
  /** 文件读不出来（权限 / 坏文件）。 */
  | 'read-failed'
  /** 着色器编不过（真 GL 编译回答的，不在校验层猜）。 */
  | 'compile-failed'
  /** 着色器声明了某个 uniform 但从没读过它 —— 那个参数拨了不会有反应。 */
  | 'dropped-uniform'
  /**
   * `auxTextures` 的结构不合法（缺 uniform / kind 不认识 / assetParam 没指向
   * 本 def 的 asset 参数）。
   */
  | 'bad-aux'
  /** 文档钩子的结构不合法（缺字段 / 阶段不认识 / run 不是函数）。 */
  | 'bad-hook'
  /** 文档钩子在挂载校验时抛错（在合成文档上真跑了一次）。 */
  | 'hook-failed'
  /** 面板的结构不合法（id / name / kind / icon / render）。 */
  | 'bad-panel'
  /** 动作的结构不合法（id / name / params / run）。 */
  | 'bad-action'
  /** `activate` 不是函数。 */
  | 'bad-activate'
  /** 面板渲染时抛错（只在它真的被打开时才会发生）。 */
  | 'panel-failed'
  /** 动作执行时抛错（面板与 Agent 两条路共用这个码）。 */
  | 'action-failed'
  /** `activate(api)` 抛错，或返回了一个不可用的东西。 */
  | 'activate-failed'
  /** v5 `permissions` 结构不合法或包含未知权限。 */
  | 'bad-permission'
  /** v5 能力缺少对应的 `permissions` 声明（如 `exporters` 缺 `export:fs`）。 */
  | 'missing-permission'
  /** v5 `exporters[]` 结构不合法。 */
  | 'bad-exporter'
  /** v5 `importers[]` 结构不合法。 */
  | 'bad-importer'
  /** v5 导出器预检或执行抛错。 */
  | 'exporter-failed'
  /** v5 导入器执行抛错。 */
  | 'importer-failed';

export interface PluginIssue {
  code: PluginIssueCode;
  /** 出问题的位置，如 `effects[0].params[2]`。给 UI 定位用，不含文案。 */
  path?: string;
  /** 出问题的实际值（id / 类型名等），**非文案**。 */
  detail?: string;
  /**
   * 同一个问题重复出现的次数（运行期问题才有：面板每次重渲染都抛同一个错）。
   * 去重是必须的 —— 不去重时 issue 数组会被撑到几万条，面板因此卡死。
   */
  repeats?: number;
}

/* ------------------------------------------------------------- 类型 */

export interface PluginEffectDef {
  id: string;
  name: Label;
  desc: Label | null;
  intent: EffectIntentId | null;
  params: ParamDef[];
  shader: EffectShaderDef;
}

export interface PluginGeneratorDef {
  id: string;
  name: Label;
  desc: Label | null;
  params: ParamDef[];
  fragment: string;
  setUniforms: AlgoSetUniforms;
  /**
   * 宿主替它绑定的内部纹理（`AlgoAuxRef`）。这是插件拿到**媒体池素材**的唯一
   * 通路：`asset` 型参数只存 assetId，纹理由运行时按 `assetParam` 解析并绑到
   * `uniform` 上 —— sampler 自己声明、自己采样，但**不要**在 `setUniforms`
   * 里写它（宿主绑定，见 `algos/runtime.ts::bindAux`）。
   */
  auxTextures?: AlgoAuxRef[];
}

/**
 * 插件提供的 three 程序（API v4）。
 *
 * 它不是「又一个特效/生成器」：效果那两类进注册表、由宿主跑 GLSL；这一类是
 * **一段给片段用的 JS**，片段用 `source.ref` 引用它 —— 改插件，所有引用它的片段
 * 一起变（这正是它存在的理由）。校验只做两件事：名字合法唯一、代码编得过。
 */
export interface PluginThreeDef {
  /** 插件内唯一名（片段引用的键）。 */
  name: string;
  label: Label;
  desc: Label | null;
  /** 片段代码，契约与内联 three 片段完全相同（见 `three/code.ts`）。 */
  code: string;
}

export interface PluginManifest {
  format: typeof PLUGIN_FORMAT;
  apiVersion: number;
  id: string;
  name: string;
  author: string | null;
  version: string | null;
  license: string | null;
  effects: PluginEffectDef[];
  generators: PluginGeneratorDef[];
  /** three 程序池（v4）。片段按 `{ plugin, name }` 引用，不进任何注册表。 */
  three: PluginThreeDef[];
  /**
   * 排版文档钩子（打开 / 保存 / 渲染前改写 doc）。
   *
   * 清单里写在 `typography.hooks`；校验后拍平成这个数组 —— 运行期只按
   * `phase` 查表，不需要「typography 还可能有别的字段」这层中间结构。
   */
  hooks: TypoHookDef[];
  /** 面板（API v3）。渲染只在该面板被打开时发生，挂载时不预渲染。 */
  panels: PluginPanelDef[];
  /** 动作（API v3）。面板与 Agent 的 `plugin_invoke` 共用同一份。 */
  actions: PluginActionDef[];
  /** 激活钩子（API v3）。每个 (插件, 工程) 实例调用一次，返回值当 dispose。 */
  activate: PluginActivate | null;
  /** 声明式权限（API v5）。v1–v4 为空数组（沿用既有隐式兼容）。 */
  permissions: PluginPermission[];
  /** 导出器（API v5）。挂进 ExportModal 并共享导出互斥锁与进度条。 */
  exporters: PluginExporterDef[];
  /** 导入器（API v5）。按扩展名挂入导入菜单与拖拽落点。 */
  importers: PluginImporterDef[];
}

export type ValidateResult =
  | { ok: true; manifest: PluginManifest; warnings: PluginIssue[] }
  | { ok: false; issues: PluginIssue[] };

/* --------------------------------------------------------- 小工具 */

const PARAM_TYPES = new Set([
  'range',
  'select',
  'checkbox',
  'color',
  'bitmask',
  'pattern',
  'text',
  'asset',
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * 非空字符串。**空白串算空** —— 一个 `name: '   '` 的插件在列表里是一行空白，
 * 而「为什么这一行没有名字」没人查得出来。原样返回（不做 trim），
 * 免得把 `id` / 选项值这类**要精确匹配**的字段改掉。
 */
function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

/** 读一个可选文本字段：缺省 → null；给了但不是非空字符串 → null（不报错）。 */
function optionalText(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

/* ----------------------------------------------------- 参数表校验 */

/**
 * 校验一项 `ParamDef`。返回 `null` 表示合法。
 *
 * 判据只有一条：**`Inspector.svelte` 的渲染分支会不会在它身上抛**。
 * 那里是 `{#if}` 链，未知类型会被静默跳过（不渲染），所以「未知类型」不算
 * 致命 —— 但缺 `options` 的 select 会直接 `undefined.map` 崩掉整块面板。
 */
function checkParam(raw: unknown, path: string): PluginIssue | null {
  if (!isObject(raw)) return { code: 'bad-param', path, detail: 'not-object' };
  const key = str(raw.key);
  if (!key) return { code: 'bad-param', path, detail: 'key' };
  if (!normalizeLabel(raw.labelKey)) return { code: 'bad-param', path, detail: 'labelKey' };
  if (raw.visibleWhen !== undefined && typeof raw.visibleWhen !== 'function') {
    return { code: 'bad-param', path, detail: 'visibleWhen' };
  }
  const type = str(raw.type);
  if (!type) return { code: 'bad-param', path, detail: 'type' };
  if (!PARAM_TYPES.has(type)) return { code: 'bad-param', path, detail: `type:${type}` };

  switch (type) {
    case 'range': {
      if (num(raw.min) === null) return { code: 'bad-param', path, detail: 'min' };
      if (num(raw.max) === null) return { code: 'bad-param', path, detail: 'max' };
      if (num(raw.step) === null) return { code: 'bad-param', path, detail: 'step' };
      if (num(raw.defaultValue) === null) return { code: 'bad-param', path, detail: 'defaultValue' };
      if (raw.curve !== undefined && num(raw.curve) === null) {
        return { code: 'bad-param', path, detail: 'curve' };
      }
      return null;
    }
    case 'select': {
      if (str(raw.defaultValue) === null) return { code: 'bad-param', path, detail: 'defaultValue' };
      if (!Array.isArray(raw.options) || raw.options.length === 0) {
        return { code: 'bad-param', path, detail: 'options' };
      }
      for (const [i, o] of raw.options.entries()) {
        if (!isObject(o) || str(o.value) === null || !normalizeLabel(o.labelKey)) {
          return { code: 'bad-param', path: `${path}.options[${i}]`, detail: 'option' };
        }
      }
      return null;
    }
    case 'checkbox': {
      if (num(raw.defaultValue) === null) return { code: 'bad-param', path, detail: 'defaultValue' };
      return null;
    }
    case 'color': {
      if (str(raw.defaultValue) === null) return { code: 'bad-param', path, detail: 'defaultValue' };
      return null;
    }
    case 'bitmask': {
      if (num(raw.bits) === null || (num(raw.bits) as number) <= 0) {
        return { code: 'bad-param', path, detail: 'bits' };
      }
      if (num(raw.defaultValue) === null) return { code: 'bad-param', path, detail: 'defaultValue' };
      if (!Array.isArray(raw.groups) || raw.groups.length === 0) {
        return { code: 'bad-param', path, detail: 'groups' };
      }
      for (const [i, g] of raw.groups.entries()) {
        if (!isObject(g) || num(g.bits) === null || !normalizeLabel(g.labelKey)) {
          return { code: 'bad-param', path: `${path}.groups[${i}]`, detail: 'group' };
        }
        if (g.style !== 'eca' && g.style !== 'count') {
          return { code: 'bad-param', path: `${path}.groups[${i}]`, detail: 'style' };
        }
      }
      if (raw.presets !== undefined) {
        if (!Array.isArray(raw.presets)) return { code: 'bad-param', path, detail: 'presets' };
        for (const [i, o] of raw.presets.entries()) {
          if (!isObject(o) || num(o.value) === null || !normalizeLabel(o.labelKey)) {
            return { code: 'bad-param', path: `${path}.presets[${i}]`, detail: 'preset' };
          }
        }
      }
      return null;
    }
    case 'pattern': {
      if (typeof raw.defaultValue !== 'string') return { code: 'bad-param', path, detail: 'defaultValue' };
      if (raw.editorSize !== undefined && num(raw.editorSize) === null) {
        return { code: 'bad-param', path, detail: 'editorSize' };
      }
      if (raw.mode !== undefined && raw.mode !== '2d' && raw.mode !== '1d') {
        return { code: 'bad-param', path, detail: 'mode' };
      }
      return null;
    }
    case 'text': {
      if (typeof raw.defaultValue !== 'string') return { code: 'bad-param', path, detail: 'defaultValue' };
      if (raw.maxLength !== undefined && num(raw.maxLength) === null) {
        return { code: 'bad-param', path, detail: 'maxLength' };
      }
      if (raw.placeholderKey !== undefined && !normalizeLabel(raw.placeholderKey)) {
        return { code: 'bad-param', path, detail: 'placeholderKey' };
      }
      return null;
    }
    case 'asset': {
      // 值必须是 assetId 字符串（空串 = 未绑定）。只收静态图片，所以 `accept`
      // 只允许缺省或 'image' —— 写别的等于要求一种宿主给不出的素材。
      if (typeof raw.defaultValue !== 'string') return { code: 'bad-param', path, detail: 'defaultValue' };
      if (raw.accept !== undefined && raw.accept !== 'image') {
        return { code: 'bad-param', path, detail: 'accept' };
      }
      return null;
    }
    default:
      return null;
  }
}

/** 整张参数表：逐项校验 + 键唯一（重复键会让两个控件改同一个值）。 */
function checkParams(raw: unknown, path: string): PluginIssue[] {
  if (!Array.isArray(raw)) return [{ code: 'bad-param', path, detail: 'not-array' }];
  const out: PluginIssue[] = [];
  const seen = new Set<string>();
  for (const [i, p] of raw.entries()) {
    const issue = checkParam(p, `${path}[${i}]`);
    if (issue) {
      out.push(issue);
      continue;
    }
    const key = (p as { key: string }).key;
    if (seen.has(key)) out.push({ code: 'bad-param', path: `${path}[${i}]`, detail: `dup-key:${key}` });
    seen.add(key);
  }
  return out;
}

/** 一个 pre-pass。 */
function checkPrePass(raw: unknown, path: string): PluginIssue | null {
  if (!isObject(raw)) return { code: 'bad-shader', path, detail: 'not-object' };
  if (typeof raw.fragment !== 'string' || raw.fragment.trim().length === 0) {
    return { code: 'bad-shader', path, detail: 'fragment' };
  }
  for (const k of ['linearFilter', 'feedback', 'delayedInput']) {
    if (raw[k] !== undefined && typeof raw[k] !== 'boolean') {
      return { code: 'bad-shader', path, detail: k };
    }
  }
  return null;
}

/**
 * 特效的着色器定义。
 *
 * 只查**结构**：`fragment` 是不是非空字符串、`setUniforms` 是不是函数、
 * pre-pass 数组的形状。GLSL 的语法/链接错误由真 GL 编译来回答
 * （`PluginHost` 在挂载时编译一遍），不在这里猜。
 */
function checkShader(raw: unknown, path: string): PluginIssue[] {
  if (!isObject(raw)) return [{ code: 'bad-shader', path, detail: 'not-object' }];
  const out: PluginIssue[] = [];
  if (typeof raw.fragment !== 'string' || raw.fragment.trim().length === 0) {
    out.push({ code: 'bad-shader', path, detail: 'fragment' });
  }
  if (typeof raw.setUniforms !== 'function') {
    out.push({ code: 'bad-shader', path, detail: 'setUniforms' });
  }
  if (raw.prePasses !== undefined) {
    if (!Array.isArray(raw.prePasses)) {
      out.push({ code: 'bad-shader', path, detail: 'prePasses' });
    } else {
      for (const [i, pp] of raw.prePasses.entries()) {
        const issue = checkPrePass(pp, `${path}.prePasses[${i}]`);
        if (issue) out.push(issue);
      }
    }
  }
  for (const k of ['feedback', 'hdrFeedback', 'linearFilter', 'opaqueOutput']) {
    if (raw[k] !== undefined && typeof raw[k] !== 'boolean') {
      out.push({ code: 'bad-shader', path, detail: k });
    }
  }
  return out;
}

/* --------------------------------------------------- 生成器的 aux 纹理 */

/**
 * 宿主认识的 aux 种类（与 `AlgoAuxKind` 同值）。
 *
 * 不认识的值必须**拒收**而不是丢掉：丢掉之后那个 sampler 永远没有绑定的纹理，
 * 而画面看起来只是「没贴图」—— 作者不会想到是这里写错了。
 */
const AUX_KINDS = new Set(['glyph-atlas', 'asset-image', 'logo-sdf']);

/** GLSL 标识符（aux 的 uniform 名要能真的出现在着色器里）。 */
const UNIFORM_NAME = /^u_[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 校验 `generators[].auxTextures`。
 *
 * 三条判据都不是形式主义：
 *
 * - `uniform` 必须形如 `u_xxx`：运行时按这个名字 `getUniformLocation`，
 *   写成别的（如 `tex`）永远拿不到位置 ⇒ 静默不绑。
 * - `kind` 必须在白名单里（见上）。
 * - `assetParam` 必须指向**本 def 的一条 `asset` 型参数**。只查「键存在」不够：
 *   指向一个 range 参数时，运行时会把 `String(数值)` 当 assetId 去查素材，
 *   结果是这条 aux 永远缺席，且不报错。
 */
function checkAuxTextures(
  raw: unknown,
  path: string,
  assetParamKeys: Set<string>,
): PluginIssue[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return [{ code: 'bad-aux', path, detail: 'not-array' }];
  const out: PluginIssue[] = [];
  const seen = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const at = `${path}[${i}]`;
    if (!isObject(item)) {
      out.push({ code: 'bad-aux', path: at, detail: 'not-object' });
      continue;
    }
    const uniform = str(item.uniform);
    if (!uniform || !UNIFORM_NAME.test(uniform)) {
      out.push({ code: 'bad-aux', path: at, detail: `uniform:${String(item.uniform ?? '')}` });
      continue;
    }
    // 同名两次 = 后一项覆盖前一项（Map 的写入顺序），那一条 aux 永远不会被绑。
    if (seen.has(uniform)) {
      out.push({ code: 'bad-aux', path: at, detail: `dup-uniform:${uniform}` });
      continue;
    }
    seen.add(uniform);
    const kind = str(item.kind);
    if (!kind || !AUX_KINDS.has(kind)) {
      out.push({ code: 'bad-aux', path: at, detail: `kind:${String(item.kind ?? '')}` });
      continue;
    }
    // 字形图集是运行时自己画的，不需要素材参数；另外两种必须绑一张图。
    if (kind === 'glyph-atlas') continue;
    const assetParam = str(item.assetParam);
    if (!assetParam || !assetParamKeys.has(assetParam)) {
      out.push({ code: 'bad-aux', path: at, detail: `assetParam:${String(item.assetParam ?? '')}` });
    }
  }
  return out;
}

/* ----------------------------------------------------- 文档钩子 */

/**
 * 校验 `typography.hooks`。
 *
 * 只查**结构**（id / name / phase / run）：钩子真正做什么由运行期回答，
 * 能不能跑由 `PluginHost.verify()` 在合成文档上真跑一次回答 —— 与着色器
 * 「结构在这里、编译在那里」是同一条分工。
 */
function checkHooks(raw: unknown): { issues: PluginIssue[]; hooks: TypoHookDef[] } {
  const issues: PluginIssue[] = [];
  const hooks: TypoHookDef[] = [];
  if (raw === undefined) return { issues, hooks };
  if (!isObject(raw)) {
    issues.push({ code: 'bad-hook', path: 'typography', detail: 'not-object' });
    return { issues, hooks };
  }
  const list = raw.hooks ?? [];
  if (!Array.isArray(list)) {
    issues.push({ code: 'bad-hook', path: 'typography.hooks', detail: 'not-array' });
    return { issues, hooks };
  }
  const seen = new Set<string>();
  for (const [i, item] of list.entries()) {
    const at = `typography.hooks[${i}]`;
    if (!isObject(item)) {
      issues.push({ code: 'bad-hook', path: at, detail: 'not-object' });
      continue;
    }
    const id = str(item.id);
    if (!id || !isValidPluginSegment(id)) {
      issues.push({ code: 'bad-hook', path: at, detail: `id:${String(item.id ?? '')}` });
      continue;
    }
    if (seen.has(id)) {
      issues.push({ code: 'duplicate-id', path: at, detail: id });
      continue;
    }
    const name = normalizeLabel(item.name);
    if (!name) {
      issues.push({ code: 'bad-hook', path: at, detail: 'name' });
      continue;
    }
    const phase = str(item.phase);
    if (!phase || !(TYPO_HOOK_PHASES as readonly string[]).includes(phase)) {
      issues.push({ code: 'bad-hook', path: at, detail: `phase:${String(item.phase ?? '')}` });
      continue;
    }
    if (typeof item.run !== 'function') {
      issues.push({ code: 'bad-hook', path: at, detail: 'run' });
      continue;
    }
    seen.add(id);
    hooks.push({
      id,
      name,
      phase: phase as TypoHookPhase,
      run: item.run as TypoHookRun,
    });
  }
  return { issues, hooks };
}

/* --------------------------------------------------- 面板 / 动作 / 激活 */

const PANEL_KINDS = new Set<PluginPanelKind>(['float', 'modal', 'dock']);

/**
 * 停靠侧。**写在清单里而不是会话里**：它由插件作者决定（一个「素材浏览器」
 * 应该出现在图标栏旁边），用户改的那部分只有「开着哪个 tab」（见 session）。
 */
const PANEL_SIDES = new Set<PluginDockSide>(['left', 'right']);

/** 图标名只允许 kebab-case：它要和 `ui/icons.ts` 的导出名对齐，驼峰必错。 */
const ICON_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * 校验一个面板。
 *
 * **不预渲染**：`render` 只查是不是函数，真正执行发生在这个面板被打开的那一刻。
 * 挂载时渲染等于「打开工程就跑任意 DOM 代码」，而收益只是提前看到一条错误。
 *
 * 图标白名单不在这里查：`ui/icons.ts` 是 UI 层的，`manifest.ts` 不许 import 它。
 * 不认识的图标由 `PluginHost` 经注入的 `PluginRuntime.hasIcon` 记成 `unknown-meta`
 * 警告，并降级成 `puzzle`。
 */
function checkPanel(raw: unknown, path: string): PluginIssue | null {
  if (!isObject(raw)) return { code: 'bad-panel', path, detail: 'not-object' };
  const id = str(raw.id);
  if (!id || !isValidPluginSegment(id)) {
    return { code: 'bad-panel', path, detail: `id:${String(raw.id ?? '')}` };
  }
  if (!normalizeLabel(raw.name)) return { code: 'bad-panel', path, detail: 'name' };
  const kind = str(raw.kind);
  if (!kind || !PANEL_KINDS.has(kind as PluginPanelKind)) {
    return { code: 'bad-panel', path, detail: `kind:${String(raw.kind ?? '')}` };
  }
  if (raw.icon !== undefined && raw.icon !== null) {
    const icon = str(raw.icon);
    if (!icon || !ICON_NAME.test(icon)) {
      return { code: 'bad-panel', path, detail: `icon:${String(raw.icon)}` };
    }
  }
  // `side` 只有 `dock` 读它，但其它形态给了错值一样拒收：写错时不报的表现是
  // 「面板永远开在右边」，作者会以为宿主不支持左侧。
  if (raw.side !== undefined && raw.side !== null) {
    const side = str(raw.side);
    if (!side || !PANEL_SIDES.has(side as PluginDockSide)) {
      return { code: 'bad-panel', path, detail: `side:${String(raw.side)}` };
    }
  }
  for (const k of ['width', 'height']) {
    if (raw[k] === undefined) continue;
    const v = num(raw[k]);
    // 0 / 负数在渲染端 clamp 之后会变成最小尺寸，作者看不出自己写错了。
    if (v === null || v < 24) return { code: 'bad-panel', path, detail: k };
  }
  if (typeof raw.render !== 'function') return { code: 'bad-panel', path, detail: 'render' };
  return null;
}

/** 动作参数的窄集合。v5 追加引用型参数 `asset` / `clip` / `track`。 */
const ACTION_PARAM_TYPES_V3 = new Set<PluginActionParamType>(['range', 'select', 'checkbox', 'color', 'text']);
const ACTION_PARAM_TYPES_V5 = new Set<PluginActionParamType>([
  'range',
  'select',
  'checkbox',
  'color',
  'text',
  'asset',
  'clip',
  'track',
]);
const PERMISSION_SET = new Set<string>(PLUGIN_PERMISSIONS);
const EXPORT_OUTPUT_MODES = new Set<PluginExportOutputMode>(['file', 'zip', 'directory']);
const ASSET_REF_KINDS = new Set(['image', 'audio', 'video']);
const CLIP_REF_KINDS = new Set(['source', 'effect', 'audio']);
const TRACK_REF_KINDS = new Set(['visual', 'audio']);

function checkActionParam(
  raw: unknown,
  path: string,
  apiVersion: number,
  issueCode: 'bad-action' | 'bad-exporter' | 'bad-importer' = 'bad-action',
): PluginIssue | null {
  if (!isObject(raw)) return { code: issueCode, path, detail: 'not-object' };
  const key = str(raw.key);
  if (!key) return { code: issueCode, path, detail: 'key' };
  if (!normalizeLabel(raw.labelKey)) return { code: issueCode, path, detail: 'labelKey' };
  const type = str(raw.type);
  if (!type) return { code: issueCode, path, detail: 'type' };
  const allowed = apiVersion >= MIN_VERSION.refParams ? ACTION_PARAM_TYPES_V5 : ACTION_PARAM_TYPES_V3;
  if (!allowed.has(type as PluginActionParamType)) {
    return { code: issueCode, path, detail: `type:${type}` };
  }
  switch (type) {
    case 'range': {
      // 默认值必须落在 min..max 里：越界时控件会把值钳到边界，作者以为生效了
      // 其实拨的是另一个数（与 `algo-params.test.ts` 守内置数据同一条理由）。
      const min = num(raw.min);
      const max = num(raw.max);
      const step = num(raw.step);
      const def = num(raw.defaultValue);
      if (min === null) return { code: issueCode, path, detail: 'min' };
      if (max === null || max <= min) return { code: issueCode, path, detail: 'max' };
      if (step === null || step <= 0) return { code: issueCode, path, detail: 'step' };
      if (def === null || def < min || def > max) {
        return { code: issueCode, path, detail: 'defaultValue' };
      }
      return null;
    }
    case 'select': {
      if (str(raw.defaultValue) === null) return { code: issueCode, path, detail: 'defaultValue' };
      if (!Array.isArray(raw.options) || raw.options.length === 0) {
        return { code: issueCode, path, detail: 'options' };
      }
      for (const [i, o] of raw.options.entries()) {
        if (!isObject(o) || str(o.value) === null || !normalizeLabel(o.labelKey)) {
          return { code: issueCode, path: `${path}.options[${i}]`, detail: 'option' };
        }
      }
      return null;
    }
    case 'checkbox': {
      const def = num(raw.defaultValue);
      if (def === null || (def !== 0 && def !== 1)) {
        return { code: issueCode, path, detail: 'defaultValue' };
      }
      return null;
    }
    case 'color': {
      if (str(raw.defaultValue) === null) return { code: issueCode, path, detail: 'defaultValue' };
      return null;
    }
    case 'text': {
      if (typeof raw.defaultValue !== 'string') return { code: issueCode, path, detail: 'defaultValue' };
      if (raw.maxLength !== undefined && num(raw.maxLength) === null) {
        return { code: issueCode, path, detail: 'maxLength' };
      }
      if (raw.placeholderKey !== undefined && !normalizeLabel(raw.placeholderKey)) {
        return { code: issueCode, path, detail: 'placeholderKey' };
      }
      return null;
    }
    case 'asset':
    case 'clip':
    case 'track': {
      if (raw.defaultValue !== undefined && typeof raw.defaultValue !== 'string') {
        return { code: issueCode, path, detail: 'defaultValue' };
      }
      if (raw.required !== undefined && typeof raw.required !== 'boolean') {
        return { code: issueCode, path, detail: 'required' };
      }
      if (raw.kind !== undefined) {
        const k = str(raw.kind);
        const okKind =
          type === 'asset'
            ? k !== null && ASSET_REF_KINDS.has(k)
            : type === 'clip'
              ? k !== null && CLIP_REF_KINDS.has(k)
              : k !== null && TRACK_REF_KINDS.has(k);
        if (!okKind) return { code: issueCode, path, detail: `kind:${String(raw.kind)}` };
      }
      if (raw.sourceType !== undefined && (type !== 'clip' || !str(raw.sourceType))) {
        return { code: issueCode, path, detail: 'sourceType' };
      }
      return null;
    }
    default:
      return null;
  }
}

/** 校验并归一化参数表（动作 / 导出器 / 导入器共用）。 */
function checkActionParamList(
  raw: unknown,
  path: string,
  apiVersion: number,
  issueCode: 'bad-action' | 'bad-exporter' | 'bad-importer',
): PluginIssue | null {
  if (!Array.isArray(raw)) return { code: issueCode, path, detail: 'params' };
  const seen = new Set<string>();
  for (const [i, p] of raw.entries()) {
    const issue = checkActionParam(p, `${path}[${i}]`, apiVersion, issueCode);
    if (issue) return issue;
    const key = (p as { key: string }).key;
    if (seen.has(key)) return { code: issueCode, path: `${path}[${i}]`, detail: `dup-key:${key}` };
    seen.add(key);
  }
  return null;
}

/**
 * 校验一个动作。
 *
 * 参数表比 `ParamDef` 窄（见 `api-types.ts`）：这些类型能无损序列化进工具
 * schema，Agent 才看得见「这个动作要什么」。
 */
function checkAction(raw: unknown, path: string, apiVersion: number): PluginIssue | null {
  if (!isObject(raw)) return { code: 'bad-action', path, detail: 'not-object' };
  const id = str(raw.id);
  if (!id || !isValidPluginSegment(id)) {
    return { code: 'bad-action', path, detail: `id:${String(raw.id ?? '')}` };
  }
  if (!normalizeLabel(raw.name)) return { code: 'bad-action', path, detail: 'name' };
  const paramIssue = checkActionParamList(raw.params ?? [], `${path}.params`, apiVersion, 'bad-action');
  if (paramIssue) return paramIssue;
  if (typeof raw.run !== 'function') return { code: 'bad-action', path, detail: 'run' };
  return null;
}

/** 校验并归一化文件扩展名数组（统一小写且以 `.` 开头）。 */
function normalizeExtensions(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const clean = item.trim().toLowerCase();
    if (!clean || /[/\\\s]/.test(clean)) return null;
    const ext = clean.startsWith('.') ? clean : `.${clean}`;
    if (ext.length < 2) return null;
    if (!seen.has(ext)) {
      seen.add(ext);
      out.push(ext);
    }
  }
  return out.length > 0 ? out : null;
}

function normalizeOutputModes(raw: unknown): PluginExportOutputMode[] | null {
  if (raw === undefined) return ['file'];
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : null;
  if (!list || list.length === 0) return null;
  const out: PluginExportOutputMode[] = [];
  const seen = new Set<PluginExportOutputMode>();
  for (const item of list) {
    if (typeof item !== 'string' || !EXPORT_OUTPUT_MODES.has(item as PluginExportOutputMode)) {
      return null;
    }
    const mode = item as PluginExportOutputMode;
    if (!seen.has(mode)) {
      seen.add(mode);
      out.push(mode);
    }
  }
  return out.length > 0 ? out : null;
}

function checkPermissions(raw: unknown): { issues: PluginIssue[]; permissions: PluginPermission[] } {
  const issues: PluginIssue[] = [];
  const permissions: PluginPermission[] = [];
  if (raw === undefined || raw === null) return { issues, permissions };
  if (!Array.isArray(raw)) {
    issues.push({ code: 'bad-permission', path: 'permissions', detail: 'not-array' });
    return { issues, permissions };
  }
  const seen = new Set<PluginPermission>();
  for (const [i, item] of raw.entries()) {
    if (typeof item !== 'string' || !PERMISSION_SET.has(item)) {
      issues.push({
        code: 'bad-permission',
        path: `permissions[${i}]`,
        detail: String(item ?? ''),
      });
      continue;
    }
    const perm = item as PluginPermission;
    if (!seen.has(perm)) {
      seen.add(perm);
      permissions.push(perm);
    }
  }
  return { issues, permissions };
}

function checkExporterList(
  raw: unknown,
  seen: Set<string>,
  apiVersion: number,
  permSet: ReadonlySet<PluginPermission>,
): { issues: PluginIssue[]; exporters: PluginExporterDef[] } {
  const issues: PluginIssue[] = [];
  const exporters: PluginExporterDef[] = [];
  if (raw === undefined) return { issues, exporters };
  if (!Array.isArray(raw)) {
    issues.push({ code: 'bad-list', path: 'exporters' });
    return { issues, exporters };
  }
  if (raw.length > 0 && !permSet.has('export:fs')) {
    issues.push({ code: 'missing-permission', path: 'exporters', detail: 'export:fs' });
    return { issues, exporters };
  }
  for (const [i, item] of raw.entries()) {
    const at = `exporters[${i}]`;
    if (!isObject(item)) {
      issues.push({ code: 'bad-exporter', path: at, detail: 'not-object' });
      continue;
    }
    const id = str(item.id);
    if (!id || !isValidPluginSegment(id)) {
      issues.push({ code: 'bad-exporter', path: at, detail: `id:${String(item.id ?? '')}` });
      continue;
    }
    const name = normalizeLabel(item.name);
    if (!name) {
      issues.push({ code: 'bad-exporter', path: at, detail: 'name' });
      continue;
    }
    const extensions = normalizeExtensions(item.extensions);
    if (!extensions) {
      issues.push({ code: 'bad-exporter', path: at, detail: 'extensions' });
      continue;
    }
    const outputModes = normalizeOutputModes(item.outputModes);
    if (!outputModes) {
      issues.push({ code: 'bad-exporter', path: at, detail: 'outputModes' });
      continue;
    }
    const paramIssue = checkActionParamList(item.params ?? [], `${at}.params`, apiVersion, 'bad-exporter');
    if (paramIssue) {
      issues.push(paramIssue);
      continue;
    }
    if (item.preflight !== undefined && typeof item.preflight !== 'function') {
      issues.push({ code: 'bad-exporter', path: at, detail: 'preflight' });
      continue;
    }
    if (typeof item.run !== 'function') {
      issues.push({ code: 'bad-exporter', path: at, detail: 'run' });
      continue;
    }
    if (seen.has(id)) {
      issues.push({ code: 'duplicate-id', path: at, detail: id });
      continue;
    }
    seen.add(id);
    exporters.push({
      id,
      name,
      desc: normalizeLabel(item.desc),
      extensions,
      outputModes,
      params: (item.params ?? []) as PluginActionParam[],
      ...(typeof item.preflight === 'function'
        ? { preflight: item.preflight as PluginExporterDef['preflight'] }
        : {}),
      run: item.run as PluginExporterDef['run'],
    });
  }
  return { issues, exporters };
}

function checkImporterList(
  raw: unknown,
  seen: Set<string>,
  apiVersion: number,
  permSet: ReadonlySet<PluginPermission>,
): { issues: PluginIssue[]; importers: PluginImporterDef[] } {
  const issues: PluginIssue[] = [];
  const importers: PluginImporterDef[] = [];
  if (raw === undefined) return { issues, importers };
  if (!Array.isArray(raw)) {
    issues.push({ code: 'bad-list', path: 'importers' });
    return { issues, importers };
  }
  if (raw.length > 0 && !permSet.has('import:file')) {
    issues.push({ code: 'missing-permission', path: 'importers', detail: 'import:file' });
    return { issues, importers };
  }
  for (const [i, item] of raw.entries()) {
    const at = `importers[${i}]`;
    if (!isObject(item)) {
      issues.push({ code: 'bad-importer', path: at, detail: 'not-object' });
      continue;
    }
    const id = str(item.id);
    if (!id || !isValidPluginSegment(id)) {
      issues.push({ code: 'bad-importer', path: at, detail: `id:${String(item.id ?? '')}` });
      continue;
    }
    const name = normalizeLabel(item.name);
    if (!name) {
      issues.push({ code: 'bad-importer', path: at, detail: 'name' });
      continue;
    }
    const extensions = normalizeExtensions(item.extensions);
    if (!extensions) {
      issues.push({ code: 'bad-importer', path: at, detail: 'extensions' });
      continue;
    }
    const paramIssue = checkActionParamList(item.params ?? [], `${at}.params`, apiVersion, 'bad-importer');
    if (paramIssue) {
      issues.push(paramIssue);
      continue;
    }
    if (item.targetProject !== undefined && typeof item.targetProject !== 'boolean') {
      issues.push({ code: 'bad-importer', path: at, detail: 'targetProject' });
      continue;
    }
    if (typeof item.run !== 'function') {
      issues.push({ code: 'bad-importer', path: at, detail: 'run' });
      continue;
    }
    if (seen.has(id)) {
      issues.push({ code: 'duplicate-id', path: at, detail: id });
      continue;
    }
    seen.add(id);
    importers.push({
      id,
      name,
      desc: normalizeLabel(item.desc),
      extensions,
      params: (item.params ?? []) as PluginActionParam[],
      ...(item.targetProject === true ? { targetProject: true } : {}),
      run: item.run as PluginImporterDef['run'],
    });
  }
  return { issues, importers };
}

/** 面板与动作的 id 共用一个命名空间（面板里写的 `api.ui.openPanel(id)` 只可能是面板）。 */
function checkPanelList(
  raw: unknown,
  seen: Set<string>,
): { issues: PluginIssue[]; panels: PluginPanelDef[] } {
  const issues: PluginIssue[] = [];
  const panels: PluginPanelDef[] = [];
  if (raw === undefined) return { issues, panels };
  if (!Array.isArray(raw)) {
    issues.push({ code: 'bad-list', path: 'panels' });
    return { issues, panels };
  }
  for (const [i, item] of raw.entries()) {
    const at = `panels[${i}]`;
    const issue = checkPanel(item, at);
    if (issue) {
      issues.push(issue);
      continue;
    }
    const p = item as Record<string, unknown>;
    const id = p.id as string;
    if (seen.has(id)) {
      issues.push({ code: 'duplicate-id', path: at, detail: id });
      continue;
    }
    seen.add(id);
    panels.push({
      id,
      name: normalizeLabel(p.name) as Label,
      icon: typeof p.icon === 'string' ? p.icon : null,
      kind: p.kind as PluginPanelKind,
      // 归一成一定有值：渲染端不必再写 `?? 'right'`（缺省与老插件同义）。
      side: (p.side === 'left' ? 'left' : 'right') as PluginDockSide,
      width: num(p.width),
      height: num(p.height),
      render: p.render as PluginPanelDef['render'],
    });
  }
  return { issues, panels };
}

function checkActionList(
  raw: unknown,
  seen: Set<string>,
  apiVersion: number,
): { issues: PluginIssue[]; actions: PluginActionDef[] } {
  const issues: PluginIssue[] = [];
  const actions: PluginActionDef[] = [];
  if (raw === undefined) return { issues, actions };
  if (!Array.isArray(raw)) {
    issues.push({ code: 'bad-list', path: 'actions' });
    return { issues, actions };
  }
  for (const [i, item] of raw.entries()) {
    const at = `actions[${i}]`;
    const issue = checkAction(item, at, apiVersion);
    if (issue) {
      issues.push(issue);
      continue;
    }
    const a = item as Record<string, unknown>;
    const id = a.id as string;
    if (seen.has(id)) {
      issues.push({ code: 'duplicate-id', path: at, detail: id });
      continue;
    }
    seen.add(id);
    actions.push({
      id,
      name: normalizeLabel(a.name) as Label,
      desc: normalizeLabel(a.desc),
      params: (a.params ?? []) as PluginActionParam[],
      run: a.run as PluginActionDef['run'],
    });
  }
  return { issues, actions };
}

/* ------------------------------------------------------- 主入口 */

/**
 * 校验一个插件的导出物。
 *
 * **拒收（`ok: false`）与警告（`warnings`）的分界**：会不会让「挂上去之后
 * 界面/渲染出问题」。结构问题一律拒收整条插件（因为它多半是写错了字段名，
 * 半挂上去最难查）；分类/标签不认识只警告并丢掉那一项（条目本身是好的）。
 */
export function validateManifest(raw: unknown): ValidateResult {
  const issues: PluginIssue[] = [];
  const warnings: PluginIssue[] = [];

  if (!isObject(raw)) return { ok: false, issues: [{ code: 'not-object' }] };

  if (raw.format !== PLUGIN_FORMAT) {
    return { ok: false, issues: [{ code: 'bad-format', detail: String(raw.format ?? '') }] };
  }

  const apiVersion = num(raw.apiVersion);
  if (apiVersion === null || !Number.isInteger(apiVersion) || apiVersion < 1 || apiVersion > PLUGIN_API_VERSION) {
    return { ok: false, issues: [{ code: 'bad-api-version', detail: String(raw.apiVersion ?? '') }] };
  }

  const id = str(raw.id);
  if (!id || !isValidPluginSegment(id)) {
    return { ok: false, issues: [{ code: 'bad-id', detail: String(raw.id ?? '') }] };
  }

  const name = str(raw.name);
  if (!name) issues.push({ code: 'bad-name' });

  const effectsList = raw.effects ?? [];
  const generatorsList = raw.generators ?? [];
  const threeList = apiVersion >= MIN_VERSION.three ? (raw.three ?? []) : [];
  const effectsIsArray = Array.isArray(effectsList);
  const generatorsIsArray = Array.isArray(generatorsList);
  const threeIsArray = Array.isArray(threeList);
  if (!effectsIsArray) issues.push({ code: 'bad-list', path: 'effects' });
  if (!generatorsIsArray) issues.push({ code: 'bad-list', path: 'generators' });
  if (!threeIsArray) issues.push({ code: 'bad-list', path: 'three' });
  if (!effectsIsArray || !generatorsIsArray || !threeIsArray || issues.length > 0) {
    return { ok: false, issues };
  }
  const rawEffects = effectsList as unknown[];
  const rawGenerators = generatorsList as unknown[];

  const effects: PluginEffectDef[] = [];
  const generators: PluginGeneratorDef[] = [];
  const seen = new Set<string>();

  for (const [i, rawDef] of rawEffects.entries()) {
    const at = `effects[${i}]`;
    if (!isObject(rawDef)) {
      issues.push({ code: 'bad-def', path: at, detail: 'not-object' });
      continue;
    }
    const localId = str(rawDef.id);
    if (!localId || !isValidPluginSegment(localId)) {
      issues.push({ code: 'bad-def', path: at, detail: `id:${String(rawDef.id ?? '')}` });
      continue;
    }
    const label = normalizeLabel(rawDef.name);
    if (!label) {
      issues.push({ code: 'bad-def', path: at, detail: 'name' });
      continue;
    }
    if (seen.has(localId)) {
      issues.push({ code: 'duplicate-id', path: at, detail: localId });
      continue;
    }
    const paramIssues = checkParams(rawDef.params ?? [], `${at}.params`);
    const shaderIssues = checkShader(rawDef.shader, `${at}.shader`);
    if (paramIssues.length > 0 || shaderIssues.length > 0) {
      issues.push(...paramIssues, ...shaderIssues);
      continue;
    }

    let intent: EffectIntentId | null = null;
    if (rawDef.intent !== undefined) {
      const c = str(rawDef.intent);
      const valid = EFFECT_INTENTS.find((x) => x.id === c && x.id !== 'other');
      if (valid) intent = valid.id;
      else warnings.push({ code: 'unknown-meta', path: at, detail: `intent:${String(rawDef.intent)}` });
    }

    seen.add(localId);
    effects.push({
      id: localId,
      name: label,
      desc: normalizeLabel(rawDef.desc),
      intent,
      params: (rawDef.params ?? []) as ParamDef[],
      shader: rawDef.shader as unknown as EffectShaderDef,
    });
  }

  for (const [i, rawDef] of rawGenerators.entries()) {
    const at = `generators[${i}]`;
    if (!isObject(rawDef)) {
      issues.push({ code: 'bad-def', path: at, detail: 'not-object' });
      continue;
    }
    const localId = str(rawDef.id);
    if (!localId || !isValidPluginSegment(localId)) {
      issues.push({ code: 'bad-def', path: at, detail: `id:${String(rawDef.id ?? '')}` });
      continue;
    }
    const label = normalizeLabel(rawDef.name);
    if (!label) {
      issues.push({ code: 'bad-def', path: at, detail: 'name' });
      continue;
    }
    if (seen.has(localId)) {
      issues.push({ code: 'duplicate-id', path: at, detail: localId });
      continue;
    }
    const paramIssues = checkParams(rawDef.params ?? [], `${at}.params`);
    if (paramIssues.length > 0) {
      issues.push(...paramIssues);
      continue;
    }
    if (typeof rawDef.fragment !== 'string' || rawDef.fragment.trim().length === 0) {
      issues.push({ code: 'bad-shader', path: at, detail: 'fragment' });
      continue;
    }
    if (typeof rawDef.setUniforms !== 'function') {
      issues.push({ code: 'bad-shader', path: at, detail: 'setUniforms' });
      continue;
    }
    // 参数表已经过完 checkParams，这里可以安全地按 ParamDef[] 读。
    const params = (rawDef.params ?? []) as ParamDef[];
    const assetParamKeys = new Set(
      params.filter((p) => p.type === 'asset').map((p) => (p as { key: string }).key),
    );
    const auxIssues = checkAuxTextures(rawDef.auxTextures, `${at}.auxTextures`, assetParamKeys);
    if (auxIssues.length > 0) {
      issues.push(...auxIssues);
      continue;
    }

    seen.add(localId);
    generators.push({
      id: localId,
      name: label,
      desc: normalizeLabel(rawDef.desc),
      params,
      fragment: rawDef.fragment,
      setUniforms: rawDef.setUniforms as AlgoSetUniforms,
      ...(rawDef.auxTextures ? { auxTextures: rawDef.auxTextures as AlgoAuxRef[] } : {}),
    });
  }

  const three: PluginThreeDef[] = [];
  for (const [i, rawDef] of (threeList as unknown[]).entries()) {
    const at = `three[${i}]`;
    if (!isObject(rawDef)) {
      issues.push({ code: 'bad-def', path: at, detail: 'not-object' });
      continue;
    }
    const localName = str(rawDef.name);
    if (!localName || !isValidPluginSegment(localName)) {
      issues.push({ code: 'bad-def', path: at, detail: `name:${String(rawDef.name ?? '')}` });
      continue;
    }
    if (seen.has(localName)) {
      issues.push({ code: 'duplicate-id', path: at, detail: localName });
      continue;
    }
    const code = typeof rawDef.code === 'string' ? rawDef.code : '';
    if (!code.trim()) {
      issues.push({ code: 'bad-shader', path: at, detail: 'code:empty' });
      continue;
    }
    /*
     * **装载时就编译一遍**。着色器是惰性编译的，那是内置特效的既有取舍；
     * 插件不行 —— 坏代码的表现是「这个片段一片空白」，用户没有任何线索指向
     * 插件。与两种 def 的 `bad-shader` 同一条纪律：坏就整份拒收，别挂半个。
     */
    const compiled = compileThreeCode(code);
    if (!compiled.ok) {
      issues.push({ code: 'bad-shader', path: at, detail: `code:${compiled.error}` });
      continue;
    }
    seen.add(localName);
    three.push({
      name: localName,
      label: normalizeLabel(rawDef.label) ?? labelText(localName),
      desc: normalizeLabel(rawDef.desc),
      code,
    });
  }

  /*
   * 能力块按 `apiVersion` 解析：低于该能力引入版本的声明**静默忽略**。
   *
   * 这不是「尽力而为」——它只影响作者自己写错版本号的那份清单，而 v1 / v2
   * 插件全部是项目发布前的测试产物。为一个没人会遇到的组合加一套报错与文案，
   * 比跳过它更贵。
   */
  const hookCheck =
    apiVersion >= MIN_VERSION.hooks ? checkHooks(raw.typography) : { issues: [], hooks: [] };
  issues.push(...hookCheck.issues);
  const hooks = hookCheck.hooks;

  const panelCheck =
    apiVersion >= MIN_VERSION.panels ? checkPanelList(raw.panels, seen) : { issues: [], panels: [] };
  issues.push(...panelCheck.issues);
  const panels = panelCheck.panels;

  const permCheck =
    apiVersion >= MIN_VERSION.permissions ? checkPermissions(raw.permissions) : { issues: [], permissions: [] };
  issues.push(...permCheck.issues);
  const permissions = permCheck.permissions;
  const permSet = new Set<PluginPermission>(permissions);

  const actionCheck =
    apiVersion >= MIN_VERSION.actions
      ? checkActionList(raw.actions, seen, apiVersion)
      : { issues: [], actions: [] };
  issues.push(...actionCheck.issues);
  const actions = actionCheck.actions;

  const exporterCheck =
    apiVersion >= MIN_VERSION.exporters
      ? checkExporterList(raw.exporters, seen, apiVersion, permSet)
      : { issues: [], exporters: [] };
  issues.push(...exporterCheck.issues);
  const exporters = exporterCheck.exporters;

  const importerCheck =
    apiVersion >= MIN_VERSION.importers
      ? checkImporterList(raw.importers, seen, apiVersion, permSet)
      : { issues: [], importers: [] };
  issues.push(...importerCheck.issues);
  const importers = importerCheck.importers;

  let activate: PluginActivate | null = null;
  if (
    apiVersion >= MIN_VERSION.activate &&
    raw.activate !== undefined &&
    raw.activate !== null
  ) {
    if (typeof raw.activate !== 'function') {
      issues.push({ code: 'bad-activate', path: 'activate', detail: typeof raw.activate });
    } else {
      activate = raw.activate as PluginActivate;
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  if (
    effects.length === 0 &&
    generators.length === 0 &&
    three.length === 0 &&
    hooks.length === 0 &&
    panels.length === 0 &&
    actions.length === 0 &&
    exporters.length === 0 &&
    importers.length === 0 &&
    activate === null
  ) {
    return { ok: false, issues: [{ code: 'no-defs' }] };
  }

  return {
    ok: true,
    warnings,
    manifest: {
      format: PLUGIN_FORMAT,
      apiVersion,
      id,
      name: name as string,
      author: optionalText(raw.author),
      version: optionalText(raw.version),
      license: optionalText(raw.license),
      effects,
      generators,
      three,
      hooks,
      panels,
      actions,
      activate,
      permissions,
      exporters,
      importers,
    },
  };
}

/**
 * 从模块的导出物里取清单。
 *
 * 同时接受 `export const plugin = …` 与 `export default …`：前者是文档里写的
 * 形式（自带名字，读代码时一眼看得出这是什么），后者是写起来最省事的形式。
 * 两个都没有时返回 `null`，由调用方翻译成一条可读的失败原因。
 */
export function manifestFromModule(mod: unknown): unknown {
  if (!isObject(mod)) return null;
  if ('plugin' in mod) return mod.plugin;
  if ('default' in mod) return mod.default;
  return null;
}
