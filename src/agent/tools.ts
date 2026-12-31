/**
 * tools.ts — 应用内 Agent 的**工具表**（模型看得见的唯一清单）。
 *
 * ## 与 MCP 的关系
 *
 * `mcp/tools.mjs` 是同一批能力的网关侧声明（它还多一层 MCP 协议适配）。
 * 两边**名字集合必须一致**（应用内用短名，网关加 `artmatic_` 前缀），由
 * `tests/unit/agent-tools-parity.test.ts` 钉住 —— 加工具时忘了一边会立刻变红。
 *
 * ## `writes` 字段
 *
 * 会话层据此决定「这一轮要不要包事务」，以及面板上要不要提示「已修改 N 处」。
 * 漏标的后果是撤销栈里多出几条中间记录 —— 不报错，但用户按 Ctrl+Z 时会
 * 落到一个自己没见过的状态。
 *
 * @remarks
 *
 * ## 为什么描述是英文
 *
 * 这些句子是**给模型读的 API 文档**，不是界面文案（工具卡的标题走 i18n 的
 * `agent.*`）。英文与代码里的 GLSL / 类型名同语言，模型对「uniform / clip /
 * keyframe」这类词的对齐更稳；也避免 `i18n.test.ts` 把几十条指令当成
 * 「未抽取的界面文案」。
 */

export type ToolParamKind =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'size'
  | 'scalars'
  | 'frameRange'
  | 'curve'
  | 'json'
  | 'stringArray'
  | 'numberArray';

export interface ToolParam {
  key: string;
  kind: ToolParamKind;
  desc: string;
  required?: boolean;
  enum?: readonly string[];
  /**
   * `kind:'json'` 的真实 JSON Schema 片段（`properties` / `items` / `required` …）。
   * 缺省时 `json` 只能退化成「任意 JSON」—— 模型看得见字段名与否全凭散文描述。
   */
  schema?: Record<string, unknown>;
}

export interface ToolSpec {
  /** 应用内短名。MCP 侧是 `artmatic_` + 这个名字。 */
  name: string;
  description: string;
  params: ToolParam[];
  /** 会改动工程（会话层据此包事务 / 计数）。 */
  writes: boolean;
  /**
   * 工具集自身的元工具（`toolsets` / `use_toolset`）：永远公布，不属于任何组，
   * 也不计入组大小。与 MCP 的 `kind:'meta'` 同一条语义。
   */
  meta?: true;
  /** 慢操作（导出 / 编译 / 试挂）：超时与进度提示另算。 */
  slow?: boolean;
  /**
   * 只在应用内可用（MCP 网关没有等价能力）。
   *
   * 目前是 `ask_user` 与联网检索：前者需要**一个正在看着面板的人**来回答，
   * 后者要用存在页面里的 API key。外部 MCP 客户端两样都拿不到，网关里不声明
   * 它们（一致性测试会跳过 appOnly 的条目）。
   */
  appOnly?: boolean;
  /**
   * 依赖的能力。缺了就不进这次的请求 —— 把工具声明给一个没有该能力的模型，
   * 它一定会去调，然后拿到「不支持」，白烧一轮（而且会怀疑是自己参数写错了）。
   *
   * `subagents` 不是厂商 API，而是**设置开关**：关掉之后 `spawn_agent` 从工具
   * 表里消失，模型看不见就不会尝试。
   */
  requires?: 'search' | 'fetch' | 'subagents';
}

/** 这一轮可用的附加能力（由 session 算出来，见 `toolsFor`）。 */
export interface ToolAvailability {
  search: boolean;
  fetch: boolean;
  /** 缺省 = 开（只有显式 `false` 才关）。 */
  subagents?: boolean;
}

/** 按可用能力过滤工具表。同一轮里必须是稳定的（前缀缓存按字节比）。 */
export function toolsFor(availability: ToolAvailability, all: readonly ToolSpec[] = AGENT_TOOLS): ToolSpec[] {
  return all.filter((t) => {
    if (!t.requires) return true;
    // 可选的布尔量：`undefined` 不能等于「关」，否则老调用点会静默丢掉子代理。
    if (t.requires === 'subagents') return availability.subagents !== false;
    return availability[t.requires];
  });
}

const p = (
  key: string,
  kind: ToolParamKind,
  desc: string,
  extra: Partial<ToolParam> = {},
): ToolParam => ({ key, kind, desc, ...extra });

const req = (key: string, kind: ToolParamKind, desc: string, extra: Partial<ToolParam> = {}): ToolParam => ({
  key,
  kind,
  desc,
  required: true,
  ...extra,
});

const CLIP_ID = req('clipId', 'string', 'Clip id (from get_scene).');
const ASSET_ID = req('assetId', 'string', 'Asset id (from media_list / get_scene).');
const OPT_CLIP_ID = p('clipId', 'string', 'Text clip id. Omit to use the document open in the typography editor.');
const ELEMENT_ID = req('elementId', 'string', 'Typography element id.');
const T = p('t', 'number', 'Time in SECONDS (snapped to the frame grid). Omit = current playhead.');
const SIZE = p(
  'size',
  'size',
  'Pixel size { w, h } of one frame (or of one sheet cell). Omit = auto: long side 1024, ' +
    'never larger than the project resolution.',
);
const ONLY = p(
  'only',
  'json',
  'Isolate before rendering: { trackId?: string | string[], elementId?: string | string[], ' +
    'clipId?: string | string[] }. Every visual track NOT listed is hidden — INCLUDING effect ' +
    '(adjustment) clips living on their own tracks. clipId keeps only those source clips (plus ' +
    'effects bound to them). Effects BOUND to a listed clip stay, because they are part of that ' +
    'layer. The project is NOT modified.',
);

const REGION = p(
  'region',
  'json',
  'Zoom into a part of the frame: { x, y, w, h } in 0..1 of the rendered image. The crop is ' +
  'upscaled (nearest neighbour, to >=480px wide) so fine detail (ASCII, halftone, small type) ' +
  'is readable without rendering the whole frame at a huge size.',
);

/* ------------------------------------------------------- 嵌套 payload 的 Schema */

/*
 * `kind:'json'` 的形状以前只活在英文散文里（模型看得见参数名，却看不见嵌套字段）。
 * 下面是紧凑 JSON Schema：只写字段名 / 类型 / 关键单位，不给校验加 `required` /
 * `additionalProperties:false`（校验仍由控制平面做，旧字段要向前兼容）。
 */
const PAINT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: 'Paint: kind none|solid|linear|radial|texture; colors may be @theme refs; extra angle/opacity/bg/pattern/scale/thickness/stops.',
  properties: {
    kind: { type: 'string', enum: ['none', 'solid', 'linear', 'radial', 'texture'] },
    color: { type: 'string' },
    angle: { type: 'number' },
    stops: { type: 'array', items: { type: 'object', properties: { offset: { type: 'number' }, color: { type: 'string' } } } },
  },
};

const STROKE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: 'Stroke { color, width (px), style?: solid|dashed|dotted, paint?: Paint }; null removes it.',
  properties: {
    color: { type: 'string' },
    width: { type: 'number' },
    style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] },
  },
};

const FRAME_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: '{ x, y, w, h, rot } in document px; rot is radians.',
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    w: { type: 'number' },
    h: { type: 'number' },
    rot: { type: 'number' },
  },
};

const TEXT_STYLE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'fontSize / letterSpacing in px; lineHeight is a fontSize multiplier; shadow dx/dy/blur are ' +
    'MULTIPLES of fontSize (not px); element shadows are document px.',
  properties: {
    fontFamily: { type: 'string' },
    fontSize: { type: 'number' },
    fontWeight: { type: 'number' },
    fontStyle: { type: 'string', enum: ['normal', 'italic'] },
    letterSpacing: { type: 'number' },
    lineHeight: { type: 'number' },
    align: { type: 'string', enum: ['left', 'center', 'right', 'justify'] },
    vAlign: { type: 'string', enum: ['top', 'middle', 'bottom'] },
    color: { type: 'string' },
    textDecoration: { type: 'string', enum: ['none', 'underline', 'line-through'] },
    textTransform: { type: 'string' },
    highlight: { type: 'string' },
    shadow: { description: 'One { color, dx, dy, blur } or an array; sizes are multiples of fontSize.' },
    writingMode: { type: 'string', enum: ['horizontal-tb', 'vertical-rl'] },
  },
};

const ANIMATION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'Animation: structured { prop, keys:[{ t (absolute seconds), v, ease?, color? }], target?: box|content } | ' +
    '{ css, animation? } | { preset, duration?, delay?, loop?, easing? } | legacy { keys:[{ at, ... }] }; null clears.',
  properties: {
    prop: { type: 'string' },
    keys: { type: 'array', items: { type: 'object' } },
    target: { type: 'string', enum: ['box', 'content'] },
    css: { type: 'string' },
    animation: { type: 'string' },
    preset: { type: 'string' },
    duration: { type: 'number' },
    delay: { type: 'number' },
    loop: { description: '"once" | "infinite" | number' },
    iterations: { description: 'read-back alias: "infinite" | number' },
    easing: { description: 'keyword or [x1,y1,x2,y2]' },
    direction: { type: 'string' },
    fill: { type: 'string' },
    params: { type: 'object' },
  },
};

const SCRIPTS_SCHEMA: Record<string, unknown> = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      code: { type: 'string' },
      enabled: { type: 'boolean' },
      targets: { type: 'array', items: { type: 'string' } },
      needs: { type: 'array', items: { type: 'string', enum: ['chars', 'canvas'] } },
    },
    required: ['code'],
  },
};

const CAMERA_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: '{ x, y (document px), zoom (0.05..40), rot (degrees) } — partial in patches; null resets.',
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    zoom: { type: 'number' },
    rot: { type: 'number' },
  },
};

const CAMERA_KEYS_SCHEMA: Record<string, unknown> = {
  type: 'array',
  description: '[{ t (absolute seconds), v, ease?, color? }] (>=1 key); null or [] removes the track.',
  items: {
    type: 'object',
    properties: {
      t: { type: 'number' },
      v: { type: 'number' },
      ease: { description: 'keyword | [x1,y1,x2,y2] | { steps, jump }' },
      color: { type: 'string' },
    },
    required: ['t', 'v'],
  },
};

const GROUP_PATCH_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: '{ name?, fill? (Paint), stroke? (Stroke or null), radius? (px), padding? (px) }.',
  properties: {
    name: { type: 'string' },
    fill: PAINT_SCHEMA,
    stroke: STROKE_SCHEMA,
    radius: { type: 'number' },
    padding: { type: 'number' },
  },
};

const THEME_COLORS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: 'Partial slot -> hex patch (slots in get_typography_capabilities({sections:["themeSlots"]}).themeSlots).',
  additionalProperties: { type: 'string' },
};

const ELEMENT_PROPERTIES: Record<string, unknown> = {
  id: { type: 'string' },
  kind: { type: 'string', enum: ['text', 'shape', 'image'] },
  name: { type: 'string' },
  frame: FRAME_SCHEMA,
  blend: { type: 'string' },
  opacity: { type: 'number' },
  visible: { type: 'boolean' },
  locked: { type: 'boolean' },
  depth: { type: 'number' },
  flipX: { type: 'boolean' },
  flipY: { type: 'boolean' },
  shadows: {
    type: 'array',
    description: 'Element shadows in document px.',
    items: {
      type: 'object',
      properties: {
        color: { type: 'string' },
        dx: { type: 'number' },
        dy: { type: 'number' },
        blur: { type: 'number' },
      },
    },
  },
  blur: { type: 'number' },
  transform3d: { type: 'object' },
  animations: { type: 'array', items: { type: 'object' } },
  animation: { type: 'object' },
  text: { type: 'string' },
  runs: {
    type: 'array',
    items: {
      type: 'object',
      properties: { text: { type: 'string' }, style: { type: 'object' } },
    },
  },
  style: TEXT_STYLE_SCHEMA,
  fill: PAINT_SCHEMA,
  boxFill: PAINT_SCHEMA,
  boxStroke: STROKE_SCHEMA,
  glyphStroke: { type: 'object' },
  autoHeight: { type: 'boolean', description: 'Text default true: fixed width, height follows content.' },
  shape: { type: 'string' },
  stroke: STROKE_SCHEMA,
  radius: { type: 'number' },
  sides: { type: 'integer' },
  waist: { type: 'number' },
  inner: { type: 'number' },
  angle: { type: 'number' },
  corners: { type: 'array', items: { type: 'number' } },
  path: { type: 'string' },
  pathUnit: { type: 'string', enum: ['percent', 'px'] },
  clipFrame: { type: 'boolean' },
  evenOdd: { type: 'boolean' },
  gen: { type: 'object' },
  imageFill: { type: 'object' },
  assetId: { type: 'string' },
  fit: { type: 'string', enum: ['fill', 'contain', 'cover', 'none'] },
  crop: { type: 'object' },
  key: { type: 'object' },
  quad: { type: 'object' },
  adjust: { type: 'object' },
  recolor: { type: 'object' },
  border: { type: 'object' },
  filter: { type: 'object' },
};

const ELEMENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'Element input (omitted shape fill = none, omitted stroke = null on the agent path).',
  properties: ELEMENT_PROPERTIES,
  required: ['kind'],
};

const PATCH_PROPERTIES: Record<string, unknown> = { ...ELEMENT_PROPERTIES };
delete PATCH_PROPERTIES.kind;
delete PATCH_PROPERTIES.id;
const ELEMENT_PATCH_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: 'Whitelisted patch fields (same names as element input); omitted = unchanged.',
  properties: PATCH_PROPERTIES,
};

const DOCUMENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'Complete TypographyDocument: size, background, elements (array order = z order), groups, fonts, theme, camera, ' +
    'cameraTracks, scripts. Unknown keys are reported in droppedKeys.',
  properties: {
    clipId: { type: 'string' },
    size: {
      type: 'object',
      properties: { w: { type: 'integer' }, h: { type: 'integer' } },
      required: ['w', 'h'],
    },
    background: PAINT_SCHEMA,
    elements: { type: 'array', items: ELEMENT_SCHEMA },
    groups: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          fill: PAINT_SCHEMA,
          stroke: STROKE_SCHEMA,
          radius: { type: 'number' },
          padding: { type: 'number' },
        },
      },
    },
    fonts: { type: 'array', items: { type: 'object' } },
    theme: { type: 'string' },
    camera: CAMERA_SCHEMA,
    cameraTracks: { type: 'object', description: 'Channel -> [{ t, v, ease?, color? }].' },
    scripts: SCRIPTS_SCHEMA,
  },
};

export const AGENT_TOOLS: ToolSpec[] = [
  /* ---------------------------------------------------------------- 读 */
  {
    name: 'describe',
    description: 'Project metadata: API/schema version, fps, resolution, duration. Call it first.',
    params: [],
    writes: false,
  },
  {
    name: 'help',
    description:
      'Fetch a topic manual. Topics: plugin-api (how to write a plugin: shader preludes, ' +
      'parameter types, dispatch rules, examples), timeline, typography, workflow, images. ' +
      'Read `plugin-api` BEFORE writing plugin source.',
    params: [p('topic', 'string', 'One of: plugin-api, timeline, typography, workflow, images.')],
    writes: false,
  },
  {
    name: 'read_skill',
    description:
      'Load a skill — a playbook for one class of task (beat-synced editing, frame diagnosis, ' +
      'poster layout, ...): the order of operations, the exact tool arguments, and the traps that ' +
      'fail silently. Every skill is known by a one-line description of when to use it; that line ' +
      'is the whole index, the body is not in context. `read_skill({name})` returns the SKILL.md ' +
      'body, `read_skill({name, file})` returns one bundled reference file, and `read_skill()` ' +
      'with no name returns the index. Load the skill BEFORE starting the work it names, not ' +
      'after the third failed attempt.',
    params: [
      p('name', 'string', 'Skill name from the index (kebab-case). Omit to list all skills.'),
      p('file', 'string', 'A file listed for that skill, e.g. "beat-tables.md".'),
    ],
    writes: false,
  },
  {
    name: 'web_search',
    description:
      'Search the live web; returns titles, urls, long summaries, dates and site names. Use it for ' +
      'things you cannot read off the project or the manuals: whether a WebGL2 extension / shader ' +
      'builtin behaves the way you remember, an error message you do not recognise, or an API that ' +
      'may have changed since your training data. Query syntax: "exact phrase", site:developer.mozilla.org, ' +
      '-site:..., after:2025, before:2026-06, lang:zh,en. It costs money per successful request, so ' +
      'search when you actually need outside facts — not to confirm what describe / get_scene / ' +
      'get_capabilities already answer. To read one page in full afterwards, use web_fetch.',
    params: [
      req(
        'query',
        'string',
        'Search query, 1-128 chars. Supports site: / -site: / "..." / after: / before: / lang: operators.',
      ),
      p('count', 'integer', 'How many results (1-50, default 8). Bigger is not better: each result costs context.'),
    ],
    writes: false,
    slow: true,
    appOnly: true,
    requires: 'search',
  },
  {
    name: 'web_fetch',
    description:
      'Fetch one web page and return its text as Markdown (truncated to ~20k chars). Use it on a url ' +
      'that web_search returned when the summary is not enough — shader reference pages, spec text, ' +
      'changelogs. It cannot reach localhost or the user\'s files, and the page must be publicly readable.',
    params: [req('url', 'string', 'Absolute http(s) url, no credentials. Take it from web_search results.')],
    writes: false,
    slow: true,
    appOnly: true,
    requires: 'fetch',
  },
  {
    name: 'ask_user',
    description:
      'Pause and ask the user one or more questions (up to 5) in a single pause. Use it when the request is ' +
      'ambiguous, when a destructive action needs a decision, or when you are blocked after repeated failed calls. ' +
      'Prefer `questions` when you have several things to ask at once. Each question may carry 2-4 options and ' +
      '`recommended` must be one of them (the UI marks it as the agent\'s recommendation). The user can also type ' +
      'a custom answer or skip (a skipped question comes back as the panel\'s literal skip marker, not a real answer). ' +
      'Do NOT guess the answer. The task resumes with `{ answers: [{ question, answer }] }` as the tool result.',
    params: [
      p(
        'questions',
        'json',
        'Up to 5 questions in ONE pause. Each item: { question, options?: string[], recommended?: string, allowFreeText?: boolean }.',
        {
          schema: {
            type: 'array',
            minItems: 1,
            maxItems: 5,
            items: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                options: { type: 'array', items: { type: 'string' } },
                recommended: { type: 'string' },
                allowFreeText: { type: 'boolean' },
              },
              required: ['question'],
            },
          },
        },
      ),
      p('question', 'string', 'Single-question shorthand (legacy). Prefer `questions`.'),
      p('options', 'stringArray', 'Options for the single-question shorthand (2-4).'),
      p('recommended', 'string', 'Recommended option label for the single-question shorthand (must be in options).'),
      p('allowFreeText', 'boolean', 'Allow a free-form answer (default true).'),
    ],
    writes: false,
    appOnly: true,
  },
  /* ------------------------------------------------------------ 子代理 */
  {
    name: 'spawn_agent',
    description:
      'Hand one self-contained job to a subagent that has its OWN context window. Use it when the work ' +
      'is genuinely separate (audit a plugin source file, judge how a render looks, retime a batch of ' +
      'clips) and its intermediate output would otherwise flood this conversation. It starts in the ' +
      'background and returns an agentId immediately; its result is delivered to you automatically, or ' +
      'you can block on wait_for_agent. Up to 8 subagents can run concurrently — split independent work ' +
      'across them, and do not spawn beyond 8 (the 9th is rejected). It has a 30 minute wall clock ' +
      '(an upper bound, not a budget) — size the task to fit, and write it as goal + what to inspect ' +
      '(ids) + the exact output you need. All presets can render and SEE frames: task type is your ' +
      'prompt, not the preset. A subagent can hand you images: its result may reference persistent ' +
      'image addresses (artmatic-image://...) in `images` or inline markdown, and you receive the ' +
      'image itself alongside the text. THERE IS NO PROGRESS OR STATUS TOOL — never poll. Do not ' +
      'spawn a subagent for work you can finish in two tool calls, and never delegate a decision the ' +
      'user has to make (ask_user yourself). You remain the only agent that talks to the user.',
    params: [
      req(
        'preset',
        'string',
        'Capability tier, not a job type. view = read-only (survey, judge renders, read source). ' +
          'modify = edit clip content only (no tracks / project / media / plugins). full = your tool ' +
          'surface minus undo, transactions, export, whole-document replacement, plugin install.',
        {
          enum: ['view', 'modify', 'full'],
        },
      ),
      req(
        'task',
        'string',
        'Goal + what to inspect (explicit ids / frame times) + the exact output you need. ' +
          '"Check the scene" is useless; "report which tracks are active at t=12.5 and their clip ids" works.',
      ),
      p(
        'scope',
        'json',
        'Required for modify / full: the region it owns, e.g. {"clips":["c12"],"modulators":["m1"]}. ' +
          'Keys: tracks[], clips[], modulators[], plugins[], media, structure, project. Nothing outside it ' +
          'can be written, and while it runs YOU cannot write there either.',
      ),
      p('mode', 'string', 'async (default, returns at once) | wait (block until it finishes).', {
        enum: ['async', 'wait'],
      }),
    ],
    writes: false,
    appOnly: true,
    requires: 'subagents',
  },
  {
    name: 'wait_for_agent',
    description:
      'Block until a subagent (or all of them) reach a final state, then return their structured results. ' +
      'Call it when you actually need the result — not to check whether it is done. It blocks; it does not ' +
      'sleep, and it has no timeout parameter, so there is nothing to poll with.',
    params: [p('agentId', 'string', 'Omit to wait for every subagent spawned in this conversation.')],
    writes: false,
    appOnly: true,
    requires: 'subagents',
  },
  {
    name: 'cancel_agent',
    description:
      'Stop a running subagent. Its writes so far stay in the project (they are part of this turn\'s undo). ' +
      'Use it when you no longer need the result, or when it is working on the wrong thing.',
    params: [req('agentId', 'string', 'The id returned by spawn_agent.')],
    writes: false,
    appOnly: true,
    requires: 'subagents',
  },
  {
    name: 'toolsets',
    description:
      'Toolset index. Only the active groups are advertised in your tool schema: default is ' +
      '"core" (editing / render / export / project). Larger subsystems are mounted on demand with ' +
      '`use_toolset` so their tool schemas do not consume attention: typography, plugin, layout3d, ' +
      'look (perception sheets). Returns active groups, advertised / total counts, and every group ' +
      'with its tool names. Calling it does not change state.',
    params: [],
    writes: false,
    meta: true,
  },
  {
    name: 'use_toolset',
    description:
      'Mount or unmount a tool group for the NEXT model step; the schema updates immediately after ' +
      'this call. `name`: core | typography | plugin | layout3d | look | all, `on` default true. ' +
      'Call `toolsets` for the index. Use this before typography edits, plugin authoring, 3D sketch ' +
      'work, or perception sheets; `use_toolset({name:"all", on:true})` advertises everything. It ' +
      'does not write the project or the undo stack.',
    params: [
      req('name', 'string', 'Toolset id: core | typography | plugin | layout3d | look | all.'),
      p('on', 'boolean', 'true = mount (default), false = unmount.'),
    ],
    writes: false,
    meta: true,
  },
  {
    name: 'get_scene',
    description:
      "Compact snapshot at time t: tracks (with z order), clips (with `active`), curves. " +
      "Use detail:'ids' for a cheap overview of a long project. Inline three code is returned " +
      'verbatim up to 16k chars; larger code comes back as codeChars/codeLines — read it with ' +
      'three_view / three_grep.',
    params: [T, p('detail', 'string', "ids | full (default full).", { enum: ['ids', 'full'] })],
    writes: false,
  },
  {
    name: 'project_stats',
    description:
      'Project scale in one call: track / clip counts, duration, per-effect usage, generator usage, ' +
      'transition count, keyframed clips, asset counts. Answers "how big is this project and what is ' +
      'it made of" without reading the whole scene. `duration` is the timeline length; `clipSeconds` ' +
      'is the sum of clip spans, so it is larger whenever clips overlap across tracks.',
    params: [],
    writes: false,
  },
  {
    name: 'get_capabilities',
    description:
      "Legal ids and (with detail:'params') their parameter schemas: keys, types, ranges, options, " +
      'defaults, keyframability. Always take def ids from here instead of inventing them. Also lists ' +
      'palette.themes (id / name / description / role colours for the project palette library) and ' +
      'the semantic role -> slot map.',
    params: [
      p('detail', 'string', 'ids (cheap) | params (with parameter tables).', { enum: ['ids', 'params'] }),
      p('ids', 'stringArray', 'Optional filter: only these def ids. Prefer filtering when using detail=params.'),
    ],
    writes: false,
  },
  {
    name: 'get_typography_capabilities',
    description:
      'Typography capability catalog (shape kinds + params, 22 procedural SVG generators with ' +
      'parameter schemas + notes, themes with slot colors, fonts, images, icons, animations, ' +
      'scripts, units, paint/layout enums). Call with NO arguments first: the full catalog is ' +
      '~59k chars and would be clipped, so no-arg returns a compact INDEX of section keys and ' +
      'their JSON char sizes. Then fetch only what you need with `sections`, e.g. ' +
      'sections:["units"], ["generators"] (+ optional generatorIds), ["themes"], ["fonts"], ' +
      '["animations"], ["scripts"]. Request one or two sections per call — the tool ' +
      'result is clipped at 20000 chars; the `generators` section is the largest (~19k), narrow ' +
      'it with generatorIds. The `units` block says what numbers mean (px vs 0..1 ratios, rot ' +
      'radians, generator box, text shadow multiples). The `fonts` section is the three-tier font ' +
      'inventory: builtin (ships with Artmatic, portable), platform (OS preinstalled families ' +
      'verified to render on this machine, desktop-only), and local.userInstalled (Local Font ' +
      'Access families NOT in the preinstalled catalog; only after the user loaded local fonts ' +
      'in the UI). Entries carry role / scripts / personality-and-use / weights; ' +
      'fonts.recommended maps display / text / mono / cjkDisplay / cjkText to 2-3 candidates. ' +
      'Platform and local fonts are NOT portable — prefer builtin for deliverables.',
    params: [
      p(
        'sections',
        'stringArray',
        'Top-level section keys to return, e.g. ["units","fonts"]. Omit = compact index of all ' +
          'section keys + JSON char sizes. Fetch one or two per call: output is clipped at 20000 chars.',
      ),
      p(
        'generatorIds',
        'stringArray',
        'Only these SVG generator ids (filters the generators section; passing it without sections ' +
          'fetches just generators).',
      ),
    ],
    writes: false,
  },
  {
    name: 'get_typography_doc',
    description:
      "A text clip's typography document. detail:'ids' gives element ids / kinds / frames only; " +
      "detail:'full' (the default) also gives styles, paints, text, 3D, generator state and " +
      'animations (preset / keys / custom css verbatim). The full view is round-trippable: what ' +
      'you read back can be edited and sent to typo_replace_doc (unknown keys come back in ' +
      '`droppedKeys`, bad animation entries in `droppedAnimations` — read both fields).',
    params: [OPT_CLIP_ID, p('detail', 'string', "ids | full (default full).", { enum: ['ids', 'full'] })],
    writes: false,
  },
  {
    name: 'layout3d_read',
    description:
      '3D sketch clip (source.type=layout): read the element tree, camera and scene lighting. ' +
      "detail:'tree' (default) gives nodes with shape type + params (extrusion outlines are given as " +
      "`pathChars`, not the text); 'full' includes the outline path strings; 'shapes' returns the shape " +
      'and generator catalogs (valid types and their param keys / ranges) without touching any project. ' +
      'Generators appear as kind:"gen" children of a shape, in application order; editable meshes are ' +
      'kind:"mesh" with verts/faces counts (pos only with detail:"full" and ≤512 verts). ' +
      'This subsystem is behind its own toolset: use toolsets/use_toolset to advertise it.',
    params: [
      p('clipId', 'string', 'Layout clip id. Required unless detail is shapes.'),
      p('detail', 'string', 'tree | full | shapes (default tree).', { enum: ['tree', 'full', 'shapes'] }),
    ],
    writes: false,
  },
  {
    name: 'layout3d_edit',
    description:
      'Edit a 3D sketch in ONE undo step. op is required: ' +
      "add {type, params?, path?, name?, parentId?, position?, rotation?, scale?, material?}; " +
      "addLight {lightType: point|directional|spot, name?, parentId?, position?, rotation?, light?} " +
      '(an ELEMENT light, distinct from the global scene.sun / scene.ambient; get the field ranges and ' +
      'per-type defaults from get_capabilities().layout3d.lights — point/spot intensity is absolute and ' +
      'falls off with distance, so it is about an order of magnitude above a directional light); ' +
      "update {nodeId, name?|hidden?|transform?|material?|light?|params?|path?} (light: {type?, color?, " +
      'intensity?, distance?, decay?, angle?, penumbra?}; directional/spot shine along the node local -Z, ' +
      'so transform.rot aims them); ' +
      "generator {nodeId: shapeId, genType: array|twist|bevel|wireframe, params?, name?} (attach a " +
      'node UNDER that shape; applied in tree order); ' +
      'bake {nodeId: shape|bool} (turn it into an editable mesh of vertices + faces); ' +
      'meshMove {nodeId, indices, delta: [x,y,z]}; meshExtrude {nodeId, faces, distance}; ' +
      'meshDelete {nodeId, faces}; ' +
      'remove {nodeIds}; group {nodeIds, name?}; ungroup {nodeId}; boolean {nodeIds, boolOp: union|subtract|intersect|xor}; ' +
      'camera {patch: {pos,target,fov,roll,ortho,orthoHeight}}; scene {patch: {sky,ambient,ambientColor,sun}}; ' +
      'replace {doc}. Group / boolean need nodes on the SAME level and cannot take generators. Angles ' +
      'are degrees, lengths are scene units. Meshes expose verts/faces in layout3d_read. Returns the ' +
      'resulting node / mesh / generator counts so you can confirm it landed.',
    params: [
      CLIP_ID,
      req('op', 'string', 'add | addLight | update | generator | bake | meshMove | meshExtrude | meshDelete | remove | group | ungroup | boolean | camera | scene | replace.'),
      p('type', 'string', 'add: shape type from layout3d_read detail=shapes.'),
      p('lightType', 'string', 'addLight: point | directional | spot.', { enum: ['point', 'directional', 'spot'] }),
      p('light', 'json', 'addLight/update: { type?, color? (#rrggbb), intensity?, distance?, decay?, angle? (deg), penumbra? }.'),
      p('params', 'json', 'add/update/generator: params (merged over the defaults, clamped to range).'),
      p('path', 'string', 'add/update: SVG path (d) for extrude / text3d outlines.'),
      p('parentId', 'string', 'add: container node id (omit = scene root).'),
      p('nodeId', 'string', 'update/ungroup: target node; generator: the shape to attach to.'),
      p('genType', 'string', 'generator: array | twist | bevel | wireframe.', { enum: ['array', 'twist', 'bevel', 'wireframe'] }),
      p('nodeIds', 'json', 'remove/group/boolean: string[] of node ids.'),
      p('boolOp', 'string', 'boolean: union | subtract | intersect | xor.', {
        enum: ['union', 'subtract', 'intersect', 'xor'],
      }),
      p('position', 'json', 'add: [x,y,z] world position.'),
      p('rotation', 'json', 'add: [x,y,z] Euler degrees.'),
      p('scale', 'json', 'add: [x,y,z] scale.'),
      p('transform', 'json', 'update: {pos?,rot?,scl?} (partial).'),
      p('material', 'json', 'add/update: { color, emissive, emissiveIntensity, opacity, metalness, roughness }.'),
      p('patch', 'json', 'camera/scene: fields to merge.'),
      p('doc', 'json', 'replace: a whole layout document (bad nodes dropped).'),
      p('indices', 'json', 'meshMove: vertex indices to translate.'),
      p('delta', 'json', 'meshMove: [dx,dy,dz] in scene units.'),
      p('faces', 'json', 'meshExtrude/meshDelete: face indices (from layout3d_read).'),
      p('distance', 'number', 'meshExtrude: distance along the face normals (scene units).'),
      p('name', 'string', 'add/group/generator: node name.'),
      p('hidden', 'boolean', 'update: hide/show (on a generator: bypass it).'),
    ],
    writes: true,
  },
  {
    name: 'layout3d_convert',
    description:
      'Convert a 3D sketch into a three.js clip (source.type=three) placed right after it on the same ' +
      'track; the sketch itself is kept. Primitive shapes become readable THREE.* constructors, generated ' +
      'geometry is baked to vertex data, booleans are baked. Afterwards edit it with three_* tools — ' +
      'it is ordinary code.',
    params: [CLIP_ID, p('trackId', 'string', 'Target track (default: the sketch clip track).')],
    writes: true,
  },
  {
    name: 'get_clip',
    description: 'One clip with its effect chain, parameter values, curves and transition.',
    params: [CLIP_ID],
    writes: false,
  },
  {
    name: 'undo_state',
    description: 'Whether undo/redo is available. Useful right after a write to confirm it landed.',
    params: [],
    writes: false,
  },
  {
    name: 'frame_signature',
    description:
      'Cheap numeric fingerprint of a frame: per-channel means, spread (structure detector), ' +
      'block means, sample colors. Use this for self-checks; use render_frame when you must look.',
    params: [T, SIZE, p('grid', 'integer', 'Block grid size (default 4).'), ONLY],
    writes: false,
  },
  {
    name: 'render_frame',
    description:
      'Render one frame through the real preview/export path and return it as an image. ' +
      'Default size is auto: long side 1024, capped to the project resolution — large enough for ' +
      'the vision encoder to read detail, small enough to call often. ' +
      'Pass `only` to look at a single track or typography element in isolation. ' +
      'Pass `region` to zoom into a part of the frame. ' +
      'The result also lists `layers` — the tracks/clips that actually composited, which is how ' +
      'you tell "the isolation hid it" apart from "my parameter did nothing".',
    params: [T, SIZE, ONLY, REGION],
    writes: false,
    slow: true,
  },
  {
    name: 'render_sequence',
    description:
      'Render several frames over a time range and return them as ONE contact-sheet image ' +
      '(row-major, each cell labelled with its time). This is how you judge rhythm, beat sync ' +
      'and motion: a single still cannot show whether an accent lands on the beat. ' +
      '`from` / `to` / `step` are SECONDS; default is 6 evenly spaced frames, max 24. ' +
      'The sheet grid is chosen automatically (near-square, each cell as wide as the budget allows) — ' +
      'leave `cols` alone unless you need a specific layout.',
    params: [
      p('from', 'number', 'Start time in seconds (default 0).'),
      p('to', 'number', 'End time in seconds (exclusive; default project duration).'),
      p('step', 'number', 'Spacing in seconds (default: fit ~6 frames into the range).'),
      SIZE,
      p('cols', 'integer', 'Force the column count (1-6). Omit = chosen from the frame count and aspect.'),
      ONLY,
      REGION,
    ],
    writes: false,
    slow: true,
  },

  {
    name: 'variant_sheet',
    description:
      'Compare candidates in ONE contact-sheet image, chosen by picture intent instead of names. ' +
      'Call get_capabilities().intents first to pick a group id. `kind` = effect | transition | ' +
      'generator, plus `group` (intent/group id) or explicit `ids` (max 12 per page). ' +
      'WITHOUT `target` this is a static overview from the bundled thumbnails — works with no ' +
      'project and costs no GPU; generators only work this way. ' +
      'WITH `target` every candidate is applied to a temporary copy of the project and rendered ' +
      'at the same t (nothing is written, no version bump): scope "frame" = full composite; ' +
      '"clip" = isolate that source clip and bind the candidate effect to it; "track" = isolate ' +
      'that visual track and apply the effect above it; "cut" (transitions only) = replace the ' +
      'transition at clipId/side and show 25% / 50% / 75% of the transition span in three cells. ' +
      'effect cells use catalog default params. Effects with cross-frame history (feedback / ' +
      'stateful, e.g. flow-contours, petri) are automatically warmed up before the target frame, ' +
      'so one-shot live cells show their developed picture instead of an empty first frame. ' +
      'Effect/generator pages hold up to 12 candidates; ' +
      'live transitions hold 4 candidates (3 progress cells each). `page` defaults to 1; the result ' +
      'returns page, pageCount, total and ordered cells (id/name/desc) matching the image order.',
    params: [
      req('kind', 'string', 'effect | transition | generator.', { enum: ['effect', 'transition', 'generator'] }),
      p('group', 'string', 'Intent/group id from get_capabilities().intents (e.g. distort, degrade, wipe).'),
      p('ids', 'stringArray', 'Explicit shortlist of def ids (alternative to group).'),
      p('page', 'integer', 'Candidate page, default 1. Out-of-range returns the total pageCount.'),
      p('target', 'json',
        'Omit = static thumbnails. Live: { scope: "frame"|"clip"|"track"|"cut", clipId?, ' +
        'trackId?, side?: "in"|"out", t? }. clip/track/effect targets isolate that picture first.'),
      p('cols', 'integer', 'Force sheet columns (1-6).'),
      SIZE,
    ],
    writes: false,
    slow: true,
  },
  {
    name: 'param_sweep',
    description:
      'Sweep ONE numeric parameter across values and return a contact sheet of the same frame, ' +
      'without writing the project. Works on an effect instance (clip kind effect; pass ' +
      'instanceId or defId when the chain has several) or on an algo generator source. Give ' +
      '`values` or `from`/`to`/`steps` (2-12 cells; values are clamped to the parameter range). ' +
      'If the parameter is driven by a curve/keyframe the tool refuses — changing its literal ' +
      'value would not show up (that is a fake comparison). Feedback/stateful effects are ' +
      'warmed up before each value. Use the result cell names to read which value each cell is.',
    params: [
      CLIP_ID,
      p('instanceId', 'string', 'Effect instance id inside the clip chain (optional if unique).'),
      p('defId', 'string', 'Effect defId to pick the instance (optional if unique).'),
      req('param', 'string', 'Numeric parameter key.'),
      p('values', 'numberArray', 'Explicit values (2-12).'),
      p('from', 'number', 'Range start (with `to`).'),
      p('to', 'number', 'Range end.'),
      p('steps', 'integer', 'Range sample count, 2-12 (default 5).'),
      T,
      ONLY,
      SIZE,
    ],
    writes: false,
    slow: true,
  },
  {
    name: 'layer_sheet',
    description:
      'Contact sheet of the visual layers that actually composite at t: one isolated cell per ' +
      'track (or per clipId), plus for tracks with an active effect chain a second cell with ' +
      'those effects hidden, so you can see what each layer contributes and what the effects ' +
      'add. Stateful/feedback effects are warmed up per cell. Nothing is written. Use ' +
      '`effects:"only"` to skip the no-effects comparison.',
    params: [
      T,
      p('trackIds', 'stringArray', 'Only these visual track ids (default: all participating tracks).'),
      p('clipIds', 'stringArray', 'Show only these source clips instead of whole tracks.'),
      p('effects', 'string', 'compare (default) | only.', { enum: ['compare', 'only'] }),
      SIZE,
    ],
    writes: false,
    slow: true,
  },
  {
    name: 'font_sheet',
    description:
      'Rendered specimen sheet of fonts. scope "system" (default) pages the OS preinstalled ' +
      'catalog (Windows / macOS) after a real render check so missing families are dropped; ' +
      '"builtin" pages the four bundled families; "all" combines both; "user" pages the ' +
      'user-installed families identified from the local font list (requires the user to have ' +
      'loaded local fonts in the UI first). 20 families per page (4 columns × 5 rows), labelled ' +
      'with family / role / script coverage and drawn with a Latin or CJK sample. Pass `families` ' +
      'to inspect explicit candidates: each cell is render-tested, and families that are not ' +
      'installed are listed in `missing` with cells marked resolved:false (shown as MISSING — ' +
      'never silently drawn in a fallback face). Omit `page` for page 1; out-of-range returns ' +
      'pageCount. On an unknown OS (or when no catalog font renders) system falls back to the ' +
      'bundled fonts and says source:"builtin".',
    params: [
      p('page', 'integer', 'Page number, default 1.'),
      p('scope', 'string', 'system (default) | builtin | all | user.', { enum: ['system', 'builtin', 'all', 'user'] }),
      p('sample', 'string', 'Custom sample text (overrides the language-aware default).'),
      p('families', 'stringArray', 'Explicit font family names to render instead of the system catalog.'),
    ],
    writes: false,
  },

  {
    name: 'palette_sheet',
    description:
      'Preview project palettes as ONE image: five semantic role swatches (bg / ink / text / accent / muted), ' +
      'samples on BOTH a light (bg) and a dark (ink) ground, and WCAG contrast ratios printed on the cell. ' +
      'Pass `paletteIds` (max 6 per page, from get_capabilities().palette.themes) or omit to preview the ' +
      'current project palette. Pass `roles` (partial map, e.g. { "bg": "#0b0b0f", "accent": "#ff8a00" }; ' +
      'role names or slot names both work) to preview an ad-hoc palette over `base` (default: current ' +
      'palette) WITHOUT saving it. Result cells carry id / name / description / roles / full slot colours / ' +
      'contrast table in the same order as the image (row-major). Pure read; costs ~0.5k tokens.',
    params: [
      p('paletteIds', 'stringArray', 'Palette ids to preview (omit = current project palette).'),
      p('roles', 'json', 'Ad-hoc role/slot -> hex overrides; previewed as one extra cell, never saved.'),
      p('base', 'string', 'Base palette id for `roles` (default = current project palette).'),
      p('page', 'integer', 'Page number, default 1 (6 palettes per page).'),
    ],
    writes: false,
  },
  {
    name: 'set_palette',
    description:
      'Choose the PROJECT palette or a CLIP\'s private palette (one undo entry).\n' +
      '- scope "project" (default when no clipId): writes Project.typographyTheme. Clips without a ' +
      'private palette follow it; clips WITH a private palette stay unchanged.\n' +
      '- scope "clip" (default when clipId is given): writes that clip\'s private palette — doc.theme ' +
      'for a text clip, clip.palette for other visual clips. paletteId "" or null clears it (inherit ' +
      'project palette / default theme).\n' +
      'paletteId values come from get_capabilities().palette.themes (built-in + project custom). ' +
      'Unknown ids are rejected. Colours stored as @role/@slot references in the clip recolor ' +
      'automatically. Returns the effective palette roles (id / name / roles).',
    params: [
      req('paletteId', 'string', 'Theme id, or "" to clear (inherit project / default).'),
      p('scope', 'string', 'project (default without clipId) | clip (default with clipId).', {
        enum: ['project', 'clip'],
      }),
      p('clipId', 'string', 'Target clip id when changing a clip\'s private palette.'),
    ],
    writes: true,
  },
  {
    name: 'save_palette',
    description:
      'Create or update a CUSTOM palette (project content; built-ins are read-only) and optionally apply it.\n' +
      'Fields: { id?, base?, name?, description?, colors?, apply?, clipId? }.\n' +
      '- base: palette id to clone as the starting point (default: that clip\'s palette or the project ' +
      'palette). colors is a PARTIAL patch: keys may be slots (dk1 / lt2 / accent1..6) OR roles ' +
      '(bg / ink / text / accent / muted); values are hex. Omitted keys keep the base value.\n' +
      '- apply: "project" (set as project palette) | "clip" (set as clipId\'s private palette) | "none" ' +
      '(just save). Default: "clip" when clipId is given, else "project".\n' +
      'If apply:"clip" and other clips already use this custom palette, a COPY is created for this ' +
      'clip and the returned id is the copy (so one clip\'s edit never repaints another).\n' +
      'Returns the stored palette (id / name / description / full colours), appliedTo and forked.',
    params: [
      p('id', 'string', 'Existing custom palette id to update (omit to create new).'),
      p('base', 'string', 'Palette id to clone (built-in or custom).'),
      p('name', 'string', 'Display name.'),
      p('description', 'string', 'Optional agent-facing description (max 400 chars).'),
      p('colors', 'json', 'Partial slot/role -> hex patch.'),
      p('apply', 'string', 'project | clip | none', { enum: ['project', 'clip', 'none'] }),
      p('clipId', 'string', 'Clip target for apply:"clip".'),
    ],
    writes: true,
  },
  {
    name: 'set_design_tokens',
    description:
      'Update the project Design Tokens (the shared authoring spec agents read at the start of every ' +
      'turn via get_scene().designTokens / describe().designTokens): typeScale { display, title, body, ' +
      'caption } in px at a 1080-high reference canvas, spacing { margin, gap } px, motion { easing ' +
      '(CSS keyword or cubic-bezier(...)), accentDuration seconds 0.02..5 }, density (compact | normal | ' +
      'airy). The patch MERGES into the current tokens; one undo entry. Tokens are assets for consistent ' +
      'authoring — they do not rewrite existing elements. Returns the full stored designTokens.',
    params: [
      req('patch', 'json', '{ typeScale?, spacing?, motion?, density? } — partial merge.'),
    ],
    writes: true,
  },

  {
    name: 'demo_search',
    description:
      'Search the bundled example library (real Artmatic projects kept as tiny project.json files, ' +
      'not screenshots). Read-only, no project needed, zero GPU. Search by SITUATION and TEMPERAMENT ' +
      'first — not by effect names: `when` = where the shot sits in the piece, `mood` = visual ' +
      'temperament, `palette` = mono (black-and-white control variable) or color, `tags` = concrete ' +
      'technique you can reference, `q` = free text (Chinese or English). Filters accept canonical ' +
      'values or case-insensitive aliases (e.g. "title card", "black-and-white"). ' +
      'Result = { items: [{ id, title, description, when, mood, tags, palette, coverT, kind }], ' +
      'total, page, pageCount, pageSize, facets: { when, mood, tags, palette }, active }. `facets` ' +
      'lists every available filter value in the library. `description` says what the example is, ' +
      'why it works, what it can be referenced for and what breaks it. Use the returned `id` with demo_open; do ' +
      'not try to guess ids.',
    params: [
      p('q', 'string', 'Free-text query (matches title / id / aliases / description; Chinese or English).'),
      p('when', 'string', 'Situation, e.g. type-only, title-card, footage-bg, lyrics-space, transition, color, rhythm (aliases accepted).'),
      p('mood', 'string', 'Temperament, e.g. minimal, bold, editorial, classical, cinematic, dark, retro (aliases accepted).'),
      p('palette', 'string', 'Color discipline: mono | color (aliases such as black-and-white accepted).'),
      p('tags', 'stringArray', 'Required technique tags, all must match (aliases accepted).'),
      p('page', 'integer', 'Page number (1-based; clamped to pageCount).'),
    ],
    writes: false,
  },
  {
    name: 'demo_open',
    description:
      'Open ONE example from demo_search in a private headless sandbox and switch ALL subsequent ' +
      'tools to that throwaway copy (get_scene, set_params, render_frame, ...). The user\'s project, ' +
      'undo stack, playhead and UI stay untouched; nothing is saved. Only one sandbox may be open ' +
      'at a time (returns conflict with the active id). Inside the sandbox these are refused with ' +
      '`unsupported`: save/open/new project, import_media, media_op, export, plugin install/remove, ' +
      'memo/plan writes, and begin_tx / end_tx / cancel_tx / undo / redo (those always belong to ' +
      'the user\'s project). Call demo_close when done. Returns entry metadata + project summary ' +
      'and sandbox:true.',
    params: [req('id', 'string', 'Example id from demo_search.')],
    writes: false,
  },
  {
    name: 'demo_close',
    description:
      'Close the active example sandbox, release its offscreen renderer and switch all tools back ' +
      'to the user\'s project. Returns { closed, was } — closed:false when no sandbox is active.',
    params: [],
    writes: false,
  },

  /* ------------------------------------------------------------ 笔记 / 计划 */
  {
    name: 'note_read',
    description:
      'Read this project\'s long-term note (`<project>/agent/project.md`): progress, the colour ' +
      'palette in use, visual conventions, known traps. Written by you, not by the editor. ' +
      'Returns { text, rev } or null when nothing has been written yet.',
    params: [],
    writes: false,
    appOnly: true,
  },
  {
    name: 'note_write',
    description:
      'Overwrite the long-term note (max 2000 chars; longer is rejected). Keep it SHORT — it is ' +
      're-read at the start of every turn. Sections that pay for themselves: Progress / Palette / ' +
      'Style / Traps. Update it when the look or the plan changes, not after every edit.',
    params: [req('text', 'string', 'Full markdown content (replaces the file).')],
    writes: false,
    appOnly: true,
  },
  {
    name: 'plan_read',
    description:
      'Read the current task plan (`<project>/agent/plan.md`). It is injected at the start of a turn, ' +
      'so read it again only after editing it or when the conversation has been compacted.',
    params: [],
    writes: false,
    appOnly: true,
  },
  {
    name: 'plan_write',
    description:
      'Overwrite the task plan (max 16000 chars). Write ## sections; under ## Shots give each shot ' +
      'a `### <start>–<end>s · <title>` heading (seconds, end exclusive) and `- hero:` / ' +
      '`- support:` / `- motion:` / `- text:` / `- handoff:` / `- intent:` lines, where intent ' +
      'states deliberate rule-breaking or none. Mark work items as `- [ ]` / `- [x]` — that ' +
      'checklist is what the periodic reminder counts and what the plan panel shows; the active ' +
      'shot card is also shown and editable in the preview. Tick items as you finish them instead ' +
      'of rewriting the whole plan.',
    params: [req('text', 'string', 'Full markdown content (replaces the file).')],
    writes: false,
    appOnly: true,
  },

  {
    name: 'ui_screenshot',
    description:
      'Screenshot the whole Artmatic UI (rail, agent drawer, timeline, inspector, plugin panels — ' +
      'everything inside the app window). Use it after building or changing a PLUGIN PANEL, or when ' +
      'the user asks how the interface looks: `render_frame` only shows the video frame, so a ' +
      'mis-laid-out panel is invisible there. Dialogs portaled to <body> (settings, plugin manager) ' +
      'are NOT included. Long side is capped at 1600px; `scale` (0.25..2) shrinks it further — the ' +
      'capture costs roughly 1-2k tokens, so do not take one after every edit.',
    params: [p('scale', 'number', 'Output scale 0.25..2 (default 1). Long side stays <=1600px.')],
    writes: false,
  },

  /* ---------------------------------------------------------- 工程写 */
  {
    name: 'new_project',
    description:
      'Create and activate a project. The ONLY write tool that works with no project open: a fresh ' +
      'instance (MCP / CLI client, or the app right after startup with no project) answers ' +
      '`no-project` to everything else, including `set_project` and `load_scene`. Pass `demo: true` ' +
      'to start from the demo stage (six visual tracks + generated music) instead of a blank ' +
      'timeline — that is what every skill and example assumes.',
    params: [
      p('name', 'string', 'Project name. Omit for the default "untitled".'),
      p('width', 'integer', 'Canvas width in px (default 1920). Must be >= 16 with height.'),
      p('height', 'integer', 'Canvas height in px (default 1080). Must be >= 16 with width.'),
      p('fps', 'number', 'Frame rate (default 30, max 240).'),
      p('demo', 'boolean', 'true = the demo stage (six visual tracks + generated music).'),
    ],
    writes: true,
  },

  /* ------------------------------------------------------------ 时间轴写 */
  {
    name: 'add_track',
    description:
      'Add a track. Visual tracks go to the TOP of tracks[] by default (tracks[0] is front-most, ' +
      'i.e. it composites last); audio tracks go to the end. Pass `index` to insert at a specific ' +
      'position (0 = front-most).',
    params: [
      req('kind', 'string', 'visual | audio', { enum: ['visual', 'audio'] }),
      p('name', 'string', 'Track name.'),
      p('index', 'integer', 'Insert position in tracks[] (0 = front-most). Default: visual = 0, audio = end.'),
    ],
    writes: true,
  },
  {
    name: 'remove_track',
    description: 'Remove a track and all of its clips (one undo entry).',
    params: [req('trackId', 'string', 'Track id.')],
    writes: true,
  },
  {
    name: 'move_track',
    description: 'Move a track from index `from` to index `to`. Track order IS compositing order.',
    params: [
      req('from', 'integer', 'Current index (0 = front-most).'),
      req('to', 'integer', 'Target index.'),
    ],
    writes: true,
  },
  {
    name: 'set_track',
    description:
      'Enable/disable or rename a track. A disabled track contributes nothing to the frame.\n' +
      'muted (visual tracks only) silences the EMBEDDED AUDIO of the video clips on that track ' +
      'while the picture stays — it also applies to exports. Audio tracks reject muted: their ' +
      '`enabled` already is the sound switch.',
    params: [
      req('trackId', 'string', 'Track id.'),
      p('enabled', 'boolean', 'Visibility.'),
      p('name', 'string', 'New name.'),
      p('muted', 'boolean', 'Visual tracks only: mute the embedded audio, keep the picture.'),
    ],
    writes: true,
  },
  {
    name: 'add_clip',
    description:
      "Add a source clip. kind: solid | algo | image | video | text | subtitle | three. For algo pass `generator` + " +
      '`params` (keys from get_capabilities; `generator` also accepts the display-name aliases in ' +
      'get_capabilities.defAliases.generators). For text, `doc` is optional: an empty document is created ' +
      'and you fill it with typo_* tools. For subtitle, pass `text` (one line, no typography document) and ' +
      'optionally `subtitleStyle` (keys: fontFamily / size / weight / color / align / vertical / writingMode / ' +
      'lineHeight / tracking / strokeWidth / strokeColor / shadow / shadowColor / shadowOffsetX / shadowOffsetY / ' +
      'shadowBlur / background / backgroundColor / backgroundRadius / backgroundPadding / backgroundOpacity; ' +
      'px sizes are at a 1080-high reference frame). ' +
      'For three, pass EITHER `code` (inline script, see ' +
      'get_capabilities.features.three) OR `ref: { plugin, name }` (a program the plugin ships — ' +
      'prefer this when the look should be reusable / editable in one place). ' +
      'Times in seconds.\n' +
      '`fit` defaults: solid = stretch (its source is a 1x1 texture, so contain would draw a ' +
      'centred SQUARE instead of filling the frame), everything else = contain. ' +
      'Adding a clip past the current end grows project.duration — that is intentional (the tail ' +
      'is what an outgoing transition fades into black); call set_project({duration}) if you need ' +
      'the old length back.\n' +
      'THREE CLIPS: the code is the clip content. Declare params() in that code if a human should ' +
      'tweak values; the returned values live in source.params and are written with ' +
      "set_params({ target: 'source' }). The reply carries `three: { ok, error, checked }` from a " +
      'one-frame trial run; if ok is false, fix the code with set_three_code before doing anything else.',
    params: [
      req('trackId', 'string', 'Visual track id.'),
      req('kind', 'string', 'solid | algo | image | video | text | subtitle | three | audio', {
        enum: ['solid', 'algo', 'image', 'video', 'text', 'subtitle', 'three', 'layout', 'audio'],
      }),
      req('start', 'number', 'Start time in seconds.'),
      req('end', 'number', 'End time in seconds (> start).'),
      p('id', 'string', 'Explicit clip id (for reproducible scripts).'),
      p('label', 'string', 'Clip label shown on the timeline.'),
      p('generator', 'string', 'Generator id (kind=algo).'),
      p('params', 'scalars', 'Generator parameters (kind=algo); param values (kind=three, keys from params()).'),
      p('color', 'string', 'Hex color (kind=solid).'),
      p('assetId', 'string', 'Asset id (kind=image | video | audio).'),
      p('srcIn', 'number', 'Source offset in seconds (kind=video | audio).'),
      p('speed', 'number', 'Playback speed (kind=video).'),
      p('doc', 'json', 'Typography document (kind=text). Omit for a blank document.'),
      p('text', 'string', 'Subtitle text, one or more lines (kind=subtitle). Required, non-empty.'),
      p('subtitleStyle', 'json', 'Partial subtitle style (kind=subtitle): fontFamily / size / weight / color / align / vertical / writingMode / lineHeight / tracking / strokeWidth / strokeColor / shadow / shadowColor / shadowOffsetX / shadowOffsetY / shadowBlur / background / backgroundColor / backgroundRadius / backgroundPadding / backgroundOpacity. writingMode: horizontal-tb | vertical-rl; background is boolean; shadow/background px sizes are on a 1080-high reference frame.'),
      p('code', 'string', 'JavaScript body for kind=three: define create(THREE, ctx) returning { scene, camera, update }.'),
      p('ref', 'json', 'kind=three alternative to `code`: { plugin, name } — use a three program the plugin ships (see plugin_list). Editing the plugin then updates every clip that references it.'),
      p('blend', 'string', 'Blend mode (see get_capabilities.blendModes).'),
      p('opacity', 'number', '0..1'),
      p('fit', 'string', 'contain | cover | stretch', { enum: ['contain', 'cover', 'stretch'] }),
      p('fadeSec', 'number', 'Fade in/out duration in seconds.'),
    ],
    writes: true,
  },
  {
    name: 'set_three_code',
    description:
      'Replace the code of a three clip. This is the ONLY way to change the code itself — the ' +
      'values declared by params() in that code are set with set_params (target:\'source\'), not ' +
      'by rewriting the code.\n' +
      'The code is a function body: define `create(THREE, ctx)` and return { scene, camera, update?, ' +
      'resize?, dispose? }. See get_capabilities.features.three for the full contract and a working ' +
      'example; get_scene returns inline code verbatim up to 16k chars (larger code comes back as ' +
      'codeChars/codeLines — read it with three_view), so read it, change a line, write it back.\n' +
      'Only inline clips own their code: a clip that references a plugin program rejects this call — ' +
      'edit the plugin with plugin_edit instead (that is what makes a ref update everywhere).\n' +
      'The code is compiled before writing (syntax errors are rejected with the engine message) and ' +
      'then TRIED for one frame at the clip start. The reply carries ' +
      '{ ok, error, checked, drawCalls, filled }: ' +
      "checked:'render' means a real frame was drawn; checked:'syntax' means only compilation was " +
      'verified (no renderer attached yet — drawCalls/filled are 0 and mean nothing). ' +
      'drawCalls=0 means the scene has nothing drawable; drawCalls>0 with filled=0 means it DID draw ' +
      'but every pixel is transparent or black (camera at/behind the near plane, wrong vertex ' +
      'shader, alpha 0) — neither throws, so check these numbers before assuming the scene is empty. ' +
      'drawCalls counts only the LAST renderer.render() call, so a clip with its own render() post ' +
      'chain reports 1 for a perfectly full scene: judge multi-pass clips by `filled`.',
    params: [
      CLIP_ID,
      req('code', 'string', 'Full replacement source. Read it back from get_scene first, then edit.'),
    ],
    writes: true,
  },
  {
    name: 'three_status',
    description:
      'Re-run the one-frame trial for a three clip without touching the project; tells you whether a ' +
      'blank layer means "my code throws" or "the scene is just empty". Use it after editing ' +
      'surrounding clips / before exporting, not instead of render_frame.',
    params: [CLIP_ID],
    writes: false,
  },
  {
    name: 'three_view',
    description:
      "Paginated, line-numbered read of an INLINE three clip's code. Each line is `  12 | code`; " +
      'the page ends with `[N more lines; continue with offset=M]` or `[end of file (N lines)]`. ' +
      'get_scene returns inline code verbatim only up to 16k chars — larger clips come back as ' +
      'codeChars/codeLines and are read here. A clip that references a plugin program has no code ' +
      'of its own: use plugin_view instead.',
    params: [
      CLIP_ID,
      p('offset', 'integer', '1-based start line. Default 1.'),
      p('limit', 'integer', 'Lines per page. Default 200, max 500.'),
    ],
    writes: false,
  },
  {
    name: 'three_grep',
    description:
      "Regex search inside an INLINE three clip's code. Returns 1-based line numbers and the whole " +
      'line; `total` is the hit count before `max`. `context` adds up to 2 lines before/after. ' +
      'An invalid regex is rejected. A clip that references a plugin program: use plugin_grep.',
    params: [
      CLIP_ID,
      req('pattern', 'string', 'JavaScript regex source (no flags; use ignoreCase).'),
      p('ignoreCase', 'boolean', 'Case-insensitive match.'),
      p('context', 'integer', 'Lines of context around each hit (0–2).'),
      p('max', 'integer', 'Max hits to return. Default 40, max 200.'),
    ],
    writes: false,
  },
  {
    name: 'add_effect_clip',
    description:
      'Add an effect clip. Two modes, pick deliberately:\n' +
      '1) adjustment layer (default): affects the composite of the tracks BELOW it, `affectDepth` ' +
      'limits it to the nearest N enabled tracks. Costs one extra track.\n' +
      '2) BOUND to one clip (`boundClipId`): the chain runs on that clip\'s own layer only, after ' +
      'placement and before its blend — z order is irrelevant, and it does not affect anything ' +
      'else. This is the one to use for beat-level accents (a 0.25s strobe on one shot): it needs ' +
      'no dedicated track per hit, and "which layer is this on" is explicit instead of implied by ' +
      'track position. A bound clip must be a source clip; `boundClipId` and `affectDepth` are ' +
      'mutually exclusive.\n' +
      'Tracks are cheap in the model but expensive for a human to read: prefer one effect clip with ' +
      'a longer chain (and curves) over a track per effect, and prefer `boundClipId` over a new ' +
      'track per accent.',
    params: [
      req('trackId', 'string', 'Visual track id.'),
      req('start', 'number', 'Start time in seconds.'),
      req('end', 'number', 'End time in seconds.'),
      p('chain', 'json', 'Array of { defId, values? } (defIds or aliases from get_capabilities).'),
      p('label', 'string', 'Clip label.'),
      p('fadeSec', 'number', 'Fade duration in seconds.'),
      p('affectDepth', 'integer', 'Only the nearest N enabled tracks below (0 = all). Not with boundClipId.'),
      p('boundClipId', 'string', 'Bind the chain to this source clip instead of using z order.'),
    ],
    writes: true,
  },
  {
    name: 'remove_clip',
    description: 'Remove a clip by id.',
    params: [CLIP_ID],
    writes: true,
  },
  {
    name: 'move_clip',
    description:
      'Move a clip to another track / start time. Placement follows project.overlapBehavior; ' +
      'a rejected placement changes nothing (read the error instead of retrying blindly).',
    params: [
      CLIP_ID,
      req('targetTrackId', 'string', 'Destination track id.'),
      req('newStart', 'number', 'New start time in seconds.'),
    ],
    writes: true,
  },
  {
    name: 'resize_clip',
    description: 'Trim one edge of a clip.',
    params: [
      CLIP_ID,
      req('edge', 'string', 'start | end', { enum: ['start', 'end'] }),
      req('time', 'number', 'New edge time in seconds.'),
    ],
    writes: true,
  },
  {
    name: 'split_clip',
    description: 'Split a clip at time `at`. Returns the left id (unchanged) and the new right id.',
    params: [CLIP_ID, req('at', 'number', 'Cut time in seconds, inside the clip.')],
    writes: true,
  },
  {
    name: 'sync_clip_keyframes',
    description:
      'Shift this clip\'s beat-anchored keyframes so they follow the clip start. Clips copied / ' +
      'pasted carry `keySyncAt` (the source start); after the copy is moved, beat-anchored curves ' +
      'still sit on the ORIGINAL beats (absolute time) while clip-relative curves already follow. ' +
      'This shifts only the anchored ones by (clip.start − keySyncAt) and updates the mark, so ' +
      'calling it twice does not double-shift. Returns how many curves moved (0 = nothing to do).',
    params: [CLIP_ID],
    writes: true,
  },
  {
    name: 'set_clip_props',
    description:
      'Patch clip fields. Whitelisted keys:\n' +
      '  label, fadeSec (visual clip cut fade), blend, opacity, transform { x, y, sx, sy, rot } ' +
      '(x/y are 0..1 anchors, rot is RADIANS), fit, affectDepth, boundClipId\n' +
      '  hidden — ANY clip (source / effect / audio): true takes it out of this frame (a visual ' +
      'clip contributes no picture, an audio clip or a video clip\'s embedded audio makes no ' +
      'sound) WITHOUT deleting it — the timeline span, curves and settings stay, so it is the ' +
      'cheap way to A/B a look. false restores it.\n' +
      '  fadeIn / fadeOut — AUDIO clips only, seconds. Clamped so fadeIn + fadeOut <= clip length; 0 removes.\n' +
      '  srcIn — audio / video source offset in seconds (shifting the content inside the clip, ' +
      'without moving its edges).\n' +
      '  crop — source clips: { left?, top?, right?, bottom? } as fractions of the SOURCE (0..1) that ' +
      'are cut away. It only narrows the visible window (AE Crop), it does not scale the content. ' +
      'null removes it; all-zero removes it too.\n' +
      '  quad — source clips: { tl, tr, br, bl }, each [x, y] in layer space (0..1 = the layer box). ' +
      'null removes it; a degenerate (zero-area) quad is rejected because it renders as nothing.\n' +
      '  key — image / video clips: chroma key { color: "#rrggbb" (or a palette ref like "@ink"), ' +
      'tolerance?, softness?, spill? } (0..1 each; omitted fields keep their current value). null removes it.\n' +
      '  palette — visual clips only: private palette id from get_capabilities().palette.themes, or ' +
      'null to inherit the project palette. For text clips this writes doc.theme; for other visual ' +
      'clips it writes clip.palette. Colour fields accept @bg/@ink/@text/@accent/@muted or @slot refs ' +
      'and resolve against this palette (project palette when unset).\n' +
      '  speed — video clips only, positive multiplier (1 = realtime, 2 = double speed, 0.05..100). ' +
      'It KEEPS the clip length: the same timeline span now consumes more (or less) source; the clip ' +
      'only shrinks when the source runs out (`applied.end` tells you the resulting end time). ' +
      'Setting it clears any `speed` keyframe curve — use set_curve for animated / reverse playback ' +
      '(negative values there mean REVERSE).\n' +
      'boundClipId (effect clips only) rebinds the chain to one source clip — null unbinds; it ' +
      'replaces affectDepth (they are mutually exclusive). ' +
      'Returns `applied` with the stored value of each field you sent (null = the effect is off; ' +
      'hidden is always a boolean).',
    params: [CLIP_ID, req('patch', 'json', 'Whitelisted fields only.', { schema: GROUP_PATCH_SCHEMA })],
    writes: true,
  },
  {
    name: 'set_params',
    description:
      "Set source params (target:'source') or one effect instance (target:'effect' + chainIndex). " +
      "target:'source' covers algo / solid / three / subtitle; for three the keys come from params() in the " +
      'clip code (unknown keys are rejected with `validIds`, values are clamped to the declared ' +
      'range / options / #rrggbb). For subtitle the keys are `text` plus the style keys ' +
      '(fontFamily / size / weight / color / align / vertical / writingMode / lineHeight / tracking / ' +
      'strokeWidth / strokeColor / shadow / shadowColor / shadowOffsetX / shadowOffsetY / shadowBlur / ' +
      'background / backgroundColor / backgroundRadius / backgroundPadding / backgroundOpacity) — unknown keys ' +
      'and out-of-domain values are rejected, and the reply ' +
      'carries the STORED values (clamps applied).\n' +
      "On target:'effect' you may pass `params`, `enabled`, `mask`, or any combination — switching a " +
      'single instance off is how you tell two candidate looks apart without removing anything.\n' +
      '`mask` binds an EXTERNAL mask texture to that instance (only effects whose capability lists ' +
      "`flags.mask: true`, e.g. grade-qualifier). Shape: { kind: 'clip', clipId, channel, invert? } reads " +
      "another clip's rendered layer, { kind: 'asset', assetId, channel, invert? } reads an image asset, " +
      'null removes it. channel is luma | alpha | r | g | b (default luma); invert:true uses 1 - channel. ' +
      'The referenced clip is ' +
      'evaluated at the same t as its own layer INCLUDING its bound effect chain, so it is a real ' +
      'dependency — a reference that would form a cycle (or nest deeper than 8) is rejected with ' +
      'code conflict.\n' +
      'Unknown keys are rejected — read get_capabilities first. Returns `values` with the stored ' +
      'value of each key you sent (defaults and clamps already applied), the stored `enabled`, and ' +
      'the stored `mask` (null = none).\n' +
      'Params of type `asset` (particles.spriteAsset / emitAsset, fluid.maskAsset, ' +
      'extrude-material-three.logoAsset — and any plugin generator that declares one) hold an ' +
      "assetId STRING, not a texture or a number. Use '' to unbind. Only image assets are " +
      'accepted; the id must already exist in the project. The keys are exactly the def params ' +
      "whose type is 'asset' (features.<generator>.assetParams exists for particles / fluid). " +
      'Presets are applied by writing their parameter values with set_params; ' +
      'names are in get_capabilities.features.particles.presets. For particles, `rate` is ' +
      'simulation steps per second and `life` is seconds. For fluid, `rate` is also steps per ' +
      'second, `force` is in domain heights per second, and `simRes` is a quality tier (the ' +
      'height of the 16:9 simulation domain), not the output resolution.',
    params: [
      CLIP_ID,
      req('target', 'string', 'source | effect', { enum: ['source', 'effect'] }),
      p('chainIndex', 'integer', 'Effect index inside the chain (required for target=effect).'),
      p('params', 'scalars', 'Parameter key/value pairs (optional when `enabled` / `mask` is given).'),
      p('enabled', 'boolean', "target=effect only: switch this instance on / off."),
      p(
        'mask',
        'json',
        "target=effect only: external mask { kind, clipId|assetId, channel, invert? } or null to remove.",
      ),
    ],
    writes: true,
  },
  {
    name: 'randomize_params',
    description:
      'Re-roll the parameters an algo / three clip declares as randomizable, in ONE undo step. ' +
      'The rules live in the parameter table, not in this tool: range draws inside its own min/max ' +
      '(snapped to step), select draws from its options excluding `auto`, checkbox is 50/50, and ' +
      'color participates ONLY when it declares an HSL window — free random RGB produces palette ' +
      'disasters, so an undeclared colour is left alone on purpose. Params with rebuild:true never ' +
      'participate (one roll would rebuild heavy geometry several times over). ' +
      '`keys` limits the roll to those keys (use it for "colours only"). Returns `values` with the ' +
      'stored value of every key it changed; keys it skipped are absent, not zero.',
    params: [
      CLIP_ID,
      p(
        'keys',
        'json',
        'Limit the roll to these parameter keys, e.g. ["tint","glow"]. Omit = every randomizable param.',
      ),
    ],
    writes: true,
  },
  {
    name: 'set_generator',
    description:
      "Replace an algo clip's generator (start / end / blend / non-generator curves are kept). " +
      'Params are reset to the new generator\'s defaults and then merged with `params`. ' +
      'Curves keyed by the OLD generator\'s params are deleted — they do not exist on the new one. ' +
      'Returns the stored generator + params.',
    params: [
      CLIP_ID,
      req('generator', 'string', 'Generator id, or an alias from get_capabilities.defAliases.generators.'),
      p('params', 'scalars', 'Parameter overrides for the new generator.'),
    ],
    writes: true,
  },
  {
    name: 'seed_pattern_from_asset',
    description:
      "Fill an algo clip's `pattern` parameter from a media-pool image (SVG / PNG). " +
      'Sampled by OPACITY at the current sim grid size (width x height): pixels with alpha >= 50% ' +
      'become live cells, colour and brightness are ignored. Also switches `seedMode` to ' +
      "'pattern' in the same undo step, so the picture becomes the initial state instead of " +
      'sitting next to a random seed. Returns the encoded pattern (WxH:base64) and the sampled size.',
    params: [
      CLIP_ID,
      req('param', 'string', 'Pattern parameter key (usually "pattern").'),
      ASSET_ID,
    ],
    writes: true,
  },
  {
    name: 'set_curve',
    description:
      'Attach a keyframe curve to a parameter, or pass null to remove it. Only range parameters ' +
      'can be keyframed.\n' +
      'CURVE SCHEMA — exactly these keys, no others:\n' +
      '{\n' +
      '  mode?: "keyframe" | "impulse" | "follower",   // default "keyframe"\n' +
      '  keys: [{\n' +
      '    t: number,          // SECONDS. Relative to clip.start, or to the anchored beat when\n' +
      '                        // curve.beatAnchor is set. Must be non-decreasing across keys.\n' +
      '    v: number,          // the value (NOT "value"), in the parameter\'s own unit\n' +
      '    interp?: "linear" | "step" | "smooth" | "bezier",  // default "smooth"; affects the\n' +
      '                        // segment FROM this key to the NEXT one\n' +
      '    hOut?: [dx, dy],    // bezier out-handle, offset from this key, [seconds, value]\n' +
      '    hIn?: [dx, dy]      // bezier in-handle, offset from this key, [seconds, value]\n' +
      '  }],\n' +
      '  beatAnchor?: { beat: number } | null,   // keys\' t=0 sits on that beat (follows BPM changes)\n' +
      '  impulse?: { decay: number },            // mode "impulse": decay seconds, default 0.3\n' +
      '  follower?: { attack: number; release: number }  // mode "follower", default 0.05 / 0.3\n' +
      '}\n' +
      'Example: {"keys":[{"t":0,"v":0,"interp":"smooth"},{"t":0.5,"v":1,"interp":"smooth"}]}\n' +
      'PARAM ADDRESSING — `param` accepts, in order of preference:\n' +
      '  - "<instanceId>.<key>" for an effect parameter (full id, or any unique prefix)\n' +
      '  - "<defId>.<key>" when only ONE instance of that effect exists in the chain,\n' +
      '    e.g. "blur.amount" (readable form; ambiguous defId returns both candidates)\n' +
      '  - "<key>" alone for a source param (opacity / transform.x / generator keys)\n' +
      '  - "speed" for a VIDEO clip: playback speed multiplier, one curve unit = "x". Negative\n' +
      '    values play the source BACKWARDS (reverse); the clip keeps its timeline span, so a\n' +
      '    negative run rewinds the source and may run past its head (frames clamp to the first\n' +
      '    one). Embedded audio is silent whenever the speed reaches <= 0.\n' +
      '  - "gain" for an audio clip\n' +
      'Not curvable => the error detail.allowed lists every legal key for that clip.',
    params: [
      CLIP_ID,
      req('param', 'string', 'Parameter key — see the addressing rules in the tool description.'),
      p('curve', 'curve', 'Curve object (schema in the description), or null to remove the curve.'),
    ],
    writes: true,
  },
  {
    name: 'list_modulators',
    description:
      'List the project modulators (project-level expressions that can drive any range parameter) ' +
      'with the parameters that reference them, plus the expression function vocabulary. ' +
      'Shape: { modulators: [{ id, name, expr, unit: { min, max }, refs: [{ clipId, clipLabel, ' +
      'param, slots }] }], functions: [{ name, arity }] }. ' +
      '`unit` only affects the UI range, not evaluation. Modulators are shared across the whole ' +
      'project — one definition is meant to drive many clips.',
    params: [],
    writes: false,
  },
  {
    name: 'set_modulator',
    description:
      'Create a modulator (omit `id`) or update one (pass `id`). Returns { id, created, expr, refs }. ' +
      'EXPRESSION LANGUAGE — closed-form only (no per-frame state, so seeking is exact):\n' +
      '  values: numbers, `t` (SECONDS, absolute), `beat` (absolute beats, fractional), pi / tau / e\n' +
      '  operators: + - * / % ^ , comparisons, `cond ? a : b`\n' +
      '  references: modulator("<id>") (cycles evaluate to 0), param("<key>")\n' +
      '  functions: sin cos tan abs floor ceil round fract sign sqrt exp log smooth(x) ' +
      'mod(a,b) pow(a,b) min(a,b) max(a,b) step(edge,x) atan2(y,x) clamp(x,lo,hi) ' +
      'map(x,inMin,inMax,outMin,outMax) noise(x,freq,seed) fbm(x,octaves,seed) ' +
      'lfo(t,freq,shape) rand(seed).\n' +
      '  `lfo` shape: 0 sin, 1 triangle, 2 saw, 3 square, 4 random-hold (one value per period).\n' +
      '  `noise` / `fbm` return -1..1 and are seeded by the project seed.\n' +
      'Example: `sin(t * 2 * pi) * 0.5` — half-amplitude sine at 1 Hz. ' +
      'The expression is parsed before it is stored; a syntax error is rejected with code+offset ' +
      'instead of silently evaluating to 0.',
    params: [
      p('id', 'string', 'Existing modulator id (omit to create a new one).'),
      p('name', 'string', 'Display name (<= 40 chars).'),
      p('expr', 'string', 'Expression source — see the language in the description.'),
      p('min', 'number', 'Display range lower bound (UI only, no clamping).'),
      p('max', 'number', 'Display range upper bound (UI only, no clamping).'),
    ],
    writes: true,
  },
  {
    name: 'remove_modulator',
    description:
      'Delete a modulator and detach it from every parameter that references it (one undo step). ' +
      'Returns { removed, refs } where refs is the number of slots that were detached — call ' +
      'list_modulators first if you need to know which params those were.',
    params: [req('id', 'string', 'Modulator id.')],
    writes: true,
  },
  {
    name: 'bind_modulator',
    description:
      'Attach a modulator to one range parameter of a clip, on top of any keyframe curve ' +
      '(both layers apply: curve first, then each slot in order). Returns the stored slots.\n' +
      'modes: add => v += gain * m ; mul => v *= mix(1, m, gain) (gain 0 = no effect, 1 = full).\n' +
      'gain is in the PARAMETER\'S OWN UNIT for add (e.g. 40 = 40 units of transform.x) and 0..1 ' +
      'for mul. Default gain 0.5, default mode add. Binding the same modulator in the same mode ' +
      'twice only updates the gain. `param` uses the same addressing as set_curve ' +
      '("<instanceId>.<key>", "<defId>.<key>", "<key>", "gain").',
    params: [
      CLIP_ID,
      req('param', 'string', 'Parameter key — same addressing rules as set_curve.'),
      req('modulatorId', 'string', 'Modulator id (from list_modulators).'),
      p('gain', 'number', 'Amplitude / blend weight. Default 0.5.'),
      p('mode', 'string', 'add | mul. Default add.', { enum: ['add', 'mul'] }),
    ],
    writes: true,
  },
  {
    name: 'unbind_modulator',
    description:
      'Detach modulators from a parameter. With `modulatorId` only that slot is removed; without ' +
      'it every slot on that parameter is cleared (the keyframe curve is untouched). ' +
      'Returns { param, slots } with the remaining slot count.',
    params: [
      CLIP_ID,
      req('param', 'string', 'Parameter key — same addressing rules as set_curve.'),
      p('modulatorId', 'string', 'Only remove this modulator. Omit to clear all of them.'),
    ],
    writes: true,
  },
  {
    name: 'add_effect',
    description:
      "Append (or insert at `index`) an effect instance to an effect clip's chain. Returns " +
      '{ instanceId, chainIndex, keyPrefix } — `keyPrefix + "<param>"` is exactly what set_curve ' +
      'expects for this instance (e.g. "b7f0…-4a.amount"), so there is no need to re-read the clip.',
    params: [
      CLIP_ID,
      req('defId', 'string', 'Effect def id, or an alias from get_capabilities.defAliases.effects.'),
      p('values', 'scalars', 'Parameter overrides (defaults are filled in).'),
      p('index', 'integer', 'Insert position (default: end).'),
      p('enabled', 'boolean', 'Create the instance disabled (default true).'),
    ],
    writes: true,
  },
  {
    name: 'remove_effect',
    description: 'Remove one effect instance from a chain.',
    params: [CLIP_ID, req('chainIndex', 'integer', 'Index inside the chain.')],
    writes: true,
  },
  {
    name: 'reorder_effect',
    description: 'Move an effect instance inside a chain.',
    params: [CLIP_ID, req('from', 'integer', 'Current index.'), req('to', 'integer', 'Target index.')],
    writes: true,
  },
  {
    name: 'set_transition',
    description:
      'Attach a transition to one edge of a source clip. side=out (default): window centred on clip.end, ' +
      'next clip on the same track is the incoming side. side=in: window centred on clip.start, previous ' +
      'clip is the outgoing side. When that neighbour is missing the other side is FULLY TRANSPARENT, ' +
      'so an intro/outro transition still works. Duration is clamped by both sides.',
    params: [
      CLIP_ID,
      req('defId', 'string', 'Transition id, or an alias from get_capabilities.defAliases.transitions.'),
      req('duration', 'number', 'Duration in seconds.'),
      p('values', 'scalars', 'Transition parameter overrides.'),
      p('side', 'string', 'in | out (default out)', { enum: ['in', 'out'] }),
    ],
    writes: true,
  },
  {
    name: 'clear_transition',
    description: 'Remove the transition on one edge of a clip (side defaults to out).',
    params: [CLIP_ID, p('side', 'string', 'in | out (default out)', { enum: ['in', 'out'] })],
    writes: true,
  },
  {
    name: 'get_asset_ranges',
    description:
      'Read the saved pre-clip In/Out ranges of a video asset, plus the activeRangeId. Times are ' +
      'source seconds; frames are given for the project fps.',
    params: [ASSET_ID],
    writes: false,
  },
  {
    name: 'set_asset_range',
    description:
      'Create or update (rangeId) one In/Out range on a video asset. Values are snapped to the frame ' +
      'grid and clamped to the asset duration; at least 1 frame. The first range becomes active.',
    params: [
      ASSET_ID,
      req('inSec', 'number', 'In point in source seconds.'),
      req('outSec', 'number', 'Out point in source seconds.'),
      p('name', 'string', 'Range name (generated when omitted).'),
      p('rangeId', 'string', 'Update an existing range instead of creating one.'),
    ],
    writes: true,
  },
  {
    name: 'remove_asset_range',
    description: 'Delete one saved range from a video asset.',
    params: [ASSET_ID, req('rangeId', 'string', 'Range id.')],
    writes: true,
  },
  {
    name: 'set_active_range',
    description:
      'Pick which saved range is used when the asset is inserted to the timeline. rangeId=null clears ' +
      'it (insert the full asset).',
    params: [ASSET_ID, p('rangeId', 'string', 'Range id, or null to clear.')],
    writes: true,
  },
  {
    name: 'detach_video_audio',
    description:
      'Move the embedded audio of a video clip onto a NEW audio track, aligned and locked to the video. ' +
      'The video is muted in the same step. Returns audioClipId + trackId.',
    params: [CLIP_ID],
    writes: true,
  },
  {
    name: 'set_audio_lock',
    description:
      'Lock or unlock a detached audio clip. While locked it follows the video clip on move / trim / ' +
      'split. Unlock keeps linkedVideoId but stops following.',
    params: [CLIP_ID, req('locked', 'boolean', 'true = follow the video again (snaps geometry now).')],
    writes: true,
  },
  {
    name: 'set_clip_audio',
    description:
      'Set audio properties of an audio clip OR a video clip (embedded track). gainDb is -60..+12 ' +
      '(0 = original, -60 = silent); fadeIn/fadeOut are seconds; muted only applies to video clips.',
    params: [
      CLIP_ID,
      p('gainDb', 'number', 'Static gain in dB (-60..+12).'),
      p('fadeIn', 'number', 'Fade-in in seconds.'),
      p('fadeOut', 'number', 'Fade-out in seconds.'),
      p('muted', 'boolean', 'Mute the embedded video track.'),
    ],
    writes: true,
  },
  {
    name: 'set_project',
    description: 'Change name / fps / resolution / duration / beatGrid / overlapBehavior. Each field is one undo entry.',
    params: [
      p('name', 'string', 'Project name (shown in the tab bar).'),
      p('fps', 'number', 'Frame rate.'),
      p('resolution', 'size', 'Canvas size.'),
      p('duration', 'number', 'Duration in seconds.'),
      p('beatGrid', 'json', '{ bpm, offset, beatsPerBar }.'),
      p('overlapBehavior', 'string', 'push | reject | trim', { enum: ['push', 'reject', 'trim'] }),
    ],
    writes: true,
  },
  {
    name: 'analyze_music',
    description:
      'Give yourself ears: analyse the song into a BAR-LEVEL music map. Returns sections with ' +
      'letters (A / B / A = the same musical material coming back), objective per-section numbers ' +
      '(energy 0-3 RELATIVE to this song, band shares, onset density, brightness, noisiness, ' +
      'boundary novelty), an INFERRED role hint (intro / build / drop / breakdown / outro — ' +
      'a guess from energy and boundary strength, NOT a fact; never tell the user "this is the ' +
      'chorus"), a drop timetable, and optionally a per-bar table. Boundaries are aligned to bar ' +
      'lines. Unless markSections:false, the sections are written into project.sections with ' +
      'source:"auto"; a re-run replaces only the auto ones and never touches sections the user ' +
      'marked or edited. Re-run after changing beatGrid — every bar coordinate moves. ' +
      'Then read render_music_map: the picture shows shape (a flat build, a sudden drop) that a ' +
      'table of numbers hides. If the grid could not be estimated, grid.source is "default" and ' +
      'the structure is still usable but do not trust it for beat-accurate cuts.',
    params: [
      p('clipId', 'string', 'Audio clip to analyse. Omit = the LONGEST decoded audio clip.'),
      p('minSectionBars', 'integer', 'Minimum section length in bars (2..32, default 4).'),
      p('markSections', 'boolean', 'Write boundaries into project.sections as source:"auto" (default true).'),
      p('includeBars', 'boolean', 'Also return the per-bar table (~6 numbers per bar). Default false.'),
    ],
    writes: true,
    slow: true,
  },
  {
    name: 'render_music_map',
    description:
      'Render the music map as ONE PNG: section ribbon (letter + energy + role), RMS envelope, ' +
      '5-band stack, onset density per bar, novelty curve with its threshold line, bar numbers, ' +
      'time ruler and the playhead. Use it right after analyze_music to check that the boundaries ' +
      'and drops match the edit you are about to build, and again after a big restructure. ' +
      'Numbers say "bar 23 has energy 2.7"; the picture says "this build is flat".',
    params: [
      p('clipId', 'string', 'Audio clip (same default as analyze_music).'),
      p('width', 'integer', 'PNG width 640..2400 (default 1600).'),
      p('height', 'integer', 'PNG height 360..1200 (default 520).'),
      p('t', 'number', 'Playhead marker in SECONDS (default = the current playhead).'),
    ],
    writes: false,
    slow: true,
  },
  {
    name: 'estimate_beat_grid',
    description:
      'Estimate BPM + offset from the EARLIEST audio clip and write them into beatGrid (same ' +
      'implementation as the toolbar button). Use it once after the user imported music, before ' +
      'placing anything on beats — a beat grid that is off by a few percent makes every accent ' +
      'land late. Fails loudly (no audio / silent / no clear pulse) instead of writing a guess; ' +
      'in that case set beatGrid by hand.',
    params: [],
    writes: true,
    slow: true,
  },
  {
    name: 'media_list',
    description:
      'The media pool: every asset with `id` / `kind` / `name`, whether it is in the project ' +
      '(a clip can reference it) or retained (removed but bytes still on disk), whether it is a ' +
      'LINKED file on the user\'s disk (`linked` / `stale`), whether the bytes are missing, its byte ' +
      'size, and `uses` = how many clips reference it (0 = unused). Also returns disk usage ' +
      '(trash / orphan counts) or null when the project has no directory. Read this before any ' +
      'delete/trash decision — never guess an asset id.',
    params: [],
    writes: false,
  },
  {
    name: 'media_op',
    description:
      'Operate the media pool. THESE MOVE OR DELETE FILES ON THE USER\'S DISK, so by default the ' +
      'call returns code=needs-approval and the app asks the user; the same call then runs once they ' +
      'confirm. (The user can turn "confirm media pool actions" off in settings.)\n' +
      'op:\n' +
      '  collect — copy a LINKED asset into the project folder (it becomes self-contained);\n' +
      '  relink — let the user pick a new source file for a linked/missing asset (needs a file dialog, ' +
      'may be unavailable in the browser);\n' +
      '  restore — bring a retained (removed) asset back into the project;\n' +
      '  trash — move a retained asset\'s file into assets/.trash (recoverable);\n' +
      '  delete — permanently delete a retained asset\'s file (NOT recoverable);\n' +
      '  trash_all / delete_all — the same for every retained asset;\n' +
      '  clear_trash — empty assets/.trash (only files already in the trash);\n' +
      '  cleanup_orphans — delete files in assets/ that no asset (active or retained) references.\n' +
      '`assetId` is required for collect / relink / restore / trash / delete. Returns how many items ' +
      'actually changed and the bytes freed — 0 means nothing happened (no project directory, asset ' +
      'not retained, source gone), not that it succeeded.',
    params: [
      req('op', 'string', 'collect | relink | restore | trash | delete | trash_all | delete_all | clear_trash | cleanup_orphans', {
        enum: [
          'collect',
          'relink',
          'restore',
          'trash',
          'delete',
          'trash_all',
          'delete_all',
          'clear_trash',
          'cleanup_orphans',
        ],
      }),
      p('assetId', 'string', 'Target asset (collect / relink / restore / trash / delete).'),
    ],
    writes: true,
  },
  {
    name: 'import_media',
    description:
      'Bring ONE file into the project as an asset, and by default also drop a clip for it. This is ' +
      'the ONLY way to get audio into the project — `analyze_music` / `estimate_beat_grid` need an ' +
      'audio CLIP, so without this they can only report "no audio".\n' +
      'Give `path` (absolute local path; only works where the app can read files — desktop shell, or ' +
      'the MCP gateway which forwards the bytes) or `url` (http/https; works everywhere). Keep the ' +
      'file extension in `name` when the URL has none — the extension is what decides the kind.\n' +
      'Same content is deduped (an existing asset is reused, `reused: true`). One file per call; max ' +
      '64 MiB. Returns `assetId` / `clipId` / `kind` / `durationSec` — pass `clipId` to the music ' +
      'tools. Read the media back with `media_list`. Subtitle files are not media: they only import ' +
      'through the timeline UI.',
    params: [
      p('path', 'string', 'Absolute local path (desktop / gateway only).'),
      p('url', 'string', 'http(s) URL to download from.'),
      p('name', 'string', 'Display name; its extension decides the kind. Omit = take it from path / url.'),
      p('trackId', 'string', 'Track to place the clip on. Omit = let the app pick (adds an audio track if needed).'),
      p('start', 'number', 'Clip start in SECONDS. Omit = 0.'),
    ],
    writes: true,
  },
  {
    name: 'rename_asset',
    description:
      'Rename an asset\'s DISPLAY name (what the media pool shows). Only project.assets[id].name ' +
      'changes — the file on disk, its extension, and a linked asset\'s path stay exactly as they are. ' +
      'Existing clips keep their own labels (those are separate user data). Empty name is rejected.',
    params: [
      ASSET_ID,
      req('name', 'string', 'New display name (trimmed; must not be empty).'),
    ],
    writes: true,
  },
  {
    name: 'edit_sections',
    description:
      'Add / split / rename / remove / move a section marker. Sections store ONLY their start time: ' +
      'a section ends where the next one begins, and the last one ends at project duration. That is ' +
      'why "mark the drop" is `add` and "cut this one here" is `split`.\n' +
      'op: add { start, name? } | split { sectionId, at } | rename { sectionId, name } | ' +
      'remove { sectionId } | move { sectionId, start }.\n' +
      'start / at are SECONDS. add clamps to [0, duration]; split fails when either half would be ' +
      'shorter than the minimum gap (nothing is changed in that case). ' +
      'Returns the full sections list (sorted, start only) — read it back instead of re-fetching the scene.',
    params: [
      req('op', 'string', 'add | split | rename | remove | move', {
        enum: ['add', 'split', 'rename', 'remove', 'move'],
      }),
      p('sectionId', 'string', 'Target section (split / rename / remove / move).'),
      p('start', 'number', 'Start time in SECONDS (add / move).'),
      p('at', 'number', 'Cut time in SECONDS (split).'),
      p('name', 'string', 'Display name (add / rename).'),
    ],
    writes: true,
  },
  {
    name: 'edit_issues',
    description:
      'Create / update / remove / clear review markers ("issues"): a coloured rectangle over ONE TIME ' +
      'RANGE (`start` … `end`) plus a note, marking something that renders wrong. The user adds them by ' +
      'right-clicking the preview at the playhead; the timeline draws the range as a coloured line and ' +
      'the Issues panel lists them. The marker is visible in the preview ONLY while the playhead is ' +
      'inside [start, end). Markers are ANNOTATIONS — they never change any rendered pixel.\n' +
      'op: add { x, y, start?, end?, w?, h?, color?, note } | ' +
      'update { issueId, x?, y?, start?, end?, w?, h?, color?, note? } | ' +
      'remove { issueId } | clear {} (every marker; one undo entry).\n' +
      'x / y are the CENTRE of the rectangle as 0..1 of the frame (0,0 = top-left, values outside are ' +
      'clamped). w / h are its size as 0..1 of the frame WIDTH / HEIGHT — a visually square marker needs ' +
      'h = w * resolution.w / resolution.h (default = a small square). start / end are SECONDS: start ' +
      'defaults to the playhead, end defaults to start + one frame, and the span is clamped to at least ' +
      'one frame inside the project. color is #rrggbb (omit to take the next palette colour). note is the ' +
      'comment text and is required for add / update.\n' +
      'Read them back from get_scene.issues (same fields plus index / frame / frames / pixel `rect`), not ' +
      'by re-fetching the whole scene. Returns the full list sorted by start.',
    params: [
      req('op', 'string', 'add | update | remove | clear', {
        enum: ['add', 'update', 'remove', 'clear'],
      }),
      p('issueId', 'string', 'Target marker id (update / remove).'),
      p('x', 'number', 'Centre X as 0..1 of the frame width (add / update).'),
      p('y', 'number', 'Centre Y as 0..1 of the frame height (add / update).'),
      p('start', 'number', 'Range start in SECONDS (add / update). Omit = current playhead.'),
      p('end', 'number', 'Range end in SECONDS, exclusive (add / update). Omit = start + one frame.'),
      p('w', 'number', 'Width as 0..1 of the frame width (add / update). Omit for the default square.'),
      p('h', 'number', 'Height as 0..1 of the frame height (add / update). See the square note above.'),
      p('color', 'string', 'Marker colour #rrggbb (add / update). Omit = next palette colour / keep current.'),
      p('note', 'string', 'Comment text, max 400 chars (add / update; must not be empty).'),
    ],
    writes: true,
  },
  {
    name: 'set_beat_marks',
    description:
      'Replace the manual beat marks — the points a user taps along with the music (the toolbar\'s ' +
      '"tap tempo" modal writes the same field). Values are SECONDS. They are extra magnetic points ' +
      'for timeline snapping and are drawn as dashed lines over the timeline; they do NOT change ' +
      'beatGrid (bpm/offset), audio features, or any clip. Use them when the melody / hits do not ' +
      'sit on the uniform BPM grid, and read them from get_scene before editing: send the FULL list ' +
      '([] clears it). Unsorted input is sorted and values closer than 1 ms collapse. Returns the ' +
      'stored list (ascending) — read it back instead of re-fetching the scene.',
    params: [
      req(
        'marks',
        'numberArray',
        'Full list of mark times in SECONDS. [] clears; order does not matter (stored ascending).',
      ),
    ],
    writes: true,
  },
  {
    name: 'load_scene',
    description:
      'Replace the whole project content with a Project JSON (one undo entry). Prefer semantic calls ' +
      'for local edits; use this for wholesale re-composition. Do not paste the whole project in ' +
      'context unless you must — read with detail:ids first.',
    params: [req('project', 'json', 'A complete Project object.')],
    writes: true,
  },
  {
    name: 'begin_transaction',
    description: 'Open a transaction so the following writes collapse into ONE undo entry.',
    params: [],
    writes: false,
  },
  {
    name: 'commit_transaction',
    description: 'Close the transaction opened by begin_transaction.',
    params: [p('label', 'string', 'Undo label.')],
    writes: true,
  },
  {
    name: 'cancel_transaction',
    description: 'Roll back everything since begin_transaction.',
    params: [],
    writes: true,
  },
  {
    name: 'undo',
    description: 'Undo one entry.',
    params: [],
    writes: true,
  },
  {
    name: 'redo',
    description: 'Redo one entry.',
    params: [],
    writes: true,
  },

  /* ---------------------------------------------------------------- 排版 */
  {
    name: 'typo_add_element',
    description:
      "Add a text / shape / image element. element.kind selects the variant: " +
      "{kind:'text', text, frame?, style?, fill?, boxFill?, boxStroke?} | " +
      "{kind:'shape', shape, frame?, fill?, stroke?, radius?, sides?, waist?, inner?, angle?, corners?, path?, imageFill?} | " +
      "{kind:'image', assetId, frame?, fit?, radius?, crop?, key?, quad?, adjust?, recolor?, border?, filter?}. " +
      'Every variant also accepts `animation` (one) or `animations` (array) — same schema as ' +
      'typo_set_animation (preset / keys / custom css), so the element can arrive already ' +
      'animated in ONE call — plus `transform3d` for element-level 3D. ' +
      'Frames are { x, y, w, h, rot } in document px (rot in radians). Returns the stored element. ' +
      'Defaults you must know: a shape or generated shape is created with fill:none and no ' +
      'stroke — nothing is drawn unless you pass `fill` / `stroke` (the editor UI uses an accent ' +
      'fill, the agent path deliberately does not). For text, fill:{kind:\'solid\',color} is ' +
      'applied to style.color (gradient / radial / texture stay in `fill`). ' +
      '`autoHeight:true` (text default) keeps width fixed and lets height follow the content. ' +
      'Units: radius / inner / corners in px, waist is 0..1, angle in degrees, ' +
      'fontSize / letterSpacing in px; element `shadows` are document px while text `style.shadow` ' +
      'uses fontSize multiples.',
    params: [OPT_CLIP_ID, req('element', 'json', 'Element input (see description and schema).', { schema: ELEMENT_SCHEMA })],
    writes: true,
  },
  {
    name: 'typo_add_elements',
    description:
      'Add many elements in ONE call and ONE undo entry. `elements` is an array of the same ' +
      'element inputs as typo_add_element; array order IS z order (later = in front). Use this ' +
      'instead of a long serial chain of typo_add_element calls. Returns { elementIds, elements } ' +
      'with the stored values.',
    params: [
      OPT_CLIP_ID,
      req('elements', 'json', 'Array of element inputs (same shape as typo_add_element.element).', {
        schema: { type: 'array', items: ELEMENT_SCHEMA },
      }),
    ],
    writes: true,
  },
  {
    name: 'typo_add_generated_shape',
    description:
      'Insert one of the 22 procedural SVG generators (rings, barcodes, contours, ...). Pass genId and ' +
      'optionally params / seed; the element becomes an ordinary shape afterwards. Read the ' +
      "generator's `notes` in get_typography_capabilities for units and clamping. Returns the " +
      'stored element.',
    params: [
      OPT_CLIP_ID,
      req('genId', 'string', 'Generator id (get_typography_capabilities({sections:["generators"]})).'),
      p('params', 'scalars', 'Generator parameters.'),
      p('seed', 'integer', 'Unsigned 32-bit seed (deterministic output).'),
      p('frame', 'json', 'Optional { x, y, w, h, rot }.', { schema: FRAME_SCHEMA }),
      p('name', 'string', 'Element name.'),
      p('fill', 'json', 'Paint object.', { schema: PAINT_SCHEMA }),
      p('stroke', 'json', 'Stroke object or null.', { schema: STROKE_SCHEMA }),
    ],
    writes: true,
  },
  {
    name: 'typo_search_icons',
    description:
      'Search the built-in Lucide icon set (kebab-case names: "arrow-up", "search", "circle-dot"). ' +
      'Multi-word queries are AND over the name; ranking is prefix hit first, then shorter name, then ' +
      'alphabetical. Returns { total, names } — `total` counts every hit, `names` is capped by `limit`. ' +
      'An empty query lists names from the start of the alphabet. Queries without latin letters ' +
      '(CJK etc.) return EMPTY: the names are English, so translate the concept to an English word ' +
      'first ("arrow" for an arrow, "trash" for delete).',
    params: [
      req('query', 'string', 'English keywords; empty = list from the start.'),
      p('limit', 'integer', 'Max names to return (1..100, default 40).'),
    ],
    writes: false,
  },
  {
    name: 'typo_add_icons',
    description:
      'Insert Lucide icons as ordinary shapes (fill none + round stroke), one element per name, ONE call = ' +
      'ONE undo entry. `names` are exact kebab-case names from typo_search_icons; unknown names are ' +
      'rejected BEFORE the document changes and the error lists them. Each element is named after its ' +
      'icon, so get_typography_doc tells you which icon it is. Default look: fill {kind:"none"} + solid ' +
      'stroke (default accent color) with width ICON_STROKE_WIDTH = 100/12, i.e. visually the same ' +
      'weight as Lucide; override with `stroke` or later via typo_update_element. Several names are laid ' +
      'out as a near-square grid in the canvas centre; `frame` applies only when exactly one name is ' +
      'given. Returns { elementIds, elements } with the stored values.',
    params: [
      OPT_CLIP_ID,
      req('names', 'stringArray', 'Icon names, e.g. ["arrow-up","search"]. One element per name.'),
      p('frame', 'json', 'Optional { x, y, w, h, rot } in document px (single icon only).', {
        schema: FRAME_SCHEMA,
      }),
      p('stroke', 'json', 'Optional Stroke object overriding the default one.', { schema: STROKE_SCHEMA }),
    ],
    writes: true,
  },
  {
    name: 'typo_update_element',
    description:
      'Patch one element: name, frame, blend, opacity, visible, locked, text, runs, style, fill, boxFill, ' +
      'boxStroke, glyphStroke (text only: {color, width}, -webkit-text-stroke), autoHeight ' +
      '(text only), stroke, radius, sides, waist, inner, angle, corners (corner-rect only: ' +
      '[top-left, top-right, bottom-right, bottom-left] px), evenOdd, fit, crop, ' +
      'runs (text only: inline rich text `[{ text, style? }]` — replaces the whole run list; style keys ' +
      'are fontFamily / fontSize / fontWeight / fontStyle / letterSpacing / color / textDecoration / ' +
      'highlight; runs wins over text when both are sent), ' +
      'shadows (array of {color, dx, dy, blur}, DOCUMENT PX), blur (px), ' +
      'text style.shadow ({color, dx, dy, blur} or array; dx/dy/blur are MULTIPLES OF fontSize), ' +
      'depth (0..1: how much this element follows the camera — 0 = infinitely far / never moves, ' +
      '1 = glued to it; null removes it), ' +
      'transform3d (MERGES — send only {rotate:{y:35}} to tilt; null removes 3D), ' +
      'path (shape:"svg" only — writing it clears the generator binding, i.e. it bakes the shape; ' +
      'pair it with pathUnit:"px" for text-outline paths), pathUnit, clipFrame, ' +
      'gen (to re-seed a generated shape), animations (replace the list) / animation (replace ' +
      'with one) / addAnimation (append) / removeAnimations:true. ' +
      'Image-only: crop ({x,y,w,h} source ratios 0..1, or null = restore the full image), ' +
      'key (chroma key {color #rrggbb, tolerance?, softness?, spill?} — MERGES, null removes), ' +
      'quad ({tl,tr,br,bl}, each [x,y] in 0..1 frame space — null removes), ' +
      'adjust ({brightness,contrast,saturation,sharpen,soften,curves} — MERGES, null removes; ' +
      'curves is {master?,r?,g?,b?:[{x,y}]} in 0..1), recolor ({color,shadow,amount 0..1} — colors are ' +
      '#rrggbb hex; MERGES, null removes), ' +
      'border ({color #rrggbb or @theme ref, width} px, drawn inside; null removes), filter ({id,amount 0..1, ' +
      'shadow?,highlight? #rrggbb for duotone}, ids in ' +
      'get_typography_capabilities({sections:["images"]}).images.filter.ids; null removes). ' +
      'Also see typo_image_op for crop-aspect / crop-reset / crop-box / clip-shape / align-canvas. ' +
      'Shape-only: imageFill ({assetId,fit}) clips that ' +
      'picture to the path — while it is set, `fill` is ignored (this is what crop-to-shape produces). ' +
      'Unknown keys are ignored. ' +
      'Returns the whole element ' +
      "as stored, so you don't need to re-read the document to confirm it landed. " +
      "For text, fill:{kind:'solid',color} writes style.color (same field, one semantics).",
    params: [OPT_CLIP_ID, ELEMENT_ID, req('patch', 'json', 'Whitelisted fields.', { schema: ELEMENT_PATCH_SCHEMA })],
    writes: true,
  },
  {
    name: 'typo_update_elements',
    description:
      'Patch many elements in ONE call and ONE undo entry. `updates` is [{ elementId, patch }]. ' +
      'Every id is validated before anything changes. Returns { changed, elements } with the ' +
      'stored values — use this to restyle a whole set (e.g. 21 layers) without 21 round trips.',
    params: [
      OPT_CLIP_ID,
      req('updates', 'json', 'Array of { elementId, patch } (same patch keys as typo_update_element).', {
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              elementId: { type: 'string' },
              patch: { type: 'object', description: 'Same patch keys as typo_update_element.patch.' },
            },
            required: ['elementId', 'patch'],
          },
        },
      }),
    ],
    writes: true,
  },
  {
    name: 'typo_set_animation',
    description:
      'Attach / replace / clear element animations (the same CSS animation system the editor ' +
      'uses — it renders in exports too, driven by the project clock).\n' +
      'PREFERRED form (structured track):\n' +
      '  { prop: "<channel | css-property>", keys: [ { t, v, ease?, color? }, ... ], loop?, ' +
      'easing?, direction?, fill? }\n' +
      'ONE animation animates ONE property. prop is x | y | sx | sy | rot | opacity | blur, or any ' +
      'CSS property name in kebab-case ("letter-spacing", "clip-path", "color", "transform"). ' +
      'keys[].t is ABSOLUTE SECONDS from the clip start (not 0..1 and not frames); { beat: n } is ' +
      'also accepted. keys[].v is a number (x/y px, sx/sy factor, rot degrees, opacity 0..1, blur ' +
      'px) or a raw CSS string for custom properties. keys[].ease is the easing of the segment that ' +
      'STARTS at that key (keyword or [x1,y1,x2,y2]); omit it to inherit the animation easing. ' +
      'keys[].color is an optional #rrggbb marker for the keyframe list in the editor — purely ' +
      'visual (it never reaches the style sheet), and it is echoed back on read. ' +
      'delay / duration are DERIVED from the first and last key (passing them changes nothing). ' +
      'To stagger properties, send SEVERAL animations with mode:"add" — each one becomes its own ' +
      'CSS animation with its own delay, so opacity and movement can start at different times. ' +
      'Do not animate the same property twice on the SAME target layer.\n' +
      'target (optional): "box" (default) animates the whole element box, so the text-box fill ' +
      'and border move with it (clip-path clips the box, rot spins the whole block). "content" ' +
      'animates only the text / svg / image itself and leaves the text-box background still — ' +
      'use it only when that is explicitly what you want. Both layers may animate the same ' +
      'property independently.\n' +
      'Other accepted forms:\n' +
      '  { css: "<@keyframes blocks + animation shorthand>", duration?, delay?, loop?, easing?, ' +
      'direction?, fill? }\n' +
      '  { preset: "<name>", duration?, delay?, loop?, easing?, direction?, fill?, params? } ' +
      '(expands into structured tracks)\n' +
      '  { keys: [ { at, opacity?, x?, y?, sx?, sy?, rot?, blur? }, ... ], duration?, delay?, ' +
      'loop?, easing? }  (legacy: at is 0..1 or { beat: n }; expands into one animation per ' +
      'property, t = delay + at * duration)\n' +
      'css is the editor\'s "custom animation" syntax: one or more `@keyframes name{…}` blocks plus ' +
      'ONE top-level `animation: name 1s ease 0s 1 normal both;` (comma-separate several). A bare ' +
      'keyframes body (`from{opacity:0}to{opacity:1}`) still works and takes its timing from ' +
      'duration / delay / loop / easing. Any animatable CSS property is allowed and names are ' +
      'namespaced per element — use this for 3D flips, clip-path wipes, color / background motion. ' +
      'Rejected (with the exact reason): top-level selectors, @import / @charset / @namespace, tags.\n' +
      'Preset names: call get_typography_capabilities({sections:["animations"]}).animations.presets (e.g. fade-in, ' +
      'slide-in-up, zoom-in, pop, spin, pulse, shake, blur-in).\n' +
      'x / y are px offsets, sx / sy scale, rot in DEGREES, blur in px, opacity 0..1. 2..20 keys. ' +
      'duration / delay are SECONDS. loop: "once" | "infinite" | number.\n' +
      'Pass animation:null to remove every animation from the element. mode:"add" stacks ' +
      'animations instead of replacing (each one gets its own wrapper, so fade + shake compose). ' +
      'Returns the stored element with the full animation list (prop + keys included, so it can be ' +
      'edited and sent back verbatim).',
    params: [
      OPT_CLIP_ID,
      ELEMENT_ID,
      p('animation', 'json', 'Animation object (schema above), or null to clear.', { schema: ANIMATION_SCHEMA }),
      p('mode', 'string', 'replace (default) | add', { enum: ['replace', 'add'] }),
    ],
    writes: true,
  },
  {
    name: 'typo_copy_style',
    description:
      "Paint ONE element's look onto other elements — the editor's format painter (what:'format') and " +
      "animation painter (what:'animation'), in ONE call and ONE undo entry.\n" +
      "what:'format' copies the APPEARANCE only: fill (a shape's fill lands on a text box's boxFill and " +
      'vice versa), stroke (same mapping), radius, text style (font / size / weight / line-height / ' +
      'align / color / decoration / highlight), image processing (fit / crop / key / quad / adjust / ' +
      'recolor / border / filter) and element shadows + blur. It never copies content (runs, assetId), ' +
      'geometry (frame, transform3d) or opacity / blend.\n' +
      "what:'animation' REPLACES the targets' animations with copies of the source's (ids are " +
      'regenerated; an empty source clears them).\n' +
      'Fields the target kind does not have are silently skipped (a shape has no fit / crop). ' +
      'Returns { changed, elements } with the stored values; changed = 0 means nothing differed.',
    params: [
      OPT_CLIP_ID,
      req('sourceId', 'string', 'Element to copy from.'),
      req('targetIds', 'stringArray', 'Elements to paint (the source itself is ignored).'),
      p('what', 'string', '"format" (default) | "animation"', { enum: ['format', 'animation'] }),
    ],
    writes: true,
  },
  {
    name: 'typo_set_scripts',
    description:
      'Replace the whole per-frame script list of a typography document (one undo entry; array ' +
      'order = execution order). [] clears it; omitting the field elsewhere keeps it.\n' +
      'Each entry: { id?, name?, code, enabled?, targets?, needs? }.\n' +
      'code is the body of a SYNCHRONOUS function with `ctx` in scope:\n' +
      '  ctx.t / ctx.frame / ctx.fps / ctx.duration / ctx.w / ctx.h / ctx.seed\n' +
      '  ctx.el(id) / ctx.els(kind?) -> handle: style(decls), transform({x,y,rotate,scale,skew}),\n' +
      '    opacity(v), visible(b), attr(name,value), path(d), var(name,value), canvas(), box(), d\n' +
      '  ctx.chars(elId) -> per-character handles (needs:["chars"])\n' +
      '  ctx.rand(i), ctx.ease(name,x), ctx.clamp/lerp/smoothstep, ctx.morph(dA,dB,k), ctx.hsl, ctx.log\n' +
      'transform: x/y in document px, rotate in DEGREES. path(d) applies to shape:"svg" elements and ' +
      'uses that element\'s pathUnit. canvas() returns a 2D context sized to the element (needs:["canvas"]).\n' +
      'Rules: stateless per frame (same t must give the same pixels), no Math.random / Date.now / ' +
      'timers / fetch (shadowed), no await, no DOM nodes of your own. Limits: 8 scripts, 20k chars ' +
      'each, 64k total, 5k writes per frame, 12 ms hard budget per script. Read ' +
      'get_typography_capabilities({sections:["scripts"]}).scripts for the full API, limits and examples.\n' +
      'IMPORTANT: scripts only run after the user enables the global preference (off by default). ' +
      'While off the document renders exactly as if it had no scripts — tell the user to enable ' +
      'them instead of assuming the effect is visible.',
    params: [
      OPT_CLIP_ID,
      req('scripts', 'json', 'Array of script objects (schema above); [] clears the list.', { schema: SCRIPTS_SCHEMA }),
    ],
    writes: true,
  },
  {
    name: 'typo_measure',
    description:
      'Measure a typography document WITHOUT rendering: per-element frame, measured text content ' +
      'height / line count / clipped overflow, how far elements stick out of the canvas, and ' +
      'pairwise overlaps (text-on-text flagged). Use it instead of guessing pixels when text ' +
      'overflows its box or elements collide, and before moving things around by trial and error. ' +
      'Text sizes are measured in the browser; `estimated:true` means no DOM was available. ' +
      'For `autoHeight:true` text (the default) the height follows content: `overflowY` is reported ' +
      'as 0 (no vertical clipping), while `overflowX` stays real. For text elements `fontResolved` ' +
      'is false when a declared font family (element or inline run) does not render on this machine ' +
      '— the measurement is then in a fallback face; summary.unresolvedFonts lists those families. ' +
      'Check get_typography_capabilities({sections:["fonts"]}).fonts for valid families.',
    params: [OPT_CLIP_ID, p('elementIds', 'stringArray', 'Only these elements. Omit = all.')],
    writes: false,
  },
  {
    name: 'typo_set_text',
    description: 'Replace an element\'s text (discards inline per-run formatting of the old runs).',
    params: [OPT_CLIP_ID, ELEMENT_ID, req('text', 'string', 'New plain text (may contain newlines).')],
    writes: true,
  },
  {
    name: 'typo_remove_element',
    description: 'Remove one element from the document.',
    params: [OPT_CLIP_ID, ELEMENT_ID],
    writes: true,
  },
  {
    name: 'typo_reorder_element',
    description:
      'Change z order. Array index = z order (later = in front).\n' +
      'op: front | back | forward | backward, or `index` to move to an absolute position ' +
      '(0 = furthest back, elements.length-1 = frontmost) — use it to slot an element between two ' +
      'specific ones, which the four relative ops cannot express.',
    params: [
      OPT_CLIP_ID,
      ELEMENT_ID,
      req('op', 'string', 'front | back | forward | backward | index', {
        enum: ['front', 'back', 'forward', 'backward', 'index'],
      }),
      p('index', 'integer', 'Target array index (op:"index"). Clamped to the element count.'),
    ],
    writes: true,
  },
  {
    name: 'typo_group',
    description: 'Group elements so they share a background / border shell. Members become contiguous in z order.',
    params: [
      OPT_CLIP_ID,
      req('elementIds', 'stringArray', 'At least 2 element ids.'),
      p('name', 'string', 'Group name.'),
    ],
    writes: true,
  },
  {
    name: 'typo_ungroup',
    description: 'Ungroup the groups that these elements belong to.',
    params: [OPT_CLIP_ID, req('elementIds', 'stringArray', 'Element ids.')],
    writes: true,
  },
  {
    name: 'typo_update_group',
    description:
      "Style a group's backing box (the shell behind its members). `typo_group` only creates it — " +
      'without this call the shell stays invisible (fill:none, no stroke).\n' +
      'patch: { name?, fill?, stroke?, radius?, padding? }.\n' +
      'fill is a Paint (kind none | solid | linear | radial | texture). stroke is a Stroke ' +
      '({ color, width, style, paint? }) or null (null removes the border). radius / padding are ' +
      'document px; padding is how far the shell extends beyond the members. ' +
      'Returns the stored group.',
    params: [OPT_CLIP_ID, req('groupId', 'string', 'Group id (from typo_group / get_typography_doc).'), req('patch', 'json', 'Whitelisted fields only.', { schema: GROUP_PATCH_SCHEMA })],
    writes: true,
  },
  {
    name: 'typo_boolean',
    description:
      'Boolean two or more unlocked shapes. z order is the document order, not the order of `elementIds`.\n' +
      'op: union | difference | intersection | xor.\n' +
      'DIFFERENCE subtracts with the BOTTOM-most shape as the minuend ("drawn later cuts what was ' +
      'drawn earlier").\n' +
      'The result is ONE new `shape:"svg"` element placed where the topmost operand was; the operands ' +
      'are removed and the result carries no animations. An empty result (no overlap / fully ' +
      'subtracted) is an error and changes nothing — treat it as a signal, not a failure to retry. ' +
      'Returns the new element id (and its stored view).',
    params: [
      OPT_CLIP_ID,
      req('elementIds', 'stringArray', 'Two or more shape element ids.'),
      req('op', 'string', 'union | difference | intersection | xor', {
        enum: ['union', 'difference', 'intersection', 'xor'],
      }),
    ],
    writes: true,
  },
  {
    name: 'typo_divide',
    description:
      'Divide overlapping shapes into non-overlapping pieces (one element per region). Each piece ' +
      'inherits the look of the operand that covers it topmost, so A-minus-B keeps A\'s fill and the ' +
      'overlap takes B\'s — that is what makes "split" preserve the original look. Operands are ' +
      'removed, result pieces keep the original group. Returns their ids.',
    params: [
      OPT_CLIP_ID,
      req('elementIds', 'stringArray', 'Two or more shape element ids.'),
    ],
    writes: true,
  },
  {
    name: 'typo_convert_to_path',
    description:
      'Bake elements into explicit SVG paths (irreversible in one step, but one undo entry).\n' +
      '- parametric shapes (rect / ellipse / star …): converted in place (same id), path written in ' +
      'the 0..100 authored space, shape params cleared;\n' +
      '- generated shapes (`gen`): only the generator binding is dropped — their path is already baked;\n' +
      '- text elements: real glyph outlines (DOM layout + HarfBuzz), replaced by one or more ' +
      '`shape:"svg"` elements with `unit:"px"` paths. The first keeps the element id; several results ' +
      'are wrapped in a new group (padding 0).\n' +
      'All-or-nothing: a missing font / vertical text / synthetic bold fails the whole call and nothing ' +
      'is changed. Text conversion is slow. Returns the resulting element ids.',
    params: [OPT_CLIP_ID, req('elementIds', 'stringArray', 'Elements to bake (shape or text).')],
    writes: true,
    slow: true,
  },
  {
    name: 'typo_hand_drawn',
    description:
      'Hand-drawn style: perturb the outline of shapes with smooth random wobble, like a sketch ' +
      'drawn by hand. The result is BAKED into the path (shape becomes "svg", unit "px") — the ' +
      'element id, fill, stroke, animations and group are kept, while parametric shape fields ' +
      'and the generator binding are cleared. Holes (rings / frames / glyph outlines) stay holes: ' +
      'the displacement of every point is clamped by its distance to the nearest non-adjacent edge, ' +
      'so the outline cannot cross itself. Calling it again on the same elements adds more wobble.\n' +
      'amplitude is the max displacement in document px (default ≈ short side × 0.026, capped 1.4..8); ' +
      'wavelength is the noise period in px (default ≈ short side × 0.5, 24..120); seed makes the ' +
      'result reproducible (omit for a fresh wobble per element). Text / image elements are skipped ' +
      '(they have no outline to perturb). Returns the ids it changed.',
    params: [
      OPT_CLIP_ID,
      req('elementIds', 'stringArray', 'Shape element ids (at least one).'),
      p('amplitude', 'number', 'Max displacement in document px (0.2..48).'),
      p('wavelength', 'number', 'Noise wavelength in document px (8..400).'),
      p('seed', 'integer', 'PRNG seed; the same seed + geometry reproduces the same wobble.'),
    ],
    writes: true,
  },
  {
    name: 'typo_image_op',
    description:
      'Image geometry tools (the editor "Image Format" ribbon actions), ONE op per call, one ' +
      'undo entry. `elementIds` must name unlocked image elements (ids are validated before ' +
      'anything changes). Returns { elementIds, changed } where elementIds are the ones actually ' +
      'modified. Ops://n' +
      '- crop-aspect { ratio }: crop to a SOURCE aspect ratio (width / height, positive number; ' +
      '1 = square, 1.7778 = 16:9) as a centered window — needs the asset\'s stored pixel size. ' +
      'contain / none fit is switched to cover so the window fills the frame.\n' +
      '- crop-reset: restore the full image (drops `crop`; same as the crop menu "original").\n' +
      '- crop-box { elementIds: [one id], box: { x0, y0, x1, y1 } }: same as dragging a crop box ' +
      'on the canvas. box is in ELEMENT-LOCAL px (unrotated frame, origin = frame top-left, ' +
      'axes across frame.w / frame.h); it shrinks the frame to the cropped region and writes the ' +
      'matching crop. Degenerate results (< 1% of the source on an axis) are ignored.\n' +
      '- clip-shape { shape }: turn images in place into a shape clipped to the picture (kind ' +
      'becomes "shape", fill none, imageFill {assetId, fit:"cover"}); id, frame, name, blend, ' +
      'opacity, visibility, lock, animations, transform3d, shadows, blur and group are preserved. ' +
      'shape is a preset key from SHAPE_PRESETS (rect, round-rect, corner-rect, notched-rect, ' +
      'ellipse, triangle, pentagon, hexagon, octagon, star5, star6, trapezoid, parallelogram, ' +
      'diamond, pie, arc, chord, crescent, ring, frame, arrow); "line" is rejected.\n' +
      '- align-canvas { mode }: mode = center | center-h | center-v | fit | fill | stretch. ' +
      'center* moves the frame to the canvas center; fit / fill scale the frame to fit / fill the ' +
      'canvas keeping its current aspect (centered) and set fit to contain / cover; stretch fills ' +
      'the canvas and sets fit to fill.',
    params: [
      OPT_CLIP_ID,
      req('op', 'string', 'crop-aspect | crop-reset | crop-box | clip-shape | align-canvas', {
        enum: ['crop-aspect', 'crop-reset', 'crop-box', 'clip-shape', 'align-canvas'],
      }),
      req('elementIds', 'stringArray', 'Unlocked image element ids (crop-box: exactly one).'),
      p('ratio', 'number', 'crop-aspect: source aspect ratio width / height (> 0).'),
      p('box', 'json', 'crop-box: { x0, y0, x1, y1 } in element-local px.', {
        schema: {
          type: 'object',
          properties: {
            x0: { type: 'number' },
            y0: { type: 'number' },
            x1: { type: 'number' },
            y1: { type: 'number' },
          },
          required: ['x0', 'y0', 'x1', 'y1'],
        },
      }),
      p('shape', 'string', 'clip-shape: shape preset key (e.g. rect, ellipse, round-rect, star5).'),
      p('mode', 'string', 'align-canvas: center | center-h | center-v | fit | fill | stretch', {
        enum: ['center', 'center-h', 'center-v', 'fit', 'fill', 'stretch'],
      }),
    ],
    writes: true,
  },
  {
    name: 'typo_set_canvas_size',
    description:
      'Change the document canvas (design resolution). Two real intents, so it is a switch:\n' +
      '- scaleContent:true  = "change the format": every element frame, font size, letter spacing, ' +
      'stroke width, shadow / blur and 3D px value is rescaled by the w-ratio and h-ratio, so the ' +
      'composition is preserved (a 16:9 title card becomes the same card in 9:16, stretched per axis).\n' +
      '- scaleContent:false = only the canvas changes: elements keep their pixel positions, so the ' +
      'composition shifts and anything outside the new canvas is cropped.\n' +
      'Returns the stored size. Text clips fit their own document, so this is per-clip.',
    params: [
      OPT_CLIP_ID,
      req('size', 'size', 'New canvas size in px (both >= 2).'),
      p('scaleContent', 'boolean', 'Rescale elements / type with the canvas (default false).'),
    ],
    writes: true,
  },
  {
    name: 'typo_set_camera',
    description:
      'Set the typography 2.5D camera (parallax) BASE pose. The fields MERGE onto the current camera; ' +
      'null resets it to identity.\n' +
      'x / y = pan in DOCUMENT PX (positive x = the camera looks right, so elements slide left); ' +
      'zoom = magnification 0.05..40 (1 = none); rot = roll in DEGREES.\n' +
      'Only elements with `depth` react (set it with typo_update_element.depth): depth 0 (default) = ' +
      'infinitely far, it never moves; depth 1 = glued to the camera (pans, scales and rotates with it); ' +
      'values in between blend linearly — that difference IS the parallax.\n' +
      'A channel that has keyframes IGNORES this base — use typo_set_camera_animation for those. ' +
      'The camera never changes the layer rect: content pushed outside the canvas is cropped by the ' +
      'canvas edge. Returns the stored base camera, or null when it is identity.',
    params: [
      OPT_CLIP_ID,
      req('camera', 'json', '{ x?, y?, zoom?, rot? } (partial ok), or null to reset.', { schema: CAMERA_SCHEMA }),
    ],
    writes: true,
  },
  {
    name: 'typo_set_camera_animation',
    description:
      "Keyframe ONE camera channel (document-level animation; the elements' own animations are " +
      'unrelated). REPLACES that channel\'s whole key list — pass null or [] to delete the channel ' +
      'and fall back to the base pose from typo_set_camera.\n' +
      'keys = [{ t, v, ease? }]: t is ABSOLUTE SECONDS inside the clip (0 = clip start), v is in the ' +
      "channel's unit (x / y px, zoom magnification, rot DEGREES). ease applies to the segment going " +
      'from this key to the next: "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out" | ' +
      '[x1,y1,x2,y2] | { steps, jump }.\n' +
      'Channels are independent: keyframing zoom does not touch x / y / rot, and values before the ' +
      'first key / after the last key hold. Read the current keys back from get_typography_doc → ' +
      'cameraTracks (and write the same shape back).',
    params: [
      OPT_CLIP_ID,
      req('channel', 'string', '"x" | "y" | "zoom" | "rot".'),
      req('keys', 'json', '[{ t, v, ease? }] (>= 1 key), or null / [] to remove the track.', { schema: CAMERA_KEYS_SCHEMA }),
    ],
    writes: true,
  },
  {
    name: 'typo_layout',
    description:
      "Arrange elements. op: align (axis left|center-h|right|top|middle|bottom; target canvas|selection) | " +
      "distribute (axis h|v, needs >=3) | grid (cols, rows?, gap?, margin?) | row | column. " +
      'Omit elementIds to lay out every unlocked element. margin is in document px and applies to ' +
      'align (target:"canvas"), grid, row and column; align touches the canvas edge when omitted, ' +
      'while grid / row / column default to round(min(w, h) * 0.06) (65 at 1920x1080). ' +
      'Pass margin ~round(min(w, h) * 0.06) or more to keep aligned type off the edge.',
    params: [
      OPT_CLIP_ID,
      req('op', 'string', 'align | distribute | grid | row | column', {
        enum: ['align', 'distribute', 'grid', 'row', 'column'],
      }),
      p('axis', 'string', 'align/distribute axis.'),
      p('target', 'string', 'canvas | selection (align only).', { enum: ['canvas', 'selection'] }),
      p('elementIds', 'stringArray', 'Elements to move.'),
      p('cols', 'integer', 'grid columns.'),
      p('rows', 'integer', 'grid rows.'),
      p('gap', 'number', 'Gap in px.'),
      p('margin', 'number', 'Outer margin in document px (applies to align/grid/row/column).'),
    ],
    writes: true,
  },
  {
    name: 'typo_set_background',
    description: "Set the document background Paint (kind none | solid | linear | radial | texture).",
    params: [OPT_CLIP_ID, req('paint', 'json', 'Paint object.', { schema: PAINT_SCHEMA })],
    writes: true,
  },
  {
    name: 'typo_set_theme',
    description:
      'Switch the color theme (null = default). Only elements whose colors are theme REFERENCES ' +
      '(`@accent1`, `@dk1.l80` …) recolor — raw hex stays as authored.\n' +
      'Three scopes, each ONE undo entry:\n' +
      '- "clip" (default): this document only.\n' +
      '- "default": the project default theme only — the palette non-typography color fields ' +
      'resolve against, and what new text clips inherit. Existing documents are NOT touched ' +
      '(same as the inspector color card\'s scheme picker).\n' +
      '- "project": project default + EVERY text document (the "recolor the whole film" move).\n' +
      'Per-clip isolation matters: use "clip" or "default" unless the user asked for the whole ' +
      'project. Theme ids come from get_typography_capabilities({sections:["themes"]}).themes; unknown ids are ' +
      'rejected instead of silently falling back to the default.',
    params: [
      OPT_CLIP_ID,
      p('theme', 'string', 'Theme id, or null for the default.'),
      p('scope', 'string', 'clip (default) | default | project', {
        enum: ['clip', 'default', 'project'],
      }),
    ],
    writes: true,
  },
  {
    name: 'typo_save_theme',
    description:
      'Create or update a CUSTOM color theme, and immediately make it the current one (same as the ' +
      'editor). Custom themes live in the project (`customThemes`), built-ins are read-only.\n' +
      'Fields: { id?, base?, name?, colors?, scope? }.\n' +
      '- id: update that existing custom theme (must exist). With scope:"clip" and other text ' +
      'clips still using it, a COPY is made for this clip (returned theme.id is the copy) so ' +
      'one clip\'s theme never repaints another\'s. Omit to create a new one.\n' +
      '- base: clone this theme (built-in or custom) as the starting point. Omit = the theme the ' +
      'document uses now.\n' +
      '- colors: PARTIAL patch, e.g. { "dk1": "#0b0b0f", "accent1": "#ff8a00" }. Keys must be real ' +
      'slots (get_typography_capabilities({sections:["themeSlots"]}).themeSlots); values must be hex. Omitted slots keep ' +
      'the base value, so you never have to read the whole palette back.\n' +
      '- scope: clip (default) | project (apply to every text document too).\n' +
      'Returns the stored theme (id / name / full colors) — reuse `theme.id` with typo_set_theme.',
    params: [
      OPT_CLIP_ID,
      p('id', 'string', 'Existing custom theme id (update instead of create).'),
      p('base', 'string', 'Theme id to clone as the base (built-in or custom).'),
      p('name', 'string', 'Display name.'),
      p('colors', 'json', 'Partial slot → hex patch.', { schema: THEME_COLORS_SCHEMA }),
      p('scope', 'string', 'clip (default) | project', { enum: ['clip', 'project'] }),
    ],
    writes: true,
  },
  {
    name: 'typo_remove_theme',
    description:
      'Delete a CUSTOM theme and clean every reference to it (`project.typographyTheme` + per-document ' +
      'themes), so no dangling ids are left behind. Built-in themes cannot be removed.',
    params: [req('themeId', 'string', 'Custom theme id (from get_typography_capabilities({sections:["themes"]}).themes).')],
    writes: true,
  },
  {
    name: 'typo_replace_doc',
    description:
      'Replace the whole typography document (one undo entry). Bad elements are dropped instead of ' +
      'failing the whole call — check the returned `dropped` count. Keys/fields that were not ' +
      'recognised come back in `droppedKeys` (e.g. "elements[2].colour"); animation entries that ' +
      'failed validation come back in `droppedAnimations` (e.g. "elements[2].animations[0]") — ' +
      'nothing is silently normalised away. Animations (preset, keys AND custom css), inline runs ' +
      'and `scripts` (omit the field to keep them) are preserved, so a document read with ' +
      'detail:full can be edited and written straight back. Shape elements follow the same agent ' +
      'defaults as typo_add_element (omitted fill = none, omitted stroke = null).',
    params: [
      OPT_CLIP_ID,
      req('doc', 'json', 'A complete TypographyDocument.', { schema: DOCUMENT_SCHEMA }),
    ],
    writes: true,
  },

  /* ---------------------------------------------------------------- 插件 */
  {
    name: 'plugin_try',
    description:
      'Validate + import + compile a single-file plugin in memory (no disk write). Returns qualified ' +
      "ids ('<plugin>/<local>' — `effects`, `generators`, `hooks` and `three` program refs) and " +
      'structured issues. ' +
      'OMIT `source` to apply the current draft (after plugin_edit) or the installed file on disk — ' +
      'you do not have to resend the whole file for a small fix. Provide `source` only for the first ' +
      'version of a new plugin. Requires explicit user approval (the source runs in the page ' +
      'immediately): without it this returns code=needs-approval and the panel asks the user. ' +
      'Call help(plugin-api) before writing source.',
    params: [
      req('id', 'string', 'Plugin id: [a-z0-9][a-z0-9._-]*'),
      p('name', 'string', 'Display name (defaults to the draft / installed name).'),
      p('source', 'string', 'Complete ESM source exporting `plugin`. Omit to use the draft.'),
    ],
    writes: false,
    slow: true,
  },
  {
    name: 'plugin_view',
    description:
      'Read a plugin source with line numbers, one page at a time. `offset` is the 1-based start ' +
      'line (default 1), `limit` is lines per page (default 200, max 500). Every line is prefixed ' +
      "like `  12 | code`; the last line of `text` is either `[N more lines; continue with " +
      "offset=M]` or `[end of file (N lines)]`. `origin` says whether you are reading the " +
      'in-memory draft (`draft`) or the installed file (`file`). Use this instead of pulling the ' +
      'whole source.',
    params: [
      req('pluginId', 'string', 'Plugin id (from plugin_list / plugin_try).'),
      p('offset', 'integer', '1-based start line. Default 1.'),
      p('limit', 'integer', 'Lines per page. Default 200, max 500.'),
    ],
    writes: false,
  },
  {
    name: 'plugin_edit',
    description:
      'Replace ONE exact literal in the plugin source. `oldString` must occur exactly once: 0 ' +
      'matches returns not-found, 2+ returns invalid-argument with the matching line numbers in ' +
      '`detail.lines` (add surrounding lines to disambiguate). Edits the in-memory draft only — ' +
      'nothing runs, nothing is written. Apply with plugin_try (omit `source`), then persist with ' +
      'plugin_install. Read with plugin_view / plugin_grep first.',
    params: [
      req('pluginId', 'string', 'Plugin id.'),
      req('oldString', 'string', 'Exact literal to replace. Must match exactly once.'),
      req('newString', 'string', 'Replacement text. Empty string deletes the match.'),
    ],
    writes: false,
  },
  {
    name: 'plugin_grep',
    description:
      'Search a plugin source with a regular expression. Returns matched lines with 1-based `line` ' +
      'numbers and the full line text; `total` is the count before `max` truncation. `context` ' +
      'adds up to 2 lines before/after each hit. Invalid regex → invalid-argument.',
    params: [
      req('pluginId', 'string', 'Plugin id.'),
      req('pattern', 'string', 'JavaScript regex source (no flags; use ignoreCase).'),
      p('ignoreCase', 'boolean', 'Case-insensitive match.'),
      p('context', 'integer', 'Lines of context around each hit (0–2).'),
      p('max', 'integer', 'Max matches to return. Default 40, max 200.'),
    ],
    writes: false,
  },
  {
    name: 'plugin_check',
    description:
      'Static syntax check of a plugin source: parses it as ESM with acorn and NEVER executes it. ' +
      'Issues carry 1-based line/column and a stable code: syntax | import | dynamic-import | ' +
      'no-export | bad-format (plugins are single-file, so any import fails at load time). Also ' +
      'returns `exports` (statically visible names). Cheaper than plugin_try — use it before asking ' +
      'the user to run anything.',
    params: [req('pluginId', 'string', 'Plugin id.')],
    writes: false,
  },
  {
    name: 'plugin_install',
    description:
      'Write the tried plugin into the project plugins/ directory (or global plugin store when scope:"global"). ' +
      'Requires explicit user approval: without it this returns code=needs-approval and the panel asks the user.',
    params: [
      req('pluginId', 'string', 'Plugin id from plugin_try.'),
      p('scope', 'string', 'project (default) | global', { enum: ['project', 'global'] }),
    ],
    writes: false,
  },
  {
    name: 'plugin_list',
    description: 'Installed plugins with status, scope, permissions, counts, issues and whether a draft exists.',
    params: [p('scope', 'string', 'project (default) | global', { enum: ['project', 'global'] })],
    writes: false,
  },
  {
    name: 'plugin_discard',
    description: 'Drop the in-memory draft (does not delete an installed file).',
    params: [req('pluginId', 'string', 'Plugin id.')],
    writes: false,
  },
  {
    name: 'plugin_remove',
    description: 'Unregister a plugin and delete its file from the project (or global) plugin directory.',
    params: [
      req('pluginId', 'string', 'Plugin id.'),
      p('scope', 'string', 'project (default) | global', { enum: ['project', 'global'] }),
    ],
    writes: false,
  },
  {
    name: 'plugin_source',
    description: 'Return the current draft source (for review / diffing).',
    params: [req('pluginId', 'string', 'Plugin id.')],
    writes: false,
  },
  {
    name: 'plugin_ui',
    description:
      'Plugin panels (manifest v3). action:"list" returns every installed plugin with its panels ' +
      '({ pluginId, panelId, name, icon, kind: float|modal|dock, side: left|right }) and actions ' +
      '(id, name, params). `side` is which dock column a panel lives in (left = beside the icon ' +
      'rail, right = shares the inspector column, one collapsible section per panel); it is ' +
      'fixed by the manifest, not by UI state. ' +
      'action:"open"/"close" toggles ONE panel on screen (UI state only, project content unchanged). ' +
      'Panels with icon:null have no rail button — open them through this tool. ' +
      'Do not drive a panel by opening it; call its actions with plugin_invoke instead.',
    params: [
      req('action', 'string', 'list | open | close', { enum: ['list', 'open', 'close'] }),
      p('pluginId', 'string', 'Plugin id (required for open / close).'),
      p('panelId', 'string', 'Panel id from plugin_ui list (required for open / close).'),
    ],
    writes: false,
  },
  {
    name: 'plugin_invoke',
    description:
      'Run a plugin action: actions[] declared by manifest v3, e.g. "apply a font to the selected ' +
      'text elements". This is the SAME code path as the buttons inside the plugin panel, so it is ' +
      'the agent-reachable way to use a plugin. `args` is an object keyed by the action params ' +
      '(shape from plugin_ui list: key / type / defaultValue / min / max / options). Omitted params ' +
      'use their defaultValue; UNKNOWN keys are rejected. Returns { value, truncated } — value is ' +
      'whatever the action returned, truncated to 16KB with truncated:true. ' +
      'An action that writes does so through the control plane, so each call is ONE undo step.',
    params: [
      req('pluginId', 'string', 'Plugin id.'),
      req('actionId', 'string', 'Action id from plugin_ui list.'),
      p('args', 'json', 'Action arguments keyed by param name.'),
    ],
    writes: true,
  },
  {
    name: 'plugin_export_preflight',
    description:
      'Run a plugin exporter preflight check (read-only compatibility warnings and estimated files/bytes). ' +
      'Final export disk write stays a user-triggered shell action.',
    params: [
      req('pluginId', 'string', 'Plugin id.'),
      req('exporterId', 'string', 'Exporter id from plugin_ui list.'),
      p('args', 'json', 'Exporter arguments keyed by param name.'),
    ],
    writes: false,
  },
  {
    name: 'plugin_import',
    description:
      'Run a plugin importer (manifest v5) wrapped in an atomic transaction. Pass file text/base64 ' +
      'content and filename; omitted params use defaultValue and unknown keys are rejected.',
    params: [
      req('pluginId', 'string', 'Plugin id.'),
      req('importerId', 'string', 'Importer id from plugin_ui list.'),
      req('filename', 'string', 'Logical file name including extension.'),
      p('content', 'string', 'File content (utf8 text or base64).'),
      p('encoding', 'string', 'utf8 (default) | base64', { enum: ['utf8', 'base64'] }),
      p('args', 'json', 'Importer arguments keyed by param name.'),
    ],
    writes: true,
  },

  /* ---------------------------------------------------------------- 导出 */
  {
    name: 'export',
    description:
      'Export the project. format: mp4 | png (zip of the sequence) | gif. frameRange uses FRAME ' +
      'numbers, left-closed right-open. Large exports take a while; prefer small sizes for checks.',
    params: [
      req('format', 'string', 'mp4 | png | gif', { enum: ['mp4', 'png', 'gif'] }),
      p('frameRange', 'frameRange', '{ from, to } in frames.'),
      SIZE,
      p('frameStep', 'integer', 'Render every Nth frame (GIF).'),
    ],
    writes: false,
    slow: true,
  },
];

/** `name → spec`。会话层与执行器都按它查。 */
export const TOOL_BY_NAME = new Map(AGENT_TOOLS.map((t) => [t.name, t]));

/* ------------------------------------------------------- JSON Schema 产出 */

function paramSchema(param: ToolParam): Record<string, unknown> {
  const base: Record<string, unknown> = { description: param.desc };
  if (param.kind === 'json' && param.schema) {
    Object.assign(base, param.schema);
    base.description = param.desc;
    if (param.enum) base.enum = [...param.enum];
    return base;
  }
  switch (param.kind) {
    case 'string':
      base.type = 'string';
      break;
    case 'number':
      base.type = 'number';
      break;
    case 'integer':
      base.type = 'integer';
      break;
    case 'boolean':
      base.type = 'boolean';
      break;
    case 'size':
      base.type = 'object';
      base.properties = { w: { type: 'integer' }, h: { type: 'integer' } };
      base.required = ['w', 'h'];
      base.additionalProperties = false;
      break;
    case 'scalars':
      base.type = 'object';
      base.additionalProperties = { type: ['number', 'string'] };
      break;
    case 'frameRange':
      base.type = 'object';
      base.properties = { from: { type: 'integer' }, to: { type: 'integer' } };
      base.required = ['from', 'to'];
      base.additionalProperties = false;
      break;
    case 'curve':
      base.type = ['object', 'null'];
      break;
    case 'stringArray':
      base.type = 'array';
      base.items = { type: 'string' };
      break;
    case 'numberArray':
      base.type = 'array';
      base.items = { type: 'number' };
      break;
    default:
      // `json`: 结构由控制平面校验，这里只要求是对象。
      base.type = ['object', 'array', 'string', 'number', 'boolean', 'null'];
      break;
  }
  if (param.enum) base.enum = [...param.enum];
  return base;
}

export interface OpenAiTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/**
 * 一个工具参数的 JSON Schema（`type:'object'`）。
 *
 * 抽出来是因为 **Anthropic 也要用**：它的 `input_schema` 与 OpenAI 的 `parameters`
 * 是同一份东西，只是外面套的壳不同。写两份的话，某个参数的 `enum` / `required`
 * 迟早只有一边更新。
 */
export function toolParameters(spec: ToolSpec): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const param of spec.params) {
    properties[param.key] = paramSchema(param);
    if (param.required) required.push(param.key);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

/** Chat Completions 的 `tools` 数组。 */
export function openAiTools(specs: readonly ToolSpec[] = AGENT_TOOLS): OpenAiTool[] {
  return specs.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: toolParameters(t) },
  }));
}
