/**
 * capabilities.ts — 能力发现（方案 §3.2 的 `getCapabilities`）。
 *
 * **它是 agent 选择合法 id 的唯一依据**：工具面不接受「自由字符串当 defId」，
 * 网关侧也要按这份清单校验（方案 §4.4）。着色器是惰性编译的 —— 语法错误在你
 * 点到它之前不报 —— 所以「先看清单再挂特效」是 agent 唯一能提前发现自己选错
 * 的手段。
 *
 * ## `detail: 'params'`（v2 新增）
 *
 * `ids` 档只给 id（省上下文）；`params` 档给**参数表**：键 / 类型 / 区间 /
 * 选项 / 默认值。没有它，agent 给 `set_params` 填参数只能靠报错试错，而
 * 未知键会被控制平面直接拒掉。
 *
 * 序列化时**剥掉 `visibleWhen`**（函数，过不了 JSON，也没有必要给客户端执行）。
 */

import { BLEND_MODES } from '../core/schema';
import { THREE_CODE_CONTRACT, THREE_CODE_MAX_CHARS } from '../three/code';
import {
  PARTICLE_ASSET_KEYS,
  PARTICLE_CHANNELS,
  PARTICLE_GROUPS,
  PARTICLE_PRESETS,
} from '../algos/particles/config';
import {
  FLUID_MASK_CHANNELS,
  FLUID_MOTIONS,
  FLUID_SIM_RES_OPTIONS,
  FLUID_VOLATILE_KEYS,
} from '../algos/fluid/config';
import { fluidParams } from '../algos/fluid/params';
import { MASK_CHANNELS, MAX_MASK_DEPTH } from '../core/mask';
import { MAX_SUBTITLE_TEXT, SUBTITLE_PARAMS, SUBTITLE_REF_HEIGHT } from '../core/subtitle';
import { ISSUE_COLORS, ISSUE_DEFAULT_W, ISSUE_MAX_NOTE, ISSUE_MIN_SIZE } from '../core/issues';
import { EXPR_FUNCS } from '../core/expr';
import { MAX_MODULATORS, MOD_DEFAULT_GAIN } from '../core/modulation';
import { MEMO_MAX_CHARS, PLAN_SHOT_FIELDS } from './memo';
import { EFFECT_CATALOG, isEffectArchived } from '../effects/catalog';
import {
  EFFECT_INTENTS,
  TRANSITION_INTENTS,
  effectIntentOf,
  transitionIntentOf,
  type EffectIntentId,
  type TransitionIntentId,
} from '../effects/taxonomy';
import { effectRegistryRevision, getEffect, listEffects } from '../effects/registry';
import { algoRegistryRevision, getGenerator, listGenerators } from '../algos/registry';
import { ALGO_CATALOG, algoGroupOf, type AlgoGroupId } from '../algos/catalog';
import { listTransitions } from '../effects/transitions/registry';
import { TRANSITION_CATALOG } from '../effects/transitions/catalog-info';
import type { MessageKey } from '../i18n/locales';
import { defAliasTables } from './def-aliases';
import { layoutLightCatalog } from './layout3d-ops';
import type { ParamDef } from '../effects/types';
import { isRandomizable } from '../core/randomize';
import type { ExprFnView } from './types';
import { MAX_AGENT_IMPORT_BYTES } from './types';
import { resolveLabel } from '../i18n/label';
import { tr } from '../i18n/index.svelte';
import {
  BUILTIN_THEMES,
  PALETTE_ROLES,
  PALETTE_ROLE_SLOTS,
  THEME_SLOTS,
  paletteRoleColors,
  themeIds,
  type TypographyTheme,
} from '../typography/theme';
import { paletteDescription } from '../typography/palette-catalog';
import { buildFontInventory, type FontInventory } from '../typography/font-inventory';
import { ANIM_PRESETS } from '../typography/animation';
import { ANIM_CHANNELS, CHANNEL_META } from '../typography/animation-tracks';
import { SCRIPT_LIMITS } from '../typography/script/model';
import { SCRIPT_TEMPLATES } from '../typography/script/templates';
import { SVG_GENERATORS, defaultsOf } from '../typography/svg-gen/registry';
import { shapeParamSupport } from '../typography/shapes';
import { IMAGE_FILTERS } from '../typography/image-effects';
import {
  DEFAULT_FONT_FAMILY,
  MIX_BLENDS,
  SHAPE_KINDS,
  TEXTURE_PATTERNS,
} from '../typography/document';
import { DEFAULT_MARGIN_RATIO } from '../typography/agent-ops';
import { SHAPES } from '../layout3d/primitives';
import { GENERATORS } from '../layout3d/generators';
import type {
  Capabilities,
  CapabilityDetail,
  EffectCapability,
  GeneratorCapability,
  PaletteCapabilities,
  PaletteCapability,
  ParamSchema,
  TransitionCapability,
  TypographyCapabilities,
  TypographyCapabilitiesIndex,
  TypographyCapabilitiesQuery,
  TypographyCapabilitiesView,
} from './types';

/** 允许的 fit / 曲线模式 / 源类型：与 `schema.ts` 的联合类型一一对应。 */
const FITS: Capabilities['fits'] = ['contain', 'cover', 'stretch'];
const CURVE_MODES: Capabilities['curveModes'] = ['keyframe', 'impulse', 'follower'];
const SOURCE_TYPES: Capabilities['sourceTypes'] = ['video', 'image', 'algo', 'text', 'subtitle', 'three', 'layout', 'solid'];

/* -------------------------------------------------------- 参数表序列化 */

/** `ParamDef` → JSON 安全的 `ParamSchema`（剥离 `visibleWhen`）。 */
export function serializeParam(p: ParamDef): ParamSchema {
  const base: ParamSchema = {
    key: p.key,
    label: resolveLabel(p.labelKey, tr),
    type: p.type,
    defaultValue: p.defaultValue,
    curvable: p.type === 'range',
    randomizable: isRandomizable(p),
  };
  // 分组是展示元数据，但模型要能按组读回参数（全屏编辑器与能力清单同一份表）。
  if (p.group) base.group = p.group;
  switch (p.type) {
    case 'range':
      base.min = p.min;
      base.max = p.max;
      base.step = p.step;
      if (p.curve !== undefined) base.curve = p.curve;
      break;
    case 'select':
      base.options = p.options.map((o) => ({ value: o.value, label: resolveLabel(o.labelKey, tr) }));
      break;
    case 'bitmask':
      base.bits = p.bits;
      base.groups = p.groups.map((g) => ({
        label: resolveLabel(g.labelKey, tr),
        bits: g.bits,
        style: g.style,
      }));
      if (p.presets) {
        base.presets = p.presets.map((x) => ({ label: resolveLabel(x.labelKey, tr), value: x.value }));
      }
      break;
    case 'pattern':
      if (p.editorSize !== undefined) base.editorSize = p.editorSize;
      if (p.mode) base.mode = p.mode;
      break;
    case 'text':
      if (p.maxLength !== undefined) base.maxLength = p.maxLength;
      if (p.multiline) base.multiline = true;
      if (p.placeholderKey) base.placeholder = resolveLabel(p.placeholderKey, tr);
      break;
    case 'asset':
      base.accept = p.accept ?? 'image';
      break;
    default:
      break;
  }
  return base;
}

export function serializeParams(params: readonly ParamDef[] | undefined): ParamSchema[] {
  return (params ?? []).map(serializeParam);
}

/* ------------------------------------------------------------- 能力清单 */

/**
 * 清单在**插件挂载之前**是常量（内置注册表在模块加载时建好，glob 是 eager 的），
 * 所以算一次就够 —— 但要跟着两个注册表的 `revision` 失效：插件挂载后 agent
 * 必须立刻能发现新的 id，否则它手里那份清单会把新特效/生成器当成非法 id 拒掉。
 *
 * 缓存的是**纯数据**，不是「运行期实例」—— 后者绝不能缓存。判断 `!==` 而不是
 * `>`：两个注册表的计数是独立的，任一个变了都得重算。
 */
let cached: Capabilities | null = null;
let cachedRevision = -1;
let cachedDetail: CapabilityDetail = 'ids';

function generatorCapability(id: string, detail: CapabilityDetail): GeneratorCapability {
  const entry = listGenerators().find((g) => g.id === id)!;
  const out: GeneratorCapability = { id, kind: entry.kind, pluginId: entry.pluginId };
  if (detail === 'params') {
    out.name = resolveLabel(entry.nameKey, tr);
    // 内置用目录的现成 descKey，插件自带 desc（目录里没有插件条目）。
    const descKey = ALGO_CATALOG[id]?.descKey;
    if (descKey) out.desc = tr(descKey);
    else if (entry.desc) out.desc = resolveLabel(entry.desc, tr);
    out.group = algoGroupOf(id);
    out.params = serializeParams(getGenerator(id)?.params);
  }
  return out;
}

function effectCapability(id: string, detail: CapabilityDetail): EffectCapability {
  const entry = listEffects().find((e) => e.id === id)!;
  const def = getEffect(id);
  const out: EffectCapability = { id, pluginId: entry.pluginId };
  if (detail === 'params') {
    out.name = resolveLabel(entry.nameKey, tr);
    out.intent = def?.meta?.intent ?? effectIntentOf(id);
    // Agent 读的是详细版（输入条件 + 参数质变），不是界面短 gloss。
    const catalog = EFFECT_CATALOG[id];
    if (def?.meta?.desc) out.desc = resolveLabel(def.meta.desc, tr);
    else if (catalog) out.desc = tr(catalog.agentDescKey);
    out.params = serializeParams(def?.params);
    if (def) {
      out.flags = {
        feedback: Boolean(def.shader.feedback),
        prePasses: def.shader.prePasses?.length ?? 0,
        stateful: Boolean(def.shader.stateful),
        hdrFeedback: Boolean(def.shader.hdrFeedback),
        opaqueOutput: Boolean(def.shader.opaqueOutput),
        // 缺省就是 'composite'：所有特效都能接蒙版，只有少数把蒙版当自己的输入。
        mask: def.shader.mask ?? 'composite',
      };
    }
  }
  return out;
}

function transitionCapability(id: string, detail: CapabilityDetail): TransitionCapability {
  const entry = listTransitions().find((t) => t.id === id)!;
  const out: TransitionCapability = { id };
  if (detail === 'params') {
    // 中文名与界面同源（`catalog-info.ts`）。退回 id 只在目录漏登记时发生，
    // `transition-catalog-info.test.ts` 会把那种情况变红。
    out.name = TRANSITION_CATALOG[id] ? resolveLabel(TRANSITION_CATALOG[id]!.nameKey, tr) : entry.id;
    if (TRANSITION_CATALOG[id]) out.desc = resolveLabel(TRANSITION_CATALOG[id]!.descKey, tr);
    out.intent = transitionIntentOf(id);
    out.author = entry.author;
    out.license = entry.license;
    out.params = entry.params.map((p) => ({
      key: p.key,
      label: p.label,
      type: p.type,
      ...(p.min === undefined ? {} : { min: p.min }),
      ...(p.max === undefined ? {} : { max: p.max }),
      ...(p.step === undefined ? {} : { step: p.step }),
      defaultValue: p.defaultValue,
    }));
  }
  return out;
}

/**
 * @param opt.detail `ids`（默认）或 `params`
 * @param opt.ids 只给这几条（按 id 过滤；未知 id 被忽略）。省略 = 全部。
 *   参数表可以很大（70+ 特效 × 十几项），所以 agent 应当先取 id 再按需展开。
 */
/**
 * 表达式词汇表（名字 + 参数个数）。工具表、能力清单、`list_modulators` 共用这一份 ——
 * 三处各列一遍的形态是「模型按清单写了一行，工具拒了」。
 */
export function exprFunctions(): ExprFnView[] {
  return Object.entries(EXPR_FUNCS).map(([name, arity]) => ({ name, arity }));
}

/**
 * 流体「改了会从第 0 步重放」的参数键 = 参数表 − `volatile`。
 *
 * 从表里算而不是手抄一份：手抄的那一份会在加参数时悄悄漏掉一项，而漏掉的
 * 后果是「模型以为拖它只改画面，其实整段模拟要重放」—— 用户看到的是卡顿。
 */
function fluidStateKeys(): string[] {
  const vol = new Set<string>(FLUID_VOLATILE_KEYS);
  return fluidParams().map((p) => p.key).filter((k) => !vol.has(k));
}

const GENERATOR_GROUP_LABELS: Record<AlgoGroupId, MessageKey> = {
  math: 'insp.algoGroupMath',
  geometry: 'insp.algoGroupGeometry',
  physics: 'insp.algoGroupPhysics',
  special: 'insp.algoGroupSpecial',
  archive: 'insp.algoGroupArchive',
};

function intentSummary<T extends string>(
  defs: readonly { id: T; labelKey: MessageKey; descKey: MessageKey }[],
  counts: ReadonlyMap<string, number>,
) {
  return defs
    .map((d) => ({ id: d.id, label: tr(d.labelKey), desc: tr(d.descKey), count: counts.get(d.id) ?? 0 }))
    .filter((x) => x.count > 0);
}

/** 分组表（全量，与 `ids` 过滤无关）：模型先按意图选组，再取拼图候选。 */
function catalogIntents(): Capabilities['intents'] {
  const effectCounts = new Map<EffectIntentId, number>();
  for (const e of listEffects()) {
    if (isEffectArchived(e.id)) continue;
    const id = getEffect(e.id)?.meta?.intent ?? effectIntentOf(e.id);
    effectCounts.set(id, (effectCounts.get(id) ?? 0) + 1);
  }
  const transitionCounts = new Map<TransitionIntentId, number>();
  for (const t of listTransitions()) {
    const id = transitionIntentOf(t.id);
    transitionCounts.set(id, (transitionCounts.get(id) ?? 0) + 1);
  }
  const genCounts = new Map<string, number>();
  for (const g of listGenerators()) {
    if (g.archived) continue;
    const id = algoGroupOf(g.id);
    genCounts.set(id, (genCounts.get(id) ?? 0) + 1);
  }
  return {
    effects: intentSummary(EFFECT_INTENTS, effectCounts),
    transitions: intentSummary(TRANSITION_INTENTS, transitionCounts),
    generators: [...genCounts.entries()].map(([id, count]) => ({
      id,
      label: tr(GENERATOR_GROUP_LABELS[id as AlgoGroupId] ?? 'insp.algoGroupSpecial'),
      count,
    })),
  };
}

/**
 * 工程色板库的能力块（控制平面按当前工程合并进 `Capabilities.palette`）。
 *
 * 每条方案给角色色值 + 一句 Agent 描述，让模型在选色板阶段就能按意图挑；
 * 完整槽位色值走 `get_typography_capabilities({sections:["themes"]}).themes`，视觉预览走 `palette_sheet`。
 */
export function getPaletteCapabilities(
  custom: readonly TypographyTheme[] | null,
  currentId: string | null | undefined,
): PaletteCapabilities {
  const themes: PaletteCapability[] = [...BUILTIN_THEMES, ...(custom ?? [])].map((t) => ({
    id: t.id,
    name: t.name ?? (t.labelKey ? tr(t.labelKey) : t.id),
    builtin: BUILTIN_THEMES.some((b) => b.id === t.id),
    description: paletteDescription(t),
    roles: paletteRoleColors(t),
  }));
  return {
    roles: [...PALETTE_ROLES],
    roleSlots: { ...PALETTE_ROLE_SLOTS },
    current: currentId ?? 'office',
    themes,
  };
}

export function getCapabilities(opt?: { detail?: CapabilityDetail; ids?: string[] }): Capabilities {
  const detail = opt?.detail ?? 'ids';
  const revision = effectRegistryRevision() + algoRegistryRevision();
  const wantAll = !opt?.ids || opt.ids.length === 0;
  const only = new Set(opt?.ids ?? []);

  // 只有「全量 + 同一档位」才走缓存；按 id 过滤是一次性小查询。
  if (wantAll && cached && cachedRevision === revision && cachedDetail === detail) return cached;

  const keep = (id: string) => wantAll || only.has(id);
  const out: Capabilities = {
    generators: listGenerators()
      /*
       * 归档的生成器**默认不出现在清单里**（"默认"是刻意的：老工程里还写着
       * 那些 id，模型看到 `get_scene` 里有个不认识的生成器时会拿 id 来问，
       * 那时 `ids` 过滤会把它查出来 —— 不列 ≠ 不认识）。
       *
       * 不列的理由不是省 token：清单是「你现在能用的东西」，而归档那几条
       * 已经不该用来做新画面了。列出来只会让模型在两条并存的实现里挑。
       */
      .filter((g) => keep(g.id) && (wantAll ? !g.archived : true))
      .map((g) => generatorCapability(g.id, detail)),
    /*
     * 归档的特效与归档的生成器同一条判据（见上面 generators 那段注释）：
     * 全量清单里不列，按 id 查得到。`audio-bars` 就是第一个落进来的 ——
     * 它被生成器「音频可视化」取代之后不该再被模型拿来搭新画面。
     */
    effects: listEffects()
      .filter((e) => keep(e.id) && (wantAll ? !isEffectArchived(e.id) : true))
      .map((e) => effectCapability(e.id, detail)),
    transitions: listTransitions()
      .filter((t) => keep(t.id))
      .map((t) => transitionCapability(t.id, detail)),
    intents: catalogIntents(),
    blendModes: [...BLEND_MODES.map((b) => b.id)],
    // 别名 → id（中文显示名 + 手工同义词）。两档都给：它和参数表无关，
    // 而 `ids` 档正是模型第一次选 def 时看的那一份。
    defAliases: defAliasTables(),
    fits: [...FITS],
    curveModes: [...CURVE_MODES],
    sourceTypes: [...SOURCE_TYPES],
    layout3d: {
      // 形状 id → 参数键（目录派生，见 `layout3d/primitives.ts`）
      shapes: Object.fromEntries(SHAPES.map((def) => [def.type, def.params.map((p) => p.key)])),
      // 生成器 id → 参数键（`layout3d/generators.ts`）。只能挂在形状下面。
      generators: Object.fromEntries(GENERATORS.map((def) => [def.type, def.params.map((p) => p.key)])),
      // 元素式光源：类型 / 字段区间 / 每种灯的默认值 / 单位（点光强度不是百分比）。
      lights: layoutLightCatalog(),
      ops: [
        'add', 'addLight', 'update', 'generator', 'bake', 'meshMove', 'meshExtrude', 'meshDelete',
        'remove', 'group', 'ungroup', 'boolean', 'camera', 'scene', 'replace',
      ],
      boolOps: ['union', 'subtract', 'intersect', 'xor'],
      units: {
        transform:
          'position / scale are scene units (1 = one unit, no physical meaning); rotation is ' +
          'Euler XYZ in DEGREES. The clip is placed into the frame by the clip transform, so a ' +
          'sketch is authored around the origin.',
        camera:
          'camera.pos / camera.target are scene units; fov is vertical degrees (1..160); roll is ' +
          'degrees around the view axis; ortho switches projection and then orthoHeight (scene ' +
          'units) is the visible height.',
        material:
          'color is #rrggbb; opacity / metalness / roughness are 0..1; emissive is #rrggbb ' +
          '(#000000 = off) and emissiveIntensity is 0..8. Elements are white-box models — there ' +
          'is no texture / UV editor on purpose.',
        lighting:
          'scene.sun = {az, elev, intensity, color}; scene.ambient is the ambient intensity and ' +
          'scene.ambientColor its color. Colors are #rrggbb.',
        generators:
          'Generators are child nodes of a shape ({op:"generator", nodeId: shapeId, genType, ' +
          'params}) applied in tree order: array replicates (count includes the original), twist ' +
          'deforms the vertices, bevel chamfers edges above angle, wireframe replaces the surface ' +
          'with tubes along the mesh edges (mode all|sharp). They show up in layout3d_read as ' +
          'kind:"gen" children of the shape; tweak them with update + params.',
        mesh:
          'bake {nodeId} replaces a shape/bool with kind:"mesh" (pos + faces). Mesh edits are ' +
          'index based: meshMove {nodeId, indices, delta}, meshExtrude {nodeId, faces, distance}, ' +
          'meshDelete {nodeId, faces}. layout3d_read gives verts/faces counts (pos only with ' +
          'detail:"full" and ≤512 verts); indices change after extrude/delete.',
      },
    },
    features: {
      /*
       * 手动节奏点（v5）。三条模型最容易猜错的：单位是秒、可以不等距、
       * 与 beatGrid 完全无关（写它不会改 BPM，也不会影响任何音频特征）。
       */
      beatMarks: {
        entity: 'Project.beatMarks',
        unit: 'seconds',
        sorted: true,
        uniform: false,
        snappedByTimeline: true,
        changesBeatGrid: false,
      },
      /*
       * 画面批注（v23，Issues）。模型最容易猜错的三条：①它是**批注、不进画面**
       * （改标记不会改变任何一帧的像素）；②坐标是 0..1 的**中心 + 尺寸**，不是像素；
       * ③`w` / `h` 分别按画面宽 / 高归一化，所以正方形是 `h = w * resW / resH`。
       */
      issues: {
        entity: 'Project.issues',
        readVia: 'get_scene.issues',
        writeVia: 'edit_issues',
        shape:
          '{ x, y, w, h, start, end, duration, color, note } — x / y are the CENTRE of the rectangle ' +
          'as 0..1 of the frame (0,0 = top-left), w / h are its size as 0..1 of width / height, ' +
          'start / end are SECONDS (end is exclusive), color is #rrggbb, note is the comment',
        pixelRect: 'get_scene.issues[].rect is the same rectangle in pixels (x, y, w, h)',
        visibility: 'the marker is drawn in the preview only while the playhead is inside [start, end)',
        defaultSize: ISSUE_DEFAULT_W,
        minSize: ISSUE_MIN_SIZE,
        minDuration: 'one frame (1 / fps)',
        maxNoteChars: ISSUE_MAX_NOTE,
        palette: [...ISSUE_COLORS],
        renders: false,
        timeline: 'a coloured line at `start`; dragging it moves the whole span, the end grips change `end`',
      },
      transitions: { sides: ['in', 'out'], transparentSide: true, shadowedBy: 'out' },
      /*
       * 笔记 / 计划（过程，不是工程数据）。模型最容易猜错的两条：①它们**不进工程、
       * 不进撤销、不进 `.artmatic` 包**（改它不算改工程）；②`plan.md` 的 `- [ ]` /
       * `- [x]` 清单是定时提醒与用户面板唯一认得的形状。
       */
      memos: {
        note: {
          path: 'agent/project.md',
          readVia: 'note_read',
          writeVia: 'note_write',
          maxChars: MEMO_MAX_CHARS.note,
          sections: ['Progress', 'Palette', 'Style', 'Traps'],
          injected: 'at the start of every turn (skipped while an identical revision is still in context)',
        },
        plan: {
          path: 'agent/plan.md',
          readVia: 'plan_read',
          writeVia: 'plan_write',
          maxChars: MEMO_MAX_CHARS.plan,
          checklist: '- [ ] / - [x] items; the count drives the periodic reminder and the plan panel',
          shots:
            'under ## Shots, one "### <start>–<end>s · <title>" heading per shot (seconds, end ' +
            'exclusive) plus `- key: value` lines; fields: ' +
            PLAN_SHOT_FIELDS.join(' / ') +
            ' (intent = deliberate rule-breaking, or none)',
          preview:
            'the active shot card is shown on the preview while the playhead is inside [start, end); ' +
            'the user can edit it there and toggle it from the preview bar',
          editableByUser: true,
        },
        affectsProject: false,
      },
      /*
       * three 片段（实验）。**这段契约是模型唯一的说明书** —— 它没有参数表可看、
       * 没有 UI 面板可参照，写歪了只会得到一块空白。所以整段原样给出去。
       */
      three: {
        entity: 'SourceClip.source = { type: "three", code }',
        writeVia:
          'add_clip({ kind: "three", code }) — inline; or add_clip({ kind: "three", ref: { plugin, name } }) — ' +
          'a program shipped by a plugin (edit the plugin and every clip using it changes). ' +
          'set_three_code only works on inline clips.',
        readVia:
          'get_scene → clips[].source.code (verbatim up to 16k chars; larger inline code comes ' +
          'back as codeChars/codeLines — read it with three_view / three_grep)',
        contract: THREE_CODE_CONTRACT,
        limits: {
          maxChars: THREE_CODE_MAX_CHARS,
          noImports: true as const,
          noAssets: true as const,
          noAddons: true as const,
        },
        determinism:
          'not guaranteed: exports and the preview may differ if the code uses Math.random() or ' +
          'accumulates per-call state instead of deriving from t',
        params: {
          declaredBy: 'params()' as const,
          shape:
            '[{ key, type: "range" | "select" | "checkbox" | "color" | "asset" | "text", label?, defaultValue, ' +
            'min?, max?, step?, options?, group?, rebuild?, visibleWhen? }]',
          types: ['range', 'select', 'checkbox', 'color', 'asset', 'text'],
          writeVia: 'set_params({ clipId, target: "source", params })',
          readVia: 'get_scene -> clips[].source.params (values); the schema is params() inside source.code',
          /*
           * 曲线键 = 参数键（与算法参数同一个 `clip.curves` 空间）。`rebuild:true`
           * 的参数不能关键帧：它们每帧变就等于每帧重建场景。
           */
          keyframable: 'range params with rebuild !== true; curve key = param key; set_curve writes them',
          uiEditable: true,
          controls:
            'controls(params) OPTIONAL pure function returns screen-aligned rects ' +
            '[{ id, label, rect: { x, y, w, h }, drag?: { x?, y?, w?, h? } }] in normalized picture ' +
            'coordinates (0..1); drag keys must be non-rebuild range params. Rendered by the three control page.',
        },
      },
      videoPreclip: { ranges: true, frameAccurate: true, activeRange: true },
      videoAudio: {
        embeddedByDefault: true,
        detachToTrack: true,
        linkLock: true,
        gainDb: [-60, 12],
        fades: true,
        // v15：片段级静音（set_clip_audio.muted）与轨道级静音（set_track.muted）。
        muted: true,
        trackMute: 'visual tracks only',
      },
      /*
       * 媒体导入（v7）。`import_media` 是「拿到音频的唯一办法」：`analyze_music` /
       * `estimate_beat_grid` 要的是工程里的音频**片段**，而不是某个文件。
       * `path` 只在能读盘的那一侧成立（桌面壳 / MCP 网关）。
       */
      mediaImport: {
        kinds: ['audio', 'image', 'video'],
        sources: ['url', 'path'],
        createsClip: true,
        maxBytes: MAX_AGENT_IMPORT_BYTES,
        dedupes: true,
      },
      /*
       * 片段级开关（`ClipBase.hidden`）。三条模型容易猜错的：①它**不删片段**，
       * 时间轴位置与参数全部保留（所以可以 A/B 一个效果）；②视觉片段与音频片段
       * 都认它，视频片段关掉后内嵌音轨也一起不出声；③它与轨道 `enabled` 是 AND。
       */
      clipVisibility: {
        field: 'hidden',
        appliesTo: ['source', 'effect', 'audio'] as const,
        keepsSpan: true,
        trackFlagIsAnd: true,
      },
      modulation: {
        entity: 'Project.modulators',
        scope: 'project',
        funcs: exprFunctions(),
        modes: ['add', 'mul'],
        shape: '{ key: [{ ref: modulatorId, gain: number, mode: "add" | "mul" }] } on ClipBase.mods',
        defaultGain: MOD_DEFAULT_GAIN,
        maxModulators: MAX_MODULATORS,
        cycleValue: 0,
      },
      /*
       * 变速（v14）。两条容易猜错的：①`set_clip_props({ speed })` 保持片段
       * 长度（只改「这段时间里放多少素材」），只有素材不够时才缩短；
       * ②负速度只能走关键帧曲线（静态字段必须为正）。
       */
      videoSpeed: {
        staticField: 'source.speed',
        curveKey: 'speed',
        range: [0.05, 100],
        negativeSpeed: 'curve-only',
        keepsClipLength: true,
        shrinksWhenSourceShort: true,
      },
      /*
       * 字幕（v24）。最容易猜错的三条：①它**不是排版文档**（没有 doc、没有
       * typo_* 工具），一行文字 + 一套字符样式；②px 是 1080 参考画布上的值，
       * 不是当前输出分辨率；③`text` 也在 set_params 的键表里，但**不在多选
       * 批量项里**（那是界面的事，这里照实给出全部键）。
       */
      subtitle: {
        sourceType: 'subtitle' as const,
        refHeight: SUBTITLE_REF_HEIGHT,
        textMax: MAX_SUBTITLE_TEXT,
        noSubEditor: true as const,
        style: SUBTITLE_PARAMS.map((p) => ({
          key: p.key,
          type: p.type,
          ...(p.min !== undefined ? { min: p.min } : {}),
          ...(p.max !== undefined ? { max: p.max } : {}),
          ...(p.step !== undefined ? { step: p.step } : {}),
          ...(p.options ? { options: p.options.map((o) => o.value) } : {}),
        })),
      },
      /*
       * 外部蒙版（v19）。两条 agent 容易猜错的：①它是**实例级**的，同一片段
       * 的两个模块可以吃不同来源；②`kind: 'clip'` 会把被引用片段拉进这一帧
       * 的渲染序（是一次真实的额外渲染），不是「拿一张已有的图」。
       */
      mask: {
        inputKey: 'mask',
        kinds: ['clip', 'asset', 'none'],
        channels: [...MASK_CHANNELS],
        invert: 'optional boolean (default false): use 1 - value for the selected channel (inverted luma / alpha / r / g / b)',
        maxDepth: MAX_MASK_DEPTH,
        cycleRejected: true,
        /**
         * 两种用法，按**特效**分：`composite`（缺省，所有特效）在链上做
         * `mix(输入, 输出, mask)` —— 也就是「只在这一块生效」；`input` 是那个特效
         * 自己把 `u_mask` 当输入解释（色相选取用它收窄键）。agent 不需要区分，
         * 只要知道「每个特效都能接」。
         */
        modes: ['composite', 'input'],
        defaultMode: 'composite',
        shape: "set_params({ mask: { kind: 'clip', clipId, channel, invert? } | { kind: 'asset', assetId, channel, invert? } | { kind: 'none' } | null })",
      },
      /*
       * 粒子（v21）。`gpu-sim` 是第五型生成器：状态在 GPU 纹理里，
       * 所以 `volatile` 列出的键改了不重建模拟，其余键改了会从第 0 帧重放。
       * 单位写在这里，模型才不会把 `rate`（步/秒）当成发射数量。
       */
      particles: {
        generator: 'particles',
        kinds: ['gpu-sim'],
        presets: PARTICLE_PRESETS.map((p) => p.id),
        assetParams: [...PARTICLE_ASSET_KEYS],
        assetAccept: 'image',
        assetEmptyValue: '',
        channels: [...PARTICLE_CHANNELS],
        groups: [...PARTICLE_GROUPS],
        units: {
          count: 'particles (clamped by machine capacity)',
          rate: 'simulation steps per second',
          life: 'seconds',
          speed: 'world units per second',
          gravityX: 'world units per second squared',
          gravityY: 'world units per second squared',
          gravityZ: 'world units per second squared',
          pointSize: 'pixels at 480p reference height',
          direction: 'degrees',
          camYaw: 'degrees',
          camPitch: 'degrees',
          opacity: '0..1',
          emitThreshold: '0..1',
        },
        presetMerge: 'overlay',
        maxParticlesFrom: 'capacity',
      },
      /*
       * 流体（`gpu-sim` 的第二个使用者）。与粒子同型但一张表解释不清的三件事：
       * `rate` 是**模拟步/秒**（不是注入速度）、`force` 的单位是「域高度/秒」、
       * `simRes` 是**质量档**（16:9 域的高度）而不是输出分辨率。
       * `stateParams` 是「改了会从第 0 步重放」的那一批 —— 它们写进 dye / velocity。
       */
      fluid: {
        generator: 'fluid',
        kinds: ['gpu-sim'],
        assetParams: ['maskAsset'],
        assetAccept: 'image',
        assetEmptyValue: '',
        channels: [...FLUID_MASK_CHANNELS],
        motions: [...FLUID_MOTIONS],
        simResOptions: [...FLUID_SIM_RES_OPTIONS],
        units: {
          rate: 'simulation steps per second',
          simRes: 'domain height in pixels (quality tier, 16:9 domain)',
          force: 'domain heights per second',
          radius: 'fraction of the domain height',
          inject: 'dye concentration added per step, in 0..2',
          brightness: 'dye value per injection, 0..2',
          curl: 'vorticity strength, texel/s²',
          pressureIter: 'Jacobi iterations per step',
          velDissipation: '1/seconds (per-second decay rate)',
          dyeDissipation: '1/seconds (per-second decay rate)',
          hue: '0..1 hue wheel',
          hueSpread: '0..1 spread across nozzles',
          hueShift: '-0.5..0.5 hue wheel turns (render only)',
        },
        stateParams: fluidStateKeys(),
        volatileParams: [...FLUID_VOLATILE_KEYS],
      },
    },
  };

  if (wantAll) {
    cached = out;
    cachedRevision = revision;
    cachedDetail = detail;
  }
  return out;
}

/* --------------------------------------------------------- 排版能力清单 */

/**
 * 排版侧的能力清单：图形种类、22 个程序化生成器、配色方案、可控属性。
 *
 * 与特效清单同理：`params` 是 agent 唯一能知道自己「能调什么」的地方。
 * **纯函数**（自定义配色由调用方传进来），可以在单测里跑。
 */
export function getTypographyCapabilities(
  custom: readonly TypographyTheme[] | null,
  fonts?: FontInventory,
): TypographyCapabilities {
  return {
    shapeKinds: [...SHAPE_KINDS],
    shapeParams: Object.fromEntries(SHAPE_KINDS.map((k) => [k, shapeParamSupport(k)])),
    /*
     * 单位说明是**能力清单的一部分**，不是注释：参数表只给区间与默认值，
     * 而 agent 真正会猜错的是「0.1 是比例还是 10px」。写在这里的每一条都
     * 对应一个会静默出错的实际语义（见 typography/shapes.ts）。
     */
    units: {
      frame:
        'x / y / w / h are document pixels (top-left origin). rot is RADIANS, ' +
        'rotated around the box centre. w / h are the unrotated box.',
      canvas:
        '`typo_set_canvas_size({ size })` is `doc.size` in pixels (the design resolution, >= 2). ' +
        '`scaleContent:true` also rescales every element (frame / font size / letter spacing / ' +
        'stroke width / shadow / blur / 3D px) by w-ratio and h-ratio — that is "change the ' +
        'format". `scaleContent:false` only changes the canvas: elements keep their pixel ' +
        'positions, so the composition shifts and anything outside is cropped.',
      groupBox:
        'A typography group owns one backing box: fill (Paint), stroke (Stroke or null), radius ' +
        '(px) and padding (px, the shell is this much larger than the members). `typo_update_group` ' +
        'takes `{ name, fill, stroke, radius, padding }`; `stroke:null` removes the border.',
      shapeRadius:
        'corner / vertex radius in document px (not a ratio). On `notched-rect` it is the ' +
        'quarter-circle cut at each corner.',
      shapeCorners:
        '`corner-rect` only: four per-corner radii in document px as [top-left, top-right, ' +
        'bottom-right, bottom-left]. Exactly four numbers; missing / extra entries are dropped.',
      shapeInner:
        'wall thickness in document px (not a ratio). Default = short side × 0.1 for ' +
        '`frame`, × 0.18 for `ring`; clamped so the hole cannot collapse. On `crescent` it is ' +
        'the moon body width at mid-height (px).',
      shapeSides: 'vertex count (3..64). Only polygon / star use it.',
      shapeWaist: 'star valley radius as a ratio of the outer radius (0..1).',
      shapeAngle:
        'degrees (1..360). `pie` = sweep from 12 o\'clock; `arc` = open arc length; ' +
        '`chord` = included arc angle of the circular segment.',
      generator:
        'Generator params are authored in a 0..100 square box that is then stretched to ' +
        'the element frame. Length-like values (width / tickWidth / bandWidth / gaps in ' +
        'the bar generators) are in that box: on a square frame 1 ≈ 1% of the side; on a ' +
        'non-square frame x distances scale with the frame width and y distances with the ' +
        'height, so the pattern is stretched rather than letterboxed. Values whose range ' +
        'is 0..1 are ratios of that box. Per-generator `notes` flag the cases where a ' +
        'parameter is clamped or scaled differently. **Paint generators with `fill`**: ' +
        'their path is a set of closed shapes, so a `stroke` traces every outline and, at ' +
        'bar widths below ~1 box unit, neighbouring outlines merge into a solid block.',
      text:
        'fontSize is px. letterSpacing is px (NOT em): 8 means 8px between glyphs. ' +
        'lineHeight is a MULTIPLIER of fontSize (1.2 = 120%), not px. fontWeight is 100..900. ' +
        'glyphStroke.width and boxStroke.width are px. Element `shadows[]` (drop-shadow) dx / dy / blur ' +
        'are DOCUMENT PX; text `style.shadow` (text-shadow, one object or an array) dx / dy / blur are ' +
        'MULTIPLES OF fontSize (0.05 = 5% of the font size; e.g. default { dx: 0, dy: 0.045, blur: 0.09 }), ' +
        'not px — resizeDocument is a no-op for it because it follows fontSize. ' +
        'rot on a frame is radians, but a text element has no rotation field of its own — ' +
        'frame.rot is the only rotation and it is applied around the box centre. ' +
        'autoHeight:true (default) means the box width is fixed and the height follows the text; ' +
        'text is no longer clipped vertically, and typo_measure treats overflowY as 0 (frame.h is a hint). ' +
        'writingMode is "horizontal-tb" (default) or "vertical-rl" (columns top-to-bottom, right-to-left; ' +
        'autoHeight is ignored when vertical — frame.h is the column length; text-outline rejects vertical). ' +
        'Inline rich text lives in `runs: [{ text, style? }]`; style keys are fontFamily / fontSize (px) / ' +
        'fontWeight / fontStyle / letterSpacing (px) / color / textDecoration / highlight — anything ' +
        'omitted inherits the element style. `runs` is only returned when a run overrides something; ' +
        'otherwise send `text`.',
      layout:
        '`typo_layout` margin is DOCUMENT PX. align (target:"canvas"), grid, row and column accept margin; ' +
        'align to the canvas touches the edge when margin is omitted, while grid / row / column default to ' +
        `round(min(doc.size.w, doc.size.h) × ${DEFAULT_MARGIN_RATIO}) (65 at 1920×1080) — pass ` +
        '`margin: round(min(w, h) × 0.06)` (or wider) when aligning to keep a safe margin. ' +
        'target:"selection" ignores margin. gap is document px (row/column/grid default = short side × 0.03).',
      shapePath:
        '`path` is only read when `shape:"svg"`. Default coordinate space is 0..100 authored and ' +
        'stretched to the frame; `pathUnit:"px"` means the path is already in the element\'s own ' +
        'pixel box (text-outline paths need this — 0..100 would stretch their stroke). Writing ' +
        '`path` drops the generator binding (`gen`), i.e. it bakes the shape.',
      transform3d:
        'Element-level 3D. perspective is px (0 = orthographic); translate is px (z = depth); ' +
        'rotate / skew are DEGREES; scale is a multiplier; origin is 0..1 of the element box ' +
        '(CSS transform-origin). Order is FIXED: perspective → translate3d → rotateX → rotateY → ' +
        'rotateZ → skewX → skewY → scale3d (rotate.z adds to frame.rot, both are around Z). ' +
        'On a patch it MERGES (send only the sub-objects you want to change); null removes 3D. ' +
        'Note transform-origin is per element, so several tilted elements in one row each need ' +
        'their own transform3d. Combine with shadows carefully: filter makes preserve-3d flat.',
      camera:
        '`typo_set_camera({ camera })` sets the BASE pose of the document-level camera: x / y are pan ' +
        'in document px from the canvas centre (+x = the camera looks right, so depth>0 elements slide ' +
        'LEFT), zoom is magnification 0.05..40, rot is roll in DEGREES (not radians). Fields MERGE; ' +
        'null (or an identity pose) removes it. It never ' +
        'resizes the layer: the typography bitmap always covers doc.size, so anything the parallax ' +
        'pushes outside the canvas is cropped by the canvas edge. Elements that are not inside the ' +
        'frame after the camera transform are simply out of frame.',
      cameraTracks:
        'Any camera channel can be keyframed with `typo_set_camera_animation({ channel, keys })`, ' +
        'channel = "x" | "y" | "zoom" | "rot". keys = [{ t, v, ease? }]: t is ABSOLUTE SECONDS inside ' +
        'the clip (0 = clip start), v is in that channel\'s unit (px / magnification / DEGREES). The ' +
        'call REPLACES the whole key list of that channel; null or [] deletes the track. A channel ' +
        'with keys IGNORES the base pose from `typo_set_camera`; channels without keys keep the base. ' +
        'Values hold before the first key and after the last. Read them back from ' +
        '`get_typography_doc → cameraTracks` (same shape you write), and note the typography clip ' +
        'becomes animated (rasterised per frame) once any channel has keys.',
      depth:
        '`depth` on an element is 0..1 and only matters while a camera is set: 0 (default) = ' +
        'infinitely far, it does not move at all; 1 = glued to the camera (zoom / pan / roll apply ' +
        'fully, so it looks unchanged relative to the camera); in between = a linear blend, which is ' +
        'where the parallax comes from. A whole text block has ONE depth (split it into several text ' +
        'elements if you need layers inside a block). depth:null removes the field. Map px of pan to ' +
        'px of movement: an element at depth d moves by d × zoom × pan.',
      paint:
        'Paint.colors accept hex or theme slots (@accent1 / @dk1 / @lt1 ...). linear.angle is ' +
        'DEGREES (0 = left→right). stop.offset is 0..1 along the gradient. texture.scale is a ' +
        'multiplier of the pattern cell, texture.thickness is in document px.',
      defaults:
        'Elements created by the agent start EMPTY: shapes and generated shapes get ' +
        'fill {kind:"none"} and stroke null unless you pass them, so nothing is drawn by ' +
        'accident (the editor UI uses a solid accent fill for hand-made shapes — do not ' +
        'rely on that here). Text gets the document text style (default color = theme text ' +
        'slot). No animation is attached unless you pass `animation` / `animations`.',
    },
    generators: SVG_GENERATORS.map((g) => ({
      id: g.id,
      group: g.group,
      name: tr(g.labelKey),
      defaultSeed: g.defaultSeed,
      ...(g.aspect === undefined ? {} : { aspect: g.aspect }),
      ...(g.notes ? { notes: g.notes } : {}),
      params: serializeParams(g.params),
    })),
    themes: themeIds(custom).map((id) => {
      const builtin = BUILTIN_THEMES.find((t) => t.id === id) ?? null;
      const c = custom?.find((t) => t.id === id) ?? null;
      const theme = builtin ?? c;
      const name = theme?.name ?? (theme?.labelKey ? tr(theme.labelKey) : id);
      return {
        id,
        name,
        builtin: Boolean(builtin),
        description: paletteDescription(theme),
        roles: paletteRoleColors(theme ?? BUILTIN_THEMES[0]!),
        colors: { ...(theme?.colors ?? {}) },
      };
    }),
    themeSlots: [...THEME_SLOTS],
    paletteRoles: [...PALETTE_ROLES],
    paletteRoleSlots: { ...PALETTE_ROLE_SLOTS },
    defaultFontFamily: DEFAULT_FONT_FAMILY,
    fonts: fonts ?? buildFontInventory({ os: 'other' }),
    paintKinds: ['none', 'solid', 'linear', 'radial', 'texture'],
    texturePatterns: TEXTURE_PATTERNS.map((p) => p.id),
    mixBlends: MIX_BLENDS.map((b) => b.id),
    imageFits: ['fill', 'contain', 'cover', 'none'],
    images: {
      adjust: {
        brightness: '-100..100 (0 = unchanged)',
        contrast: '-100..100 (0 = unchanged)',
        saturation: '-100..100 (-100 = greyscale)',
        sharpen: '0..100 (0 = off)',
        soften: '0..100 (0 = off)',
        curves:
          '{ master?, r?, g?, b?: [{ x, y }] } — up to 16 points per channel, both coordinates ' +
          '0..1, piecewise LINEAR (what the editor draws). master runs first, then the channel. ' +
          '`curves: null` clears every channel.',
      },
      recolor:
        '{ color, shadow, amount 0..1 } — maps LUMINANCE onto the gradient shadow(luminance 0) → ' +
        'color(luminance 1) and mixes it with the original by `amount`. Both colours are #rrggbb ' +
        'hex (NOT theme refs — CPU pixel processing; resolve a theme slot to its hex first). ' +
        'amount 0 = no effect (the colours are kept, so dragging the strength back up restores them).',
      border:
        '{ color, width } — width in document px, drawn INSIDE the image (the frame does not grow). ' +
        '`color` accepts #rrggbb or a theme ref (@accent1 / @dk1 ...). width 0 / null removes it.',
      filter: {
        form:
          '{ id, amount 0..1, shadow?, highlight? } — one preset at a time (`null` removes it). ' +
          '`shadow` / `highlight` are #rrggbb hex colours (optional, duotone only; default deep ' +
          'indigo #1a2348 → warm orange #ffb060). Spatial presets ' +
          '(blur / sharpen / mosaic / sketch / neon / emboss / halftone) are applied at a raster ' +
          'capped to 2048 px on the long edge; colour presets run at full resolution.',
        ids: IMAGE_FILTERS.map((f) => f.id),
      },
      key:
        'Chroma key { color #rrggbb, tolerance?, softness?, spill? } — colour must be #rrggbb hex ' +
        '(resolve theme refs first). Fields MERGE; `key: null` removes it.',
      quad:
        'Perspective corners { tl, tr, br, bl }, each [x, y] in 0..1 of the element frame (origin ' +
        'top-left, before frame.rot). A degenerate (zero-area) quad is rejected; `quad: null` ' +
        'removes it, and the identity corners { tl:[0,0], tr:[1,0], br:[1,1], bl:[0,1] } reset it.',
      crop:
        'crop is { x, y, w, h } as SOURCE ratios (0..1, (0,0) = top-left of the original image); ' +
        '`crop: null` restores the full image. Setting an aspect ratio through the UI also switches ' +
        '`fit` to "cover" so the crop window fills the frame — writing `crop` yourself does not change `fit`.',
      imageFill:
        'Shapes may take `imageFill: { assetId, fit: "fill" | "contain" | "cover" }` — the shape ' +
        'path clips that picture (this is what "crop to shape" produces). While imageFill is set ' +
        'the path `fill` is IGNORED (a solid fill would cover the picture); set `fill` with a ' +
        '`kind` or `imageFill: null` to go back to a normal fill.',
      geometry:
        'Use `typo_image_op({ op, elementIds, ... })` for the image geometry ribbon ' +
        'actions: crop-aspect { ratio } (source width/height, centered window; needs stored asset ' +
        'pixel size; contain/none fit becomes cover), crop-reset (restore full image), ' +
        'crop-box { elementIds:[one], box:{x0,y0,x1,y1} } (element-local px drag crop — shrinks the ' +
        'frame to the box and writes the matching crop), clip-shape { shape } (in-place image → ' +
        'shape + imageFill cover, keeping id/animations/group; shape is a preset key: rect, ' +
        'round-rect, corner-rect, notched-rect, ellipse, triangle, pentagon, hexagon, octagon, ' +
        'star5, star6, trapezoid, parallelogram, diamond, pie, arc, chord, crescent, ring, frame, ' +
        'arrow; line rejected), align-canvas { mode: center | center-h | center-v | fit | fill | ' +
        'stretch }. Returns { elementIds, changed } (actually modified ids).',
    },
    /*
     * 图标（Lucide）。**必须在能力清单里出现**：模型只信这张表，缺了它就会拿手写
     * path 去凑图标、或者用文字近似（「画个箭头」）。
     */
    icons: {
      tool: 'typo_add_icons',
      search:
        'typo_search_icons({ query }) — English keywords against kebab-case names ("arrow up" hits ' +
        'arrow-up-big); multi-word is AND; ranking = prefix hit first, then shorter name. An empty ' +
        'query lists names from the start of the alphabet; queries without latin letters (CJK) ' +
        'return EMPTY, so translate the concept into English first. Icons from other libraries do ' +
        'not exist here — only what the search returns can be inserted.',
      naming:
        'The element NAME is the icon name ("arrow-up") — that is also how you read back which ' +
        'icon an element is (get_typography_doc / typo_measure); the shape carries no icon id.',
      defaults:
        'Icons arrive as ordinary shape:"svg" elements with fill {kind:"none"} and a solid stroke ' +
        '(default accent color) at width ICON_STROKE_WIDTH = 100/12 in the 0..100 authored box — ' +
        'visually the same weight as Lucide. Override with `stroke` at insert time or patch it ' +
        'later. Do NOT give an icon a solid fill: the path is a stroked outline, filling it merges ' +
        'all sub-paths into one blob.',
      layout:
        'One icon sits centred at 30% of the canvas short side (the shape default). Several icons ' +
        'are laid out as a near-square grid with one frame each. `frame` on typo_add_icons applies ' +
        'only when exactly one name is passed.',
    },
    textAligns: ['left', 'center', 'right', 'justify'],
    textVAligns: ['top', 'middle', 'bottom'],
    strokeStyles: ['solid', 'dashed', 'dotted'],
    /*
     * 动画清单。**预设名必须列出来**：模型猜 `slide-in-up` / `slideInUp` 的命中率
     * 大约是掷硬币，而猜错的表现是「动画没生效、也没有任何报错」。
     */
    animations: {
      presets: ANIM_PRESETS.map((p) => ({
        id: p.id,
        duration: p.duration,
        easing: typeof p.easing === 'string' ? p.easing : 'cubic-bezier',
        ...(p.params ? { params: p.params } : {}),
      })),
      /*
       * 结构化轨道（首选形态）。这张表必须写形状与单位：模型不会说「做不到」，
       * 它会拿 `at` 当秒用、或者把两个属性塞进一条动画（后写的那个静默无效）。
       */
      tracks: {
        form: '{ prop, keys: [{ t, v, ease? }], loop?, easing?, direction?, fill? }',
        prop:
          'x | y | sx | sy | rot | opacity | blur, or ANY CSS property name in kebab-case ' +
          '("letter-spacing", "clip-path", "color", "transform"). ONE animation animates ONE ' +
          'property — to make properties start at different times, send several animations ' +
          '(mode:"add"); never animate the same property twice on the SAME target layer.',
        target:
          'box (default) = the whole element box, so the text-box fill and border move too ' +
          '(clip-path clips the box, rot spins the whole block). content = only the text / svg / ' +
          'image itself (the text-box background stays still) — use it only when that is what you ' +
          'want. Omitted = box.',
        channels: ANIM_CHANNELS.map((id) => ({
          id,
          unit: CHANNEL_META[id].unit,
          identity: CHANNEL_META[id].identity,
        })),
        keys: {
          t: 'ABSOLUTE SECONDS from the clip start (not 0..1, not frames) or { beat: n }',
          v: 'number for channels (px / factor / degrees / 0..1), raw CSS string for any other property',
          ease: 'easing of the segment starting at this key (keyword or [x1,y1,x2,y2]); omit to inherit',
          color:
            'optional #rrggbb marker colour for the keyframe list in the editor — purely visual, ' +
            'it never reaches the style sheet',
        },
        derived:
          'delay = first key, duration = last key − first key. Passing delay / duration does not ' +
          'change the timing of a track (move the keys instead).',
        valueGate:
          'custom property values reject ; { } < > url( and !important (they would escape the ' +
          "element's style rule); custom property names must be kebab-case and cannot be animation-*",
      },
      easings: ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier(x1,y1,x2,y2)'],
      directions: ['normal', 'reverse', 'alternate', 'alternate-reverse'],
      fills: ['none', 'forwards', 'backwards', 'both'],
      keyProps: ['opacity', 'x', 'y', 'sx', 'sy', 'rot', 'blur'],
      maxKeys: 20,
      customCss: {
        field: 'css',
        forms: [
          'one or more `@keyframes <name>{ … }` blocks plus ONE top-level `animation: <name> <duration> …;` shorthand (comma-separate several)',
          'a bare keyframes body, e.g. `from{opacity:0}to{opacity:1}` (legacy form; timing comes from duration / delay / loop / easing)',
        ],
        rejects:
          'Top-level selectors, @import / @charset / @namespace, HTML tags and position tricks are ' +
          'rejected — a custom animation can only ever affect the element it is attached to. Names ' +
          'are namespaced per element, so two elements may both define `@keyframes pulse`.',
        anyProperty:
          'Any animatable CSS property works (transform / 3D rotate / filter / color / clip-path / ' +
          'letter-spacing / background-position …). Use it whenever `keys[]` cannot express the ' +
          'motion — do not approximate a 3D flip with scale.',
      },
      note:
        '`duration` / `delay` are SECONDS. Two time units exist and they are NOT the same: the ' +
        'structured form (`prop` + `keys[]`) uses `t` = ABSOLUTE seconds from the clip start, ' +
        'while the legacy `keys[].at` is 0..1 of the animation. `{ beat: n }` is accepted in both ' +
        'and is converted with the project BPM. Key props: x / y are px offsets, sx / sy are scale ' +
        'factors, rot is DEGREES, blur is px, opacity is 0..1. Animations live in the document and ' +
        'are evaluated by the same clock as everything else, so they render in exports too. The ' +
        'read-back shape (what `get_typography_doc` returns: `prop` + `keys`, `iterations` instead ' +
        'of `loop`) is accepted verbatim, so a document can be read, edited and written back ' +
        'without losing animations.',
    },
    /* 格式刷 / 动画刷（`typo_copy_style`）：一次调用刷一批，一笔撤销。 */
    styleCopy: {
      tool: 'typo_copy_style({ clipId?, sourceId, targetIds[], what? })',
      what: [
        'format (default): fill, stroke, radius, text style, image processing (fit / crop / key / quad / adjust / recolor / border / filter), shadows, blur',
        'animation: replaces the targets\' animations with copies of the source\'s (new ids; an empty source clears them)',
      ],
      mapping:
        'A shape\'s `fill` / `stroke` lands on a text box\'s `boxFill` / `boxStroke` and vice versa, ' +
        'so painting a shape onto a text box gives the box the same background and border.',
      skips:
        'Fields the TARGET kind does not have are silently skipped (a shape has no fit / crop, a ' +
        'text box has no radius). `changed: 0` means nothing differed — not an error.',
      notCopied:
        'Content (runs, assetId), geometry (frame, transform3d), opacity and blend are NEVER copied: ' +
        'this is an appearance painter, not a duplicate.',
    },
    scripts: {
      fields: ['id', 'name', 'code', 'enabled', 'targets', 'needs'],
      form:
        '`code` is the body of a SYNCHRONOUS function; `ctx` is in scope (do not write `(ctx) => {}`). ' +
        'Statements only — `return` is allowed but its value is ignored (a Promise is rejected).',
      context: {
        t: 'seconds, local to the clip (negative during the first half of a transition)',
        frame: 'round(t * fps)',
        fps: 'project fps',
        duration: 'clip duration in seconds',
        w: 'document width in px',
        h: 'document height in px',
        seed: 'project seed (pass it to derive your own noise)',
      },
      element: {
        'el(id)': 'handle for one element, or null if it is not rendered',
        'els(kind?)': 'handles for every visible element (optionally filtered by kind)',
        style: 'style({ "css-property": "value" }) — numbers are stringified; null removes',
        transform:
          'transform({ x, y, rotate, scale, skew }) — x/y in document px, rotate/skew in DEGREES, ' +
          'scale number or { x, y }; composed INSIDE the element animation layer',
        opacity: 'opacity(0..1)',
        visible: 'visible(boolean)',
        attr: 'attr(name, value) on the content node (svg / text box / image wrapper)',
        path:
          'path(d) — shape:"svg" only; the string uses the pathUnit of that element ' +
          '(percent = 0..100 authored box, px = element box)',
        var: 'var("--name", value) — CSS custom property (must start with --)',
        canvas:
          'canvas() — the 2D context of the pre-built canvas of the element (needs:["canvas"]), ' +
          'already cleared and reset for this frame; null if the element has no canvas',
        box: 'box() — { x, y, w, h, rot } of the unrotated element frame in document px',
        d: 'the AUTHORED path string of a shape:"svg" element (null otherwise)',
      },
      chars: {
        length: 'one entry per character (newlines included); empty unless needs:["chars"]',
        index: '0-based index and `count` (total characters in that element)',
        char: 'the character itself (read-only)',
        style: 'style(decls) on that character span',
        transform: 'transform({ x, y, rotate, scale, skew }) on that character span',
        opacity: 'opacity(0..1) on that character span',
      },
      helpers: {
        'rand(i)': 'deterministic random in [0,1) — same frame + script + i gives the same value',
        'ease(name, x)': 'name: linear | in | out | in-out; x is clamped to 0..1',
        clamp: 'clamp(v, min, max)',
        lerp: 'lerp(a, b, k)',
        smoothstep: 'smoothstep(edge0, edge1, x)',
        'morph(a, b, k)': 'interpolates two SVG `d` strings (equal segment counts are resampled)',
        hsl: 'hsl(h, s, l) -> "hsl(h s% l%)"',
        log: 'log(...) — only reaches the console when script debugging is on',
      },
      needs: {
        chars:
          'builds one inline-block span per character for the targeted text elements; ' +
          'this disables ligatures/kerning there and PAUSES while that text is being edited',
        canvas:
          'inserts a 2D canvas sized to the element, painted UNDER the element content',
        targets:
          'needs apply to `targets` (element ids) only; omit targets = every element. ' +
          'needs never limits ctx.el(id) — it only decides which DOM extras are built.',
      },
      limits: {
        maxScripts: SCRIPT_LIMITS.maxScripts,
        maxCodeChars: SCRIPT_LIMITS.maxCodeChars,
        maxTotalCodeChars: SCRIPT_LIMITS.maxTotalCodeChars,
        maxWritesPerFrame: SCRIPT_LIMITS.maxWrites,
        softMs: SCRIPT_LIMITS.softMs,
        hardMs: SCRIPT_LIMITS.hardMs,
      },
      templates: SCRIPT_TEMPLATES.map((t) => ({
        id: t.id,
        name: resolveLabel(t.labelKey, tr) || t.labelKey,
        needs: [...t.needs],
      })),
      running:
        'Scripts are OFF by default (a global user preference): while off the document renders ' +
        'EXACTLY as if it had no scripts, and exports contain no script effects. Do not claim the ' +
        'effect is visible — tell the user to enable "run typography scripts", then re-render.',
      rules:
        'Stateless per frame: the same t must produce the same pixels (backwards seeking replays ' +
        'from scratch; nothing accumulates). Math.random / Date.now / performance.now / fetch / ' +
        'timers / storage are shadowed and throw. No await, no async, no node creation, no layout ' +
        'reads, no network or files. Scripts only change the presentation layer — they never write ' +
        'documents, z-order, groups or colors.',
    },
    /* 手绘风格（`typo_hand_drawn`）：一次性几何改写，不是可回退的参数。 */
    handDrawn: {
      tool: 'typo_hand_drawn({ clipId?, elementIds[], amplitude?, wavelength?, seed? })',
      what:
        'Perturbs a shape outline with smooth random wobble (sketch / hand-drawn look). The result is ' +
        'BAKED: the element becomes shape:"svg" with a pathUnit:"px" path, shape params and the ' +
        'generator binding are cleared, but id / fill / stroke / animations / group survive.',
      units:
        'amplitude = max displacement in document px (default ≈ short side × 0.026, clamped 1.4..8); ' +
        'wavelength = noise period in px (default ≈ short side × 0.5, 24..120); seed reproduces the ' +
        'same wobble (omit = a fresh one per element).',
      holes:
        'Holes stay holes: each point\'s displacement is clamped by 0.42 × its distance to the nearest ' +
        'non-adjacent edge, so a ring / frame / glyph outline cannot cross itself. evenOdd is preserved.',
      repeat:
        'Calling it again on the same elements keeps adding wobble (the path is already baked). ' +
        'Text and image elements are skipped. `elementIds` must name at least one shape.',
    },
    layoutOps: ['align', 'distribute', 'grid', 'row', 'column'],
    alignAxes: [
      'left',
      'center-h',
      'right',
      'top',
      'middle',
      'bottom',
      'distribute-h',
      'distribute-v',
    ],
  };
}

/** `get_typography_capabilities` 可分段读取的顶层段键（与 TypographyCapabilities 同步）。 */
export const TYPOGRAPHY_CAPABILITY_SECTIONS = [
  'shapeKinds',
  'shapeParams',
  'units',
  'generators',
  'themes',
  'themeSlots',
  'paletteRoles',
  'paletteRoleSlots',
  'defaultFontFamily',
  'fonts',
  'paintKinds',
  'texturePatterns',
  'mixBlends',
  'imageFits',
  'images',
  'icons',
  'textAligns',
  'textVAligns',
  'strokeStyles',
  'animations',
  'styleCopy',
  'scripts',
  'handDrawn',
  'layoutOps',
  'alignAxes',
] as const satisfies readonly (keyof TypographyCapabilities)[];

export type TypographyCapabilitySection = (typeof TYPOGRAPHY_CAPABILITY_SECTIONS)[number];

function cleanKeys(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const key = item.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * 按段裁剪排版能力清单（纯函数）。
 *
 * 完整 JSON 58k+ 字符，超过工具结果 20k 的硬截断（会把某个生成器的参数表
 * 从中间剪断，返回非法 JSON）。所以：
 *  - 没给 `sections`（且没给 `generatorIds`）→ 只返回索引（段键 + 各段字数）；
 *  - 给了 `sections` → 只返回这些顶层键，其余省略；
 *  - `generatorIds` 过滤 generators 段（也可单独传它，等价于只要 generators）。
 *
 * 未知段名不静默忽略：报错并带回合法段名，模型才能改对。
 */
export function selectTypographyCapabilities(
  caps: TypographyCapabilities,
  opt: TypographyCapabilitiesQuery = {},
):
  | { ok: true; data: TypographyCapabilitiesView }
  | { ok: false; message: string; unknown: string[]; validSections: readonly string[] } {
  const requested = cleanKeys(opt.sections);
  const unknown = requested.filter((key) => !(TYPOGRAPHY_CAPABILITY_SECTIONS as readonly string[]).includes(key));
  if (unknown.length) {
    return {
      ok: false,
      message: `Unknown typography capability section(s): ${unknown.join(', ')}. Valid sections: ${TYPOGRAPHY_CAPABILITY_SECTIONS.join(', ')}`,
      unknown,
      validSections: TYPOGRAPHY_CAPABILITY_SECTIONS,
    };
  }
  const generatorIds = cleanKeys(opt.generatorIds);
  const keys = requested.length ? requested : generatorIds.length ? ['generators'] : [];
  if (!keys.length) {
    const index: TypographyCapabilitiesIndex = {
      index: true,
      totalChars: JSON.stringify(caps).length,
      sections: TYPOGRAPHY_CAPABILITY_SECTIONS.map((key) => ({
        key,
        chars: JSON.stringify(caps[key]).length,
      })),
      note:
        'Full output exceeds the tool result limit. Call get_typography_capabilities({ sections: [...] }) ' +
        'to fetch only the sections you need (request one or two at a time; generators is the largest, ' +
        'narrow it with generatorIds).',
    };
    return { ok: true, data: index };
  }
  const out: Partial<TypographyCapabilities> = {};
  for (const key of keys as TypographyCapabilitySection[]) {
    if (key === 'generators') {
      const filtered = generatorIds.length
        ? caps.generators.filter((g) => generatorIds.includes(g.id))
        : caps.generators;
      out.generators = filtered;
    } else {
      (out as Record<string, unknown>)[key] = caps[key];
    }
  }
  return { ok: true, data: out };
}

/** 生成器默认参数（`add_generated_shape` 省略 params 时用）。 */
export function svgGenDefaults(id: string): Record<string, number | string> {
  const spec = SVG_GENERATORS.find((g) => g.id === id);
  return spec ? defaultsOf(spec) : {};
}
