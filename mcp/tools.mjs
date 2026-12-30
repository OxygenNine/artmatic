/**
 * tools.mjs — MCP 工具清单 + 入参校验。
 *
 * **这一层的定位**（方案 `docs/agent-control-plane.md` §2.1）：网关是**薄壳** ——
 * 不含业务逻辑（业务在页面内的控制平面里），只做三件事：
 *   1. schema：把工具入参的形状声明一次，同时产出 JSON Schema（给 `tools/list`）
 *      与校验函数（给 `tools/call`）；
 *   2. 协议适配：MCP ⇄ CDP；
 *   3. 错误归一：控制平面本来就不抛异常，这里只保证**校验失败也是同一种形状**。
 *
 * ## 为什么把「声明」与「校验」放在同一个来源
 *
 * 各写一份的 bug 形态很具体：JSON Schema 里改了枚举、校验函数忘了跟着改，
 * 于是「客户端按 schema 传的值被网关拒掉」——而两边看起来都对。
 * 所以这里只有一张表：`F.*` 描述字段，`buildSchema` 与 `validateArgs` 都读它。
 *
 * ## 为什么拒绝未知字段
 *
 * 拼错一个参数名（`trackid` / `clipID`）如果不报错，MCP 客户端会以为调用成功了，
 * 而工具用的是默认值 —— 这是最难查的一类「静默」。所以
 * `additionalProperties: false` 与校验里的 unknown-key 拒绝是**同一个决定**。
 *
 * ## 单位纪律
 *
 * `t` 是**秒**（控制平面会吸附到帧栅格）；要帧号的地方字段名带 `Frame`
 * （`frameRange.from` / `frameStep`）。与 `src/agent/types.ts` 顶部那条是同一件事。
 */

/* --------------------------------------------------------------- 字段声明 */

/**
 * 字段类型。`json` 是给 `tools/list` 的 JSON Schema 片段，`check` 是校验函数的
 * 单值判据（返回错误描述或 null）。
 */
const KINDS = {
  string: {
    json: () => ({ type: 'string' }),
    check: (v) => (typeof v === 'string' ? null : '必须是字符串'),
  },
  number: {
    json: () => ({ type: 'number' }),
    check: (v) => (typeof v === 'number' && Number.isFinite(v) ? null : '必须是有限数字'),
  },
  integer: {
    json: () => ({ type: 'integer' }),
    check: (v) => (Number.isInteger(v) ? null : '必须是整数'),
  },
  boolean: {
    json: () => ({ type: 'boolean' }),
    check: (v) => (typeof v === 'boolean' ? null : '必须是布尔值'),
  },
  /** `{ w, h }`：像素尺寸。非整数会被渲染层四舍五入，这里先挡住。 */
  size: {
    json: () => ({
      type: 'object',
      properties: { w: { type: 'integer' }, h: { type: 'integer' } },
      required: ['w', 'h'],
      additionalProperties: false,
    }),
    check: (v) => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return '必须是 { w, h }';
      if (!Number.isInteger(v.w) || !Number.isInteger(v.h)) return 'w / h 必须是整数';
      if (v.w < 2 || v.h < 2) return 'w / h 至少为 2';
      return null;
    },
  },
  /** `Record<string, number | string>`：特效 / 生成器参数表。 */
  scalars: {
    json: () => ({ type: 'object', additionalProperties: { type: ['number', 'string'] } }),
    check: (v) => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return '必须是对象';
      for (const [k, x] of Object.entries(v)) {
        if (typeof x !== 'number' && typeof x !== 'string') return `${k} 必须是数字或字符串`;
        if (typeof x === 'number' && !Number.isFinite(x)) return `${k} 不是有限数字`;
      }
      return null;
    },
  },
  /**
   * `Record<string, number | string | boolean>`：插件动作的参数表。
   *
   * 比 `scalars` 多一个布尔（`checkbox` 型参数）—— 动作的校验在页面内
   * （`plugins/action-args.ts`），这里只挡「根本不是对象」与 NaN。
   */
  actionArgs: {
    json: () => ({ type: 'object', additionalProperties: { type: ['number', 'string', 'boolean'] } }),
    check: (v) => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return '必须是对象';
      for (const [k, x] of Object.entries(v)) {
        const t = typeof x;
        if (t !== 'number' && t !== 'string' && t !== 'boolean') return `${k} 必须是数字、字符串或布尔值`;
        if (t === 'number' && !Number.isFinite(x)) return `${k} 不是有限数字`;
      }
      return null;
    },
  },
  /** `{ from, to }`：**帧号**，左闭右开。 */
  frameRange: {
    json: () => ({
      type: 'object',
      properties: { from: { type: 'integer' }, to: { type: 'integer' } },
      required: ['from', 'to'],
      additionalProperties: false,
    }),
    check: (v) => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return '必须是 { from, to }';
      if (!Number.isInteger(v.from) || !Number.isInteger(v.to)) return 'from / to 必须是整数帧号';
      if (v.from < 0) return 'from 不能为负';
      if (v.to <= v.from) return 'to 必须大于 from（左闭右开）';
      return null;
    },
  },
  /** `Curve | null`：形状由控制平面深校验（它才是知道键约定的一方），这里只看外壳。 */
  curve: {
    json: () => ({ type: ['object', 'null'] }),
    check: (v) => (v === null || (typeof v === 'object' && !Array.isArray(v)) ? null : '必须是曲线对象或 null'),
  },
  /** `Camera | null`：字段（x / y / zoom / rot）的夹取由控制平面做，这里只看外壳。 */
  camera: {
    json: () => ({ type: ['object', 'null'] }),
    check: (v) => (v === null || (typeof v === 'object' && !Array.isArray(v)) ? null : '必须是镜头对象或 null'),
  },
  /** 字符串数组（能力清单按 id 过滤、排版元素的 id 列表）。 */
  stringArray: {
    json: () => ({ type: 'array', items: { type: 'string' } }),
    check: (v) => {
      if (!Array.isArray(v)) return '必须是字符串数组';
      for (const x of v) if (typeof x !== 'string') return '数组元素必须是字符串';
      return null;
    },
  },
  /** 透传：结构由控制平面校验（它才有 schema 与注册表）。 */
  any: {
    json: () => ({}),
    check: () => null,
  },
};

const F = Object.fromEntries(
  Object.entries(KINDS).map(([name, def]) => [name, (extra = {}) => ({ kind: name, ...extra })]),
);

/**
 * 一个「指向已有对象」的 id 字段：**一律必需**。
 *
 * 每张表里的 id 都是「你要改哪一个」，没有可省略的余地 —— 省了就只能靠猜，
 * 而猜错的表现是改到别的片段上（还会入撤销栈，用户以为自己没动过那一段）。
 * 合法性（这个 id 真的存在吗）由控制平面判，它才有 `Project`。
 */
const ID = (what) => F.string({ required: true, description: `${what} id。` });

/* ------------------------------------------------------------- Schema 产出 */

/** 字段声明 → JSON Schema 片段。 */
export function fieldSchema(spec) {
  // `schema` 是给 `any`（控制平面自校验的嵌套 payload）补真实 JSON Schema 形状。
  const base = spec.schema ? { ...spec.schema } : KINDS[spec.kind].json();
  const out = { ...base };
  if (spec.description) out.description = spec.description;
  if (spec.enum) {
    out.enum = spec.enum;
    if (!out.type) out.type = 'string';
  }
  if (spec.minimum !== undefined) out.minimum = spec.minimum;
  if (spec.maximum !== undefined) out.maximum = spec.maximum;
  if (out.type === undefined && !out.enum && out.additionalProperties === undefined) {
    // `any`：JSON Schema 里空对象即「任意」
    return out;
  }
  return out;
}

export function buildSchema(args) {
  const properties = {};
  const required = [];
  for (const [name, spec] of Object.entries(args)) {
    properties[name] = fieldSchema(spec);
    if (spec.required) required.push(name);
  }
  return {
    type: 'object',
    properties,
    required,
    // 见文件头：拼错的参数名必须报错，不许静默取默认值。
    additionalProperties: false,
  };
}

function bad(message, detail) {
  return { ok: false, error: { code: 'invalid-argument', message, ...(detail ? { detail } : {}) } };
}

/**
 * 校验一次工具调用的入参。**不抛异常** —— 失败也是一种正常返回值
 * （与控制平面的 `{ ok, data }` 包法是同一个理由）。
 */
export function validateArgs(tool, raw) {
  const args = raw === undefined || raw === null ? {} : raw;
  if (typeof args !== 'object' || Array.isArray(args)) {
    return bad('参数必须是对象');
  }

  const spec = tool.args ?? {};
  const unknown = Object.keys(args).filter((k) => !(k in spec));
  if (unknown.length > 0) {
    return bad(`不认识的参数：${unknown.join(', ')}`, { unknown, known: Object.keys(spec) });
  }

  const value = {};
  for (const [name, def] of Object.entries(spec)) {
    const v = args[name];
    if (v === undefined) {
      if (def.required) return bad(`缺少必需参数 ${name}`);
      continue;
    }
    const err = KINDS[def.kind].check(v);
    if (err) return bad(`${name}：${err}`, { field: name });
    if (def.enum && !def.enum.includes(v)) {
      return bad(`${name} 只能是 ${def.enum.join(' / ')}`, { field: name, validIds: def.enum });
    }
    if (def.minimum !== undefined && v < def.minimum) {
      return bad(`${name} 不能小于 ${def.minimum}`, { field: name, minimum: def.minimum });
    }
    if (def.maximum !== undefined && v > def.maximum) {
      return bad(`${name} 不能大于 ${def.maximum}`, { field: name, maximum: def.maximum });
    }
    value[name] = v;
  }
  return { ok: true, value };
}

/* ------------------------------------------------- 需要「外部事实」的校验 */

/**
 * 某个 id 必须在能力清单里（`defId` / `generator` / `blend`）。
 *
 * **必须在网关拦一次**：agent 最容易犯的错就是凭印象写 `defId`，而着色器是
 * 惰性编译的，拼错的特效在作用到画面之前不会有任何提示。
 * 控制平面也会拦（那里有注册表），这里提前拦的好处是**连往返都省了**。
 */
export function checkIdInList(value, list, what) {
  if (list.includes(value)) return { ok: true };
  return {
    ok: false,
    error: {
      code: 'not-found',
      message: `${what} ${value} 不在能力清单里`,
      detail: { validIds: list },
    },
  };
}

/**
 * `frameRange` 越界检查。
 *
 * 越界本身不会崩（`runExport` 会再夹一次），但它会让「导了多少帧」与 agent 的
 * 预期不符 —— 而 agent 正是靠帧数算体积与时长预算的。所以宁可在这里报错，
 * 也不要把一个被悄悄改过的区间放过去。
 */
export function checkFrameRange(range, totalFrames) {
  if (!range) return { ok: true };
  if (range.from >= totalFrames) {
    return {
      ok: false,
      error: {
        code: 'invalid-argument',
        message: `frameRange.from ${range.from} 超出工程帧数（0..${totalFrames - 1}）`,
        detail: { totalFrames },
      },
    };
  }
  if (range.to > totalFrames) {
    return {
      ok: false,
      error: {
        code: 'invalid-argument',
        message: `frameRange.to ${range.to} 超出工程帧数（最多 ${totalFrames}）`,
        detail: { totalFrames },
      },
    };
  }
  return { ok: true };
}

/* --------------------------------------------------------------- 工具清单 */

const t = (v) => F.number({ description: '秒。会被吸附到帧栅格。', ...v });

/**
 * 工具表。`kind` 只用于文档与统计，网关不据此改行为。
 * `call` 字段没有 —— 映射写在 `index.mjs`（那里才有 bridge 与控制平面的接线）。
 */
const TYPO_PAINT_SCHEMA = {
  type: 'object',
  description: 'Paint：{kind:"none"} | {kind:"solid",color} | {kind:"linear",angle?,stops} | {kind:"radial",stops} | {kind:"texture",pattern,color,bg?}。',
  properties: {
    kind: { type: 'string', enum: ['none', 'solid', 'linear', 'radial', 'texture'] },
    color: { type: 'string' },
    bg: { type: 'string' },
    angle: { type: 'number' },
    opacity: { type: 'number' },
    pattern: { type: 'string' },
    scale: { type: 'number' },
    thickness: { type: 'number' },
    stops: {
      type: 'array',
      items: {
        type: 'object',
        properties: { offset: { type: 'number' }, color: { type: 'string' } },
        required: ['offset', 'color'],
      },
    },
  },
};

const TYPO_STROKE_SCHEMA = {
  type: 'object',
  description: 'Stroke：{color,width(px),style?,paint?}；null 去掉描边。',
  properties: {
    color: { type: 'string' },
    width: { type: 'number' },
    style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] },
    paint: TYPO_PAINT_SCHEMA,
  },
};

const TYPO_FRAME_SCHEMA = {
  type: 'object',
  description: '{x,y,w,h,rot}：文档 px，rot 为弧度。',
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    w: { type: 'number' },
    h: { type: 'number' },
    rot: { type: 'number' },
  },
};

const TYPO_ELEMENT_SCHEMA = {
  type: 'object',
  description:
    '排版元素：kind 选 text（runs/text + style + fill/boxFill/boxStroke/glyphStroke + autoHeight）|' +
    'shape（shape + fill/stroke + radius/sides/waist/inner/angle/corners + path/pathUnit）|' +
    'image（assetId + fit/crop/key/quad/adjust/recolor/border/filter）。agent 造图形缺省 fill:none、stroke:null；' +
    'style.shadow 的 dx/dy/blur 是字号倍数，元素 shadows 是文档 px。',
  properties: {
    id: { type: 'string' },
    kind: { type: 'string', enum: ['text', 'shape', 'image'] },
    name: { type: 'string' },
    frame: TYPO_FRAME_SCHEMA,
    opacity: { type: 'number' },
    visible: { type: 'boolean' },
    locked: { type: 'boolean' },
    depth: { type: 'number' },
    blend: { type: 'string' },
    shadows: { type: 'array', items: { type: 'object' } },
    blur: { type: 'number' },
    transform3d: { type: 'object' },
    animations: { type: 'array', items: { type: 'object' } },
    animation: { type: 'object' },
    text: { type: 'string' },
    runs: { type: 'array', items: { type: 'object' } },
    style: { type: 'object' },
    fill: TYPO_PAINT_SCHEMA,
    boxFill: TYPO_PAINT_SCHEMA,
    boxStroke: TYPO_STROKE_SCHEMA,
    glyphStroke: { type: 'object' },
    autoHeight: { type: 'boolean', description: 'text 缺省 true：宽固定、高随内容。' },
    shape: { type: 'string' },
    stroke: TYPO_STROKE_SCHEMA,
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
  },
  required: ['kind'],
};

const TYPO_PATCH_SCHEMA = {
  type: 'object',
  description: '白名单纯量补丁（与元素字段同名）；省略 = 不改。',
  properties: (() => {
    const p = { ...TYPO_ELEMENT_SCHEMA.properties };
    delete p.kind;
    delete p.id;
    return p;
  })(),
};

const TYPO_ANIMATION_SCHEMA = {
  type: 'object',
  description: '动画：{prop,keys:[{t,v,ease?,color?}],target?:box|content} | {css} | {preset,duration?,delay?,loop?}；null 清空。',
  properties: {
    prop: { type: 'string' },
    keys: { type: 'array', items: { type: 'object' } },
    target: { type: 'string', enum: ['box', 'content'] },
    css: { type: 'string' },
    preset: { type: 'string' },
    duration: { type: 'number' },
    delay: { type: 'number' },
    loop: { description: 'once | infinite | number' },
    easing: { type: 'string' },
    direction: { type: 'string' },
    fill: { type: 'string' },
  },
};

const TYPO_SCRIPTS_SCHEMA = {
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

const TYPO_CAMERA_SCHEMA = {
  type: 'object',
  description: '{x?, y?(文档 px), zoom?(0.05..40), rot?(度)}；null 复位。',
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    zoom: { type: 'number' },
    rot: { type: 'number' },
  },
};

const TYPO_CAMERA_KEYS_SCHEMA = {
  type: 'array',
  description: '[{t(片段内绝对秒), v, ease?, color?}]（至少 1 帧）；null / [] 删轨道。',
  items: {
    type: 'object',
    properties: {
      t: { type: 'number' },
      v: { type: 'number' },
      ease: { description: '关键字 | [x1,y1,x2,y2] | {steps,jump}' },
      color: { type: 'string' },
    },
    required: ['t', 'v'],
  },
};

const TYPO_GROUP_PATCH_SCHEMA = {
  type: 'object',
  description: '{name?, fill?(Paint), stroke?(Stroke|null), radius?(px), padding?(px)}。',
  properties: {
    name: { type: 'string' },
    fill: TYPO_PAINT_SCHEMA,
    stroke: TYPO_STROKE_SCHEMA,
    radius: { type: 'number' },
    padding: { type: 'number' },
  },
};

const TYPO_COLORS_SCHEMA = {
  type: 'object',
  description: '局部槽位 → hex 补丁。',
  additionalProperties: { type: 'string' },
};

const TYPO_DOC_SCHEMA = {
  type: 'object',
  description:
    '完整 TypographyDocument：size / background / elements（数组顺序 = z 序）/ groups / fonts / theme / camera /' +
    ' cameraTracks / scripts。',
  properties: {
    clipId: { type: 'string' },
    size: {
      type: 'object',
      properties: { w: { type: 'integer' }, h: { type: 'integer' } },
      required: ['w', 'h'],
    },
    background: TYPO_PAINT_SCHEMA,
    elements: { type: 'array', items: TYPO_ELEMENT_SCHEMA },
    groups: { type: 'array', items: { type: 'object' } },
    fonts: { type: 'array', items: { type: 'object' } },
    theme: { type: 'string' },
    camera: { type: 'object' },
    cameraTracks: { type: 'object' },
    scripts: TYPO_SCRIPTS_SCHEMA,
  },
};

export const TOOLS = [
  /* --------------------------------------------------------------- 读 */
  {
    name: 'artmatic_describe',
    kind: 'read',
    description: '握手 / 能力协商：API 版本、schema 版本、帧率、分辨率、时长。',
    args: {},
  },
  {
    name: 'artmatic_get_scene',
    kind: 'read',
    description:
      '工程在 t 时刻的紧凑快照：轨道（含 z 序）、片段（含 active）、曲线。' +
      "detail:'ids' 只给 id/start/end/label，用于长工程里先探路。" +
      '内联 three 代码只在 ≤16K 字符时原样返回；更大的给 codeChars / codeLines，' +
      '正文用 three_view / three_grep 读。',
    args: {
      t: t({ description: '查询时刻（秒）。省略 = 当前播放头。' }),
      detail: F.string({ enum: ['ids', 'full'], description: '默认 full。' }),
    },
  },
  {
    name: 'artmatic_get_capabilities',
    kind: 'read',
    description:
      '生成器 / 特效 / 转场 / 混合模式 / fit / 曲线模式清单。**选 id 只依据它**。' +
      "detail:'params' 额外给出参数表（键 / 类型 / 区间 / 选项 / 默认值 / 能否打关键帧），" +
      '配合 ids 过滤，避免一次吐几千 token。',
    args: {
      detail: F.string({ enum: ['ids', 'params'], description: '默认 ids。' }),
      ids: F.stringArray({ description: '只展开这几个 def id（省略 = 全部）。' }),
    },
  },
  {
    name: 'artmatic_get_clip',
    kind: 'read',
    description: '单个片段（含关键帧与特效链）。',
    args: { clipId: ID('片段') },
  },
  {
    name: 'artmatic_list_projects',
    kind: 'read',
    description: '已打开的工程列表（多工程是常态：顶栏选项卡每个是一份工程）。',
    args: {},
  },
  {
    name: 'artmatic_undo_state',
    kind: 'read',
    description: '撤销栈状态 { canUndo, canRedo }。agent 写完一步可以据此确认真的入栈了。',
    args: {},
  },
  {
    name: 'artmatic_project_stats',
    kind: 'read',
    description:
      '工程规模一次算全：轨道/片段数、时长、特效用量、生成器用量、转场数、素材数。' +
      '`duration` 是时间轴长度，`clipSeconds` 是片段 span 之和（跨轨重叠时更大）。',
    args: {},
  },
  {
    name: 'artmatic_compile_all',
    kind: 'read',
    description:
      '把上下文里所有着色器预编译一遍（特效 + realtime 算法 + 全部转场）。' +
      '着色器是惰性编译的，所以这是 agent 挂完一批特效后**唯一**能自查的手段。',
    args: {},
  },

  /* --------------------------------------------------------------- 写 */
  {
    name: 'artmatic_add_track',
    kind: 'write',
    description:
      '加一条轨道。视觉轨默认落在列表最前（tracks[0] = 最前景 = 合成顺序最靠后），' +
      '音频轨默认接在末尾；index 可指定插入位置（0 = 最前景）。',
    args: {
      kind: F.string({ required: true, enum: ['visual', 'audio'] }),
      name: F.string(),
      index: F.integer({ minimum: 0 }),
    },
  },
  {
    name: 'artmatic_remove_track',
    kind: 'write',
    description: '删一条轨道（连同它的片段，一笔撤销）。',
    args: { trackId: ID('轨道') },
  },
  {
    name: 'artmatic_move_track',
    kind: 'write',
    description:
      '把轨道从 from 挪到 to 位。**轨道顺序就是合成顺序**：tracks[0] 在最前景（NLE 惯例）。',
    args: {
      from: F.integer({ required: true, minimum: 0 }),
      to: F.integer({ required: true, minimum: 0 }),
    },
  },
  {
    name: 'artmatic_set_track',
    kind: 'write',
    description:
      '改轨道的开关或名字。**关掉一条轨 = 它的画面整条不进合成**，做 A/B 时很有用。' +
      'muted（仅视觉轨）= 只关这条轨上视频片段的内嵌音轨，画面照常，导出同样生效；' +
      '音频轨没有 muted（它的 enabled 就是喇叭），传了会报 invalid-argument。',
    args: {
      trackId: ID('轨道'),
      enabled: F.boolean(),
      name: F.string(),
      muted: F.boolean({ description: '仅视觉轨：只静音内嵌音轨，不影响画面。' }),
    },
  },
  {
    name: 'artmatic_add_clip',
    kind: 'write',
    description:
      '加一个片段（一笔撤销）。kind:source 时其余字段按源类型取用' +
      '（kind:subtitle 传 text + 可选 subtitleStyle，不传 doc）；' +
      "kind:effect 时用 chain 给特效链（可同时给 defId 简写为单条链）。" +
      'params / 特效参数都会用**出厂默认值**补齐，只给想改的那几个。',
    args: {
      trackId: ID('轨道'),
      kind: F.string({ required: true, enum: ['algo', 'solid', 'image', 'video', 'text', 'subtitle', 'three', 'effect', 'audio'] }),
      start: t({ required: true }),
      end: t({ required: true }),
      id: F.string({ description: '显式 id（重放脚本的前提）。省略则生成。' }),
      label: F.string(),
      generator: F.string({
        description: "kind:'algo' 的生成器 id，或 get_capabilities().defAliases.generators 里的别名（如「生命游戏」）。",
      }),
      params: F.scalars({ description: "kind:'algo' 的参数。" }),
      color: F.string({ description: "kind:'solid' 的颜色（#rrggbb）。" }),
      assetId: F.string({ description: "kind:'image' | 'video' 的素材 id。" }),
      srcIn: F.number({ description: "kind:'video' 的源内偏移（秒）。" }),
      speed: F.number({ description: "kind:'video' 的倍速。" }),
      doc: F.any({ description: "kind:'text' 的排版文档。" }),
      text: F.string({ description: "kind:'subtitle' 的字幕文本（可多行，必填）。" }),
      subtitleStyle: F.any({
        description:
          "kind:'subtitle' 的样式局部覆盖：fontFamily / size / weight / color / align / vertical / writingMode / " +
          'lineHeight / tracking / strokeWidth / strokeColor / shadow / shadowColor / shadowOffsetX / shadowOffsetY / ' +
          'shadowBlur / background / backgroundColor / backgroundRadius / backgroundPadding / backgroundOpacity。' +
          'writingMode: horizontal-tb | vertical-rl；background 为布尔；px 以 1080 高的参考画布计。',
      }),
      ref: F.any({
        description:
          "kind:'three' 的另一种来源：{ plugin, name } —— 用插件提供的 three 程序。" +
          '改插件即改所有引用它的片段；引用型片段没有自己的代码（set_three_code 会被拒）。',
      }),
      code: F.string({
        description:
          "kind:'three' 的 JS 函数体：定义 create(THREE, ctx) 并返回 { scene, camera, update }。" +
          '契约与例子见 get_capabilities().features.three。',
      }),
      blend: F.string({ description: '混合模式，取值见 get_capabilities。' }),
      opacity: F.number(),
      transform: F.any({ description: '{ x, y, sx, sy, rot }，缺项取默认。' }),
      fit: F.string({ enum: ['contain', 'cover', 'stretch'] }),
      fadeSec: F.number({ minimum: 0 }),
      chain: F.any({ description: "kind:'effect' 的特效链：[{ defId, values? }]" }),
    },
  },
  {
    name: 'artmatic_add_effect_clip',
    kind: 'write',
    description:
      '加一个特效片段。两种用法：① 调整层（默认）—— 只作用于它下方（z 更小）的轨道，' +
      'affectDepth 限定只作用下方最近 N 条启用轨；② **绑定片段** boundClipId —— 链只跑在' +
      '那个片段的层上（先 placement，再特效，最后按该片段自己的 blend/opacity 混入），' +
      '与 z 序无关，也不影响别的层。节拍级的短促特效用它，不必每次开一条轨道。' +
      'boundClipId 与 affectDepth 互斥；目标必须是 source 片段。',
    args: {
      trackId: ID('轨道'),
      start: t({ required: true }),
      end: F.number({ required: true, description: '秒。' }),
      chain: F.any({
        description: 'effects 链：[{ defId, values? }]（defId 也接受 get_capabilities().defAliases.effects 里的别名）',
      }),
      label: F.string(),
      fadeSec: F.number({ minimum: 0 }),
      affectDepth: F.integer({ minimum: 0 }),
      boundClipId: F.string({ description: '绑定到这个 source 片段（与 affectDepth 互斥）。' }),
    },
  },
  {
    name: 'artmatic_remove_clip',
    kind: 'write',
    description: '删一个片段（一笔撤销；用户在时间轴上按 Delete 是同一条路）。',
    args: { clipId: ID('片段') },
  },
  {
    name: 'artmatic_move_clip',
    kind: 'write',
    description: '移动片段到另一条轨道的 newStart。落点被重叠策略拒绝时整次不动（conflict）。',
    args: {
      clipId: ID('片段'),
      targetTrackId: ID('轨道'),
      newStart: t({ required: true }),
    },
  },
  {
    name: 'artmatic_resize_clip',
    kind: 'write',
    description:
      "拖一条边到 time。**start 边会推进 srcIn**（trim-in 语义：裁掉的就是素材头部）。",
    args: {
      clipId: ID('片段'),
      edge: F.string({ required: true, enum: ['start', 'end'] }),
      time: t({ required: true }),
    },
  },
  {
    name: 'artmatic_split_clip',
    kind: 'write',
    description: '在 at（秒）处切开。返回左右两段的 id（右半段是新的）。',
    args: { clipId: ID('片段'), at: t({ required: true }) },
  },
  {
    name: 'artmatic_sync_clip_keyframes',
    kind: 'write',
    description:
      '把这条片段里**锚定到拍**的关键帧按当前起点整体平移（复制粘贴出来的片段才有基准）。' +
      '只动 beatAnchor 的曲线 —— 相对片段起点的曲线本来就跟着走，再平移会拖歪。' +
      '平移量 = 当前起点 − keySyncAt，并更新基准（连按两次不会叠加）。返回平移的曲线条数。',
    args: { clipId: ID('片段') },
  },
  {
    name: 'artmatic_set_clip_props',
    kind: 'write',
    description:
      '改片段属性。可写：label / fadeSec / blend / opacity / transform / fit / affectDepth / boundClipId /' +
      ' hidden（true = 这一段不参与合成与混流：视觉片段不进画面、音频片段不出声；' +
      '**不删片段**，时间轴位置与参数全部保留；false 恢复。三种片段都认）/ ' +
      ' fadeIn + fadeOut（仅音频，秒，fadeIn+fadeOut ≤ 片段长度）/ srcIn（音频 / 视频的源内偏移）/' +
      ' crop（{left,top,right,bottom} 0..1，只收可见窗口不缩放）/ quad（四角 [x,y]，null 关）/' +
      ' key（{color,tolerance,softness,spill} 抠像，null 关）/' +
      ' speed（仅视频，正数倍速 0.05..100）/' +
      ' palette（视觉片段私有色板 id，null = 跟随工程；文本片段写 doc.theme，其它写 clip.palette）。' +
      'speed **保持片段长度**（同一段时间轴吃掉更多 / 更少素材），只有素材不够时才缩短' +
      '（回执的 applied.end 是缩短后的终点）。它会清掉 speed 关键帧曲线 ——' +
      '要变速动画或倒放（负值）请用 artmatic_set_curve 的 param:"speed"。' +
      'null = 关掉那个效果。',
    args: {
      clipId: ID('片段'),
      patch: F.any({ required: true, description: '见 description 的白名单字段。' }),
    },
  },
  {
    name: 'artmatic_set_palette',
    kind: 'write',
    description:
      '选工程色板或片段私有色板（一笔撤销）。scope:"project"（无 clipId 时默认）只写' +
      'Project.typographyTheme —— 没有私有色板的片段跟着变，已有私有色板不动；' +
      'scope:"clip"（给了 clipId 时默认）只改这一段：文本片段写 doc.theme，其它视觉片段写 ' +
      'clip.palette。paletteId 传空串 = 清除（片段跟随工程 / 工程回默认方案）。' +
      '可用 id 见 get_capabilities().palette.themes；颜色字段里存的 @bg/@ink/@text/@accent/@muted ' +
      '或 @slot 引用会随之重新解析。回执返回生效色板的 id / 名称 / 角色色值。',
    args: {
      paletteId: F.string({ required: true, description: '方案 id；空串 = 清除（跟随工程 / 默认）。' }),
      scope: F.string({ enum: ['project', 'clip'], description: 'project | clip。' }),
      clipId: F.string({ description: '片段 id（scope:clip 时给）。' }),
    },
  },
  {
    name: 'artmatic_save_palette',
    kind: 'write',
    description:
      '新建 / 更新一份自定义配色方案（工程内容；内置方案只读），可选立即应用。' +
      'base 指定复制基准（缺省取当前片段 / 工程色板）；colors 是局部补丁：键可以是槽位 ' +
      '(dk1 / lt2 / accent1..6) 也可以是语义角色 (bg / ink / text / accent / muted)，值是 hex；' +
      '省略的键保留基准值。apply：project（设为工程色板）| clip（设为 clipId 的私有色板）| none' +
      '（只保存；缺省有 clipId 时 clip，否则 project）。apply:clip 且别的片段也在用这份自定义方案时' +
      '会另存副本并返回副本 id。回执返回方案全文、appliedTo 与 forked。',
    args: {
      id: F.string({ description: '要更新的自定义方案 id（省略 = 新建）。' }),
      base: F.string({ description: '复制基准方案 id（内置或自定义）。' }),
      name: F.string({ description: '显示名。' }),
      description: F.string({ description: '给 Agent 读的说明（≤400 字符）。' }),
      colors: F.any({ description: '槽位 / 角色 → hex 的局部补丁。' }),
      apply: F.string({ enum: ['project', 'clip', 'none'] }),
      clipId: F.string({ description: 'apply:clip 的目标片段。' }),
    },
  },
  {
    name: 'artmatic_set_design_tokens',
    kind: 'write',
    description:
      '改工程级 Design Token（局部补丁合并到当前值，一笔撤销）。typeScale {display,title,body,' +
      'caption} 是 1080 高参考画布上的 px；spacing {margin,gap} px；motion {easing（CSS 关键字或 ' +
      'cubic-bezier(...)), accentDuration 秒 0.02..5}；density 取 compact | normal | airy。' +
      'Token 是创作规格资产（随 get_scene().designTokens / describe().designTokens 读回，并在轮首注入），' +
      '不会自动改写已有元素。回执返回完整的 designTokens。',
    args: {
      patch: F.any({ required: true, description: '{ typeScale?, spacing?, motion?, density? } 局部补丁。' }),
    },
  },
  {
    name: 'artmatic_randomize_params',
    kind: 'write',
    description:
      '一键随机：按参数表里声明的规则重抽一组值，一笔撤销。规则在参数表里而不在这个工具里 —— ' +
      'range 在自己区间内抽（按 step 吸附）、select 从选项里挑且排除 auto、checkbox 五成、' +
      'color 只有声明了色相窗口才参与（自由随机 RGB 必然出灾难配色，所以没声明的一律不动）、' +
      'rebuild:true 的参数永不参与（一次随机会把重几何重建好几遍）。' +
      'keys 可限定只随机某几个键（例如只换配色）。回执的 values 只含**真的被改到**的键。',
    args: {
      clipId: ID('片段'),
      keys: F.any({ required: false, description: '限定随机的参数键数组，缺省 = 全部可随机项。' }),
    },
  },
  {
    name: 'artmatic_set_params',
    kind: 'write',
    description:
      '改参数。target:source 走源的参数表（algo 的生成器参数 / solid 的颜色 / three 的 params() 声明 / ' +
      'subtitle 的 text 与字符样式）；' +
      "target:effect 改特效链第 chainIndex 条 —— params 与 enabled 至少给一个，" +
      'enabled 单独用就是「只关掉这一条做对比」。' +
      'asset 型参数（particles.spriteAsset / emitAsset、fluid.maskAsset、extrude-material.logoAsset，' +
      '以及插件生成器自己声明的那些）存 assetId 字符串，' +
      '空串解绑，只收工程里已有的图片素材；键就是 def 里 type 为 asset 的参数。' +
      '预设名与单位见 get_capabilities.features。' +
      'particles 与 fluid 的 rate 都是步/秒；fluid.force 的单位是「域高度/秒」，' +
      'simRes 是质量档而不是输出分辨率。',
    args: {
      clipId: ID('片段'),
      target: F.string({ required: true, enum: ['source', 'effect'] }),
      chainIndex: F.integer({ minimum: 0, description: "target:'effect' 时要给。" }),
      params: F.scalars({ description: '参数键值对（给了 enabled / mask 时可省略）。' }),
      enabled: F.boolean({ description: "target:'effect'：这条实例的开关。" }),
      mask: F.any({
        description:
          "target:'effect'：外部蒙版。{ kind:'clip', clipId, channel, invert? } 读另一个片段这一帧的整帧层" +
          '（含它的绑定特效链），{ kind:"asset", assetId, channel, invert? } 读图片素材，null 摘掉。' +
          'channel 取 luma / alpha / r / g / b（缺省 luma）；invert:true 使用 1 - channel（反色）。只有 get_capabilities 里 ' +
          'flags.mask=true 的特效接受这个字段；成环或超过 8 层会被拒（code: conflict）。',
      }),
    },
  },
  {
    name: 'artmatic_set_generator',
    kind: 'write',
    description:
      '换掉算法片段的生成器（起止 / 混合 / 非生成器曲线保留）。参数重置为新生成器的默认值再合并 params；' +
      '旧生成器的参数曲线会被删掉（新生成器上没有这些键）。',
    args: {
      clipId: ID('片段'),
      generator: F.string({
        required: true,
        description: '生成器 id，或 get_capabilities().defAliases.generators 里的别名。',
      }),
      params: F.scalars(),
    },
  },
  {
    name: 'artmatic_seed_pattern_from_asset',
    kind: 'write',
    description:
      '把媒体池里的一张图片（SVG / PNG）按**不透明度**采样成算法片段的 pattern 参数：' +
      'alpha ≥ 50% 的像素变活格，颜色 / 亮度不参与。采样分辨率 = 当前网格（width × height），' +
      '并把 seedMode 切到 pattern（同一笔撤销）。返回编码后的图案（WxH:base64）与采样尺寸。',
    args: {
      clipId: ID('片段'),
      param: F.string({ required: true, description: '图案参数的键（通常是 "pattern"）。' }),
      assetId: ID('素材'),
    },
  },
  {
    name: 'artmatic_set_three_code',
    kind: 'write',
    description:
      '改一个 three 片段的代码（**这是它唯一的内容**；可调参数由代码里的 params() 声明，' +
      '值用 set_params({ target: "source" }) 写）。' +
      '写入前编译（只编译不执行），写完立刻试跑一帧并把 ' +
      '{ ok, error, checked, drawCalls, filled } 一起回执。' +
      "checked:'render' 表示真出了一帧；checked:'syntax' 表示只验过编译（没接渲染侧，此时 " +
      'drawCalls / filled 恒为 0，没有意义）。' +
      'drawCalls=0 = 场景里没有可画的东西；drawCalls>0 但 filled=0 = 画了却全透明/全黑' +
      '（相机在近平面里、顶点着色器写错、alpha=0）。这两种**都不会抛异常**。' +
      'drawCalls 只统计**最后一次** renderer.render()，自带 render() 后处理链的片段报 1 是正常的 —— ' +
      '多趟渲染看 filled。' +
      '现有代码从 get_scene 原样读回（≤16K 字符；更大的用 three_view 分页读），' +
      '改一行再整份写回。',
    args: {
      clipId: ID('片段'),
      ref: F.any({
        description:
          "kind:'three' 的另一种来源：{ plugin, name } —— 用插件提供的 three 程序。" +
          '改插件即改所有引用它的片段；引用型片段没有自己的代码（set_three_code 会被拒）。',
      }),
      code: F.string({ required: true, description: '完整替换的源码。' }),
    },
  },
  {
    name: 'artmatic_three_status',
    kind: 'read',
    description:
      '重跑一次 three 片段的试跑（不改工程）。用来分辨「代码抛异常」与「场景本来就是空的」。',
    args: { clipId: ID('片段') },
  },
  {
    name: 'artmatic_three_view',
    kind: 'read',
    description:
      '带行号分页读**内联** three 片段的代码。每行形如 `  12 | code`；text 末尾是 ' +
      '`[N more lines; continue with offset=M]` 或 `[end of file (N lines)]`。' +
      'get_scene 只对 ≤16K 字符的内联代码原样返回，更大的给 codeChars / codeLines —— ' +
      '正文用这个读。引用型片段没有自己的代码，用 plugin_view。',
    args: {
      clipId: ID('片段'),
      offset: F.integer({ description: '1-based 起始行，默认 1。' }),
      limit: F.integer({ description: '每页行数，默认 200，上限 500。' }),
    },
  },
  {
    name: 'artmatic_three_grep',
    kind: 'read',
    description:
      '在内联 three 片段代码里按正则搜索。返回 1-based 行号与整行；total 是 max 截断前的命中数；' +
      'context 可带前后各至多 2 行。正则非法 → invalid-argument。引用型片段用 plugin_grep。',
    args: {
      clipId: ID('片段'),
      pattern: F.string({ required: true, description: 'JavaScript 正则源码（不带 flags，用 ignoreCase）。' }),
      ignoreCase: F.boolean(),
      context: F.integer({ description: '命中行前后各带几行（0–2）。' }),
      max: F.integer({ description: '最多返回多少条，默认 40，上限 200。' }),
    },
  },
  {
    name: 'artmatic_set_curve',
    kind: 'write',
    description:
      '设 / 删一条关键帧曲线。param 的合法取值与片段类型有关，' +
      '（源：opacity / transform.* / algo 的 range 参数；视频：speed（倍速，**负值 = 倒放**）；' +
      '特效：`<instanceId>.<参数>`；音频：gain）。curve 传 null 即删除。' +
      'speed 曲线下片段长度不变：负速区间把素材往回倒，内嵌音轨在速度 ≤ 0 时静音。',
    args: {
      clipId: ID('片段'),
      param: F.string({ required: true }),
      curve: F.curve({ required: false }),
    },
  },
  {
    name: 'artmatic_list_modulators',
    kind: 'read',
    description:
      '列出一个工程里的调制器（工程级表达式，可驱动任意 range 参数）以及它们的引用清单与函数词汇表。' +
      '形状：{ modulators: [{ id, name, expr, unit, refs: [{ clipId, clipLabel, param, slots }] }], ' +
      'functions: [{ name, arity }] }。unit 只影响界面显示范围，不参与求值。',
    args: {},
  },
  {
    name: 'artmatic_set_modulator',
    kind: 'write',
    description:
      '新建（省略 id）或修改一个调制器。表达式是**闭式**的：只依赖 t / beat / 种子，' +
      '没有跨帧状态（所以 seek 精确）。语法：数字、t（秒）、beat（拍）、pi/tau/e；' +
      '运算符 + - * / % ^ 与比较、`条件 ? a : b`；引用 modulator("id")（成环求值为 0）、param("键")；' +
      '函数 sin cos tan abs floor ceil round fract sign sqrt exp log smooth(x) mod(a,b) pow(a,b) ' +
      'min(a,b) max(a,b) step(edge,x) atan2(y,x) clamp(x,lo,hi) map(x,inMin,inMax,outMin,outMax) ' +
      'noise(x,freq,seed) fbm(x,octaves,seed) lfo(t,freq,shape) rand(seed)。' +
      'noise / fbm 返回 -1..1；lfo 的 shape：0 正弦 / 1 三角 / 2 锯齿 / 3 方波 / 4 随机保持。' +
      '表达式**先解析再落库**：语法错直接报错（带位置），不会静默变成 0。',
    args: {
      id: F.string({ description: '已有调制器 id（省略 = 新建）。' }),
      name: F.string({ description: '显示名（≤ 40 字符）。' }),
      expr: F.string({ description: '表达式源码，见工具说明里的语法。' }),
      min: F.number({ description: '显示范围下限（只影响界面，不钳制求值）。' }),
      max: F.number({ description: '显示范围上限（同上）。' }),
    },
  },
  {
    name: 'artmatic_remove_modulator',
    kind: 'write',
    description:
      '删除调制器，并在同一笔撤销里把它从所有引用它的参数上摘掉。返回 { removed, refs }，' +
      'refs 是被摘掉的槽数 —— 想知道是哪几处先调 list_modulators。',
    args: { id: F.string({ required: true, description: '调制器 id。' }) },
  },
  {
    name: 'artmatic_bind_modulator',
    kind: 'write',
    description:
      '把调制器绑到某个片段的某个 range 参数上，**叠加在关键帧曲线之上**（曲线先给值，再逐个槽作用）。' +
      'add：v += 增益 × 调制器；mul：v *= mix(1, 调制器, 增益)（增益 0 = 不生效，1 = 全乘）。' +
      'add 模式的增益是**参数自己的单位**（如 transform.x 的 40 = 40 个单位），mul 模式是 0..1。' +
      '默认增益 0.5、默认 add。同一个调制器同一种模式重复绑只更新增益。param 的寻址规则与 set_curve 相同。',
    args: {
      clipId: ID('片段'),
      param: F.string({ required: true, description: '参数键，寻址规则同 set_curve。' }),
      modulatorId: F.string({ required: true, description: '调制器 id。' }),
      gain: F.number({ description: '幅度 / 混合权重，默认 0.5。' }),
      mode: F.string({ description: 'add | mul，默认 add。', enum: ['add', 'mul'] }),
    },
  },
  {
    name: 'artmatic_unbind_modulator',
    kind: 'write',
    description:
      '解绑调制器。给了 modulatorId 只摘那一档，否则清空这个参数上的全部调制（关键帧曲线不动）。' +
      '返回 { param, slots }（剩余槽数）。',
    args: {
      clipId: ID('片段'),
      param: F.string({ required: true, description: '参数键，寻址规则同 set_curve。' }),
      modulatorId: F.string({ description: '只摘这一个；省略 = 全清。' }),
    },
  },
  {
    name: 'artmatic_add_effect',
    kind: 'write',
    description: '往特效片段的链里插一条特效（默认值自动补齐）。',
    args: {
      clipId: ID('特效片段'),
      defId: F.string({
        required: true,
        description: '特效 id，或 get_capabilities().defAliases.effects 里的别名（如「辉光」）。',
      }),
      values: F.scalars(),
      index: F.integer({ minimum: 0, description: '插入位置，省略 = 追加到末尾。' }),
      enabled: F.boolean({ description: '建成就停用（默认 true）。' }),
    },
  },
  {
    name: 'artmatic_remove_effect',
    kind: 'write',
    description: '从特效链里删掉一条（下标按 get_clip 给的 chain 顺序）。',
    args: { clipId: ID('特效片段'), chainIndex: F.integer({ required: true, minimum: 0 }) },
  },
  {
    name: 'artmatic_reorder_effect',
    kind: 'write',
    description: '重排特效链。**顺序有语义**：链后的特效吃到链前的结果。',
    args: {
      clipId: ID('特效片段'),
      from: F.integer({ required: true, minimum: 0 }),
      to: F.integer({ required: true, minimum: 0 }),
    },
  },
  {
    name: 'artmatic_set_transition',
    kind: 'write',
    description:
      '设片段一端的转场。side=out（默认）窗口以 clip.end 为中心、作用于同轨紧邻的下一个 source 片段；' +
      'side=in 窗口以 clip.start 为中心、作用于同轨紧邻的上一个片段。**没有邻片段时那一侧是全透明**，' +
      '所以首尾片段也能做入场 / 出场。时长会被两侧长度钳制。',
    args: {
      clipId: ID('片段'),
      defId: F.string({
        required: true,
        description: '转场 id，或 get_capabilities().defAliases.transitions 里的别名。',
      }),
      duration: F.number({ required: true, minimum: 0.01 }),
      values: F.scalars(),
      side: F.string({ enum: ['in', 'out'], description: 'in = 入场，out = 出场（默认）。' }),
    },
  },
  {
    name: 'artmatic_clear_transition',
    kind: 'write',
    description: '删掉片段一端的转场（side 缺省 out）。',
    args: {
      clipId: ID('片段'),
      side: F.string({ enum: ['in', 'out'], description: 'in = 入场，out = 出场（默认）。' }),
    },
  },
  {
    name: 'artmatic_get_asset_ranges',
    kind: 'read',
    description:
      '读视频素材保存的预剪辑 In/Out 范围与当前激活范围。时间单位是**源内秒**；' +
      'frames 是按工程 fps 换算的帧数（插入片段时落下的长度就是它）。',
    args: { assetId: F.string({ required: true, description: '素材 id（media_list 给）。' }) },
  },
  {
    name: 'artmatic_set_asset_range',
    kind: 'write',
    description:
      '在视频素材上新增或更新（给 rangeId）一条 In/Out 范围。值按帧取整、钳到素材时长、至少 1 帧；' +
      '第一条自动成为激活范围。',
    args: {
      assetId: F.string({ required: true }),
      inSec: F.number({ required: true, minimum: 0, description: '入点（源内秒）。' }),
      outSec: F.number({ required: true, minimum: 0, description: '出点（源内秒）。' }),
      name: F.string({ description: '范围名；省略则生成「范围 N」。' }),
      rangeId: F.string({ description: '给 id = 更新已有范围。' }),
    },
  },
  {
    name: 'artmatic_remove_asset_range',
    kind: 'write',
    description: '删掉视频素材上的一条预剪辑范围。',
    args: {
      assetId: F.string({ required: true }),
      rangeId: F.string({ required: true }),
    },
  },
  {
    name: 'artmatic_set_active_range',
    kind: 'write',
    description: '指定插入素材时使用哪条范围；rangeId=null 清除（插入整段）。',
    args: {
      assetId: F.string({ required: true }),
      rangeId: F.string({ description: '省略 / null = 清除。' }),
    },
  },
  {
    name: 'artmatic_detach_video_audio',
    kind: 'write',
    description:
      '把视频片段的内嵌音轨分离到**新建的音频轨**上，位置对齐并默认锁定到视频（移动 / 裁剪 / 分裂跟随），' +
      '视频内嵌音轨同时静音。返回 audioClipId 与 trackId。',
    args: { clipId: ID('视频片段') },
  },
  {
    name: 'artmatic_set_audio_lock',
    kind: 'write',
    description: '锁定 / 解锁分离出来的音频片段。解锁保留血缘但不跟随；重新锁定会立刻对齐几何。',
    args: {
      clipId: ID('音频片段'),
      locked: F.boolean({ required: true, description: 'true = 跟随视频。' }),
    },
  },
  {
    name: 'artmatic_set_clip_audio',
    kind: 'write',
    description:
      '调音频片段 / 视频片段内嵌音轨的响度：gainDb 为 -60..+12 dB（0 = 原音量，-60 = 静音），' +
      'fadeIn / fadeOut 单位秒；muted 只对视频片段有意义。预览与导出走同一份求值。',
    args: {
      clipId: ID('片段'),
      gainDb: F.number({ minimum: -60, maximum: 12 }),
      fadeIn: F.number({ minimum: 0 }),
      fadeOut: F.number({ minimum: 0 }),
      muted: F.boolean(),
    },
  },
  {
    name: 'artmatic_media_list',
    kind: 'read',
    description:
      '媒体池：每条素材的 id / kind / 名字、是否在工程里（新片段能引用）、是否已移除但字节还在、' +
      '是否引用式（linked / stale）、字节是否缺失、字节数、被片段引用次数（0 = 未使用）；' +
      '另给磁盘占用（回收站 / 孤儿）。没有工程目录时 usage 为 null。删之前先读它，别猜 id。',
    args: {},
  },
  {
    name: 'artmatic_media_op',
    kind: 'write',
    description:
      '操作媒体池。**会移动 / 删除用户磁盘上的文件**，所以默认返回 needs-approval 并让应用弹确认；' +
      '用户确认后同一次调用才真正执行（设置里可以关掉「操作媒体池需我确认」）。' +
      'op: collect（把 linked 复制进工程）/ relink（重选源文件，需文件对话框）/ restore（恢复已移除素材）/' +
      ' trash（移进 assets/.trash）/ delete（彻底删除，**不可恢复**）/ trash_all / delete_all /' +
      ' clear_trash（清空回收站）/ cleanup_orphans（删 assets/ 里没人引用的文件）。' +
      'collect / relink / restore / trash / delete 需要 assetId。返回「真的改了几条」与释放的字节 —— ' +
      '0 表示什么都没做（没有工程目录 / 素材不在回收站 / 源文件没了），不是成功。',
    args: {
      op: F.string({
        required: true,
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
      assetId: F.string({ description: '目标素材（collect / relink / restore / trash / delete）。' }),
    },
  },
  {
    name: 'artmatic_import_media',
    kind: 'write',
    description:
      '把一份文件带进工程（素材 + 默认一条片段）。**这是把音频带进来的唯一办法**：' +
      'analyze_music / estimate_beat_grid 要的是音频**片段**，没有它就永远只能报 no-audio。\n' +
      'path 是本机绝对路径（网关直接读盘、把字节转进页面，所以客户端在哪个机器上都成立）；' +
      'url 是 http/https 下载。文件类型由**名字的扩展名**决定，URL 没扩展名时请自己给 name。\n' +
      '同内容会复用已有素材（reused:true）。一次一份，上限 64 MiB。字幕文件不是素材，' +
      '只能由用户在时间轴上导入。',
    args: {
      path: F.string({ description: '本机绝对路径（MCP 网关读盘转发）。与 url 二选一。' }),
      url: F.string({ description: 'http/https 地址。与 path 二选一。' }),
      name: F.string({ description: '显示名；它的扩展名决定类型。省略 = 从 path / url 取。' }),
      trackId: F.string({ description: '片段落在哪条轨。省略 = 自动（需要时补一条音轨）。' }),
      start: F.number({ description: '片段起点（秒）。省略 = 0。' }),
    },
  },
  {
    name: 'artmatic_rename_asset',
    kind: 'write',
    description:
      '改素材的**显示名**（媒体池里看到的那个）。只改工程里的 name —— 磁盘文件名、扩展名、' +
      'linked 素材的原文件路径都不变；已有片段的 label 也不跟着改（那是另一份用户数据）。' +
      '空名字会被拒绝。',
    args: {
      assetId: F.string({ required: true, description: '素材 id（media_list 给）。' }),
      name: F.string({ required: true, description: '新的显示名（会 trim，不能为空）。' }),
    },
  },
  {
    name: 'artmatic_set_project',
    kind: 'write',
    description: '改工程级参数（name / fps / resolution / duration / beatGrid / overlapBehavior）。',
    args: {
      name: F.string({ description: '工程名（选项卡上显示的那个）。' }),
      fps: F.number(),
      resolution: F.size(),
      duration: F.number({ minimum: 0.1 }),
      beatGrid: F.any({ description: '{ bpm?, offset?, beatsPerBar? }' }),
      overlapBehavior: F.string({ enum: ['push', 'reject', 'trim'] }),
    },
  },
  {
    name: 'artmatic_analyze_music',
    kind: 'write',
    description:
      '把歌分析成**小节级音乐地图**：段落边界（对齐小节线）+ 字母（A/B/A = 同一段材料回来了）+ ' +
      '每段的客观量（energy 0-3 相对本曲、频段占比、onset 密度、亮度、噪度、边界新奇度）+ ' +
      '推断的 roleHint（intro / build / drop / breakdown / outro —— 由能量与边界强度猜的，' +
      '**不是事实**，别对用户说「这段是副歌」）+ drop 时刻表，可选逐小节表。' +
      '默认把边界写进 project.sections（source:"auto"）；重跑只替换上次自动写入的那些，' +
      '用户手标 / 改过的一条都不动。改过 beatGrid 之后必须重跑 —— 所有小节坐标都会移动。' +
      '估不出拍网格时 grid.source = "default"：结构仍可用，但别拿它做逐拍精确的剪辑。',
    args: {
      clipId: F.string({ description: '要分析的音频片段 id。省略 = 最长的已解码音频片段。' }),
      minSectionBars: F.integer({ description: '最短段落（小节，2..32，默认 4）。' }),
      markSections: F.boolean({ description: '把边界写进 project.sections（默认 true）。' }),
      includeBars: F.boolean({ description: '同时返回逐小节表（每小节约 6 个数，默认 false）。' }),
    },
  },
  {
    name: 'artmatic_render_music_map',
    kind: 'view',
    description:
      '把音乐地图画成**一张 PNG**：段落色带（字母 + 能量 + 角色）、RMS 包络、五段堆叠、' +
      '逐小节 onset 密度、新奇度曲线与判据线、小节号、时间标尺、播放头。' +
      'analyze_music 之后立刻看它，用来判断边界与 drop 与你打算剪的东西是否对得上；' +
      '大改结构之后再看一次。数字说「第 23 小节能量 2.7」，图说「这段 build 是平的」。',
    args: {
      clipId: F.string({ description: '音频片段 id（与 analyze_music 同一默认）。' }),
      width: F.integer({ description: 'PNG 宽度 640..2400（默认 1600）。' }),
      height: F.integer({ description: 'PNG 高度 360..1200（默认 520）。' }),
      t: t({ description: '播放头标记（秒）。省略 = 当前播放头。' }),
    },
  },
  {
    name: 'artmatic_estimate_beat_grid',
    kind: 'write',
    description:
      '从最早那条音频片段估 BPM / offset 并写进 beatGrid（与工具栏「一键估计」同一条实现）。' +
      '没有音频 / 静音 / 拍点不明显时直接失败（不写猜测值）。',
    args: {},
  },
  {
    name: 'artmatic_edit_sections',
    kind: 'write',
    description:
      '段落标记（sections）的增删改。段落**只存起点**：这一段的结尾是下一段的起点，最后一段到工程末尾。' +
      'op: add{start,name?} | split{sectionId,at} | rename{sectionId,name} | remove{sectionId} |' +
      ' move{sectionId,start}。start / at 是秒；add 会夹进 [0, duration]；split 在两半太窄时直接报错、' +
      '不改任何东西。返回改后的完整 sections（已按 start 排序）。',
    args: {
      op: F.string({ required: true, enum: ['add', 'split', 'rename', 'remove', 'move'] }),
      sectionId: F.string({ description: '目标段落（split / rename / remove / move）。' }),
      start: F.number({ description: '起点秒数（add / move）。' }),
      at: F.number({ description: '切点秒数（split）。' }),
      name: F.string({ description: '显示名（add / rename）。' }),
    },
  },
  {
    name: 'artmatic_edit_issues',
    kind: 'write',
    description:
      '画面批注标记（Issues）的增 / 改 / 删 / 清空：一条标记 = **一个时间段（start…end）上的一个彩色矩形 + 一句注释**，' +
      '用来标「这个位置渲染有问题」。用户在预览里右键添加；时间轴把时间段画成一条彩色线，Issues 面板汇总它们。' +
      '标记只在播放头落在 [start, end) 时显示在画面上，**不参与渲染**，改它不会改变任何一帧的像素。\n' +
      'op: add{x,y,start?,end?,w?,h?,color?,note} | update{issueId,x?,y?,start?,end?,w?,h?,color?,note?} |' +
      ' remove{issueId} | clear{}（清空全部，一笔撤销）。\n' +
      'x / y 是矩形的**中心**（0..1 画面，左上原点，越界会被夹取），w / h 是尺寸（分别按画面宽 / 高归一化；' +
      '视觉上正方形要求 h = w * 画面宽 / 画面高，缺省就是一个小的正方形）。start / end 是秒：start 省略 = 当前播放头，' +
      'end 省略 = 起点 + 一帧，时间段至少一帧。color 是 #rrggbb（省略 = 下一个调色板颜色）。' +
      'note 是注释（add / update 必填，最多 400 字）。' +
      '从 get_scene.issues 读回（同一份字段，另带 index / frame / frames / 像素 rect），返回按起点升序的完整列表。',
    args: {
      op: F.string({ required: true, enum: ['add', 'update', 'remove', 'clear'] }),
      issueId: F.string({ description: '目标标记 id（update / remove）。' }),
      x: F.number({ description: '矩形中心 X，0..1（占画面宽度；add / update）。' }),
      y: F.number({ description: '矩形中心 Y，0..1（占画面高度；add / update）。' }),
      start: F.number({ description: '时间段起点（秒；add / update）。省略 = 当前播放头。' }),
      end: F.number({ description: '时间段结尾（秒，开区间；add / update）。省略 = 起点 + 一帧。' }),
      w: F.number({ description: '宽度，0..1（占画面宽度；add / update）。省略 = 默认小方块。' }),
      h: F.number({ description: '高度，0..1（占画面高度；add / update）。正方形见描述。' }),
      color: F.string({ description: '颜色 #rrggbb（add / update）。省略 = 调色板下一个 / 保持原色。' }),
      note: F.string({ description: '注释文字，最多 400 字（add / update，不能为空）。' }),
    },
  },
  {
    name: 'artmatic_set_beat_marks',
    kind: 'write',
    description:
      '整表替换手动节奏点（打点计时）—— 秒数组、升序、可以不等距。它们是时间轴吸附的额外硬点，' +
      '并画成虚线；**不改 beatGrid**（BPM / offset / 拍号），也不影响任何音频特征或片段。' +
      '旋律 / 鼓点不在等距网格上时用它们。先从 get_scene 读回再改：必须传**完整列表**（[] = 清空）。' +
      '乱序会排好、相距 < 1 ms 的点合并；返回落库后的列表。',
    args: {
      marks: F.any({
        required: true,
        description: '秒数组（number[]）。[] = 清空；顺序无所谓，落库为升序。',
      }),
    },
  },
  {
    name: 'artmatic_load_scene',
    kind: 'write',
    description:
      '整体改写（路径 B）：传一份完整 Project（纯 JSON）。会先迁移 + 校验，' +
      '走 loadFrom ⇒ **整次只有一笔撤销**。生成式创作 / 批量重排用它。',
    args: { project: F.any({ required: true }) },
  },
  {
    name: 'artmatic_begin_transaction',
    kind: 'write',
    description: '开一段事务：后续所有写操作合成**一笔**撤销。写「一组改动」之前调它。',
    args: {},
  },
  {
    name: 'artmatic_commit_transaction',
    kind: 'write',
    description: '结束事务。label 会写进撤销记录。',
    args: { label: F.string() },
  },
  {
    name: 'artmatic_cancel_transaction',
    kind: 'write',
    description: '回滚整段事务（回到 begin 之前的状态）。',
    args: {},
  },
  {
    name: 'artmatic_undo',
    kind: 'write',
    description: '撤销一步（用户在界面上按 Ctrl+Z 是同一条路）。',
    args: {},
  },
  {
    name: 'artmatic_redo',
    kind: 'write',
    description: '重做一步（撤销之后想再试一次时用）。',
    args: {},
  },

  /* ---------------------------------------------------------- 看 / 导 */
  {
    name: 'artmatic_frame_signature',
    kind: 'view',
    description:
      '一帧的**数值指纹**（逐通道均值 + 分块均值 + 点采样 + 结构跨度）。' +
      '判断「改对没改对」默认用它 —— 一张 PNG 输入约合上千 token，指纹只有几十个数字。',
    args: {
      t: t(),
      size: F.size({ description: '默认 320×宽（小尺寸更快）。' }),
      grid: F.integer({ minimum: 1, maximum: 16, description: '分块数，默认 4。' }),
      only: F.any({
        description: '隔离渲染：{ trackId?, elementId? }。只让这一层可见（工程本身不改）。',
      }),
    },
  },
  {
    name: 'artmatic_render_frame',
    kind: 'view',
    description:
      '出图（PNG）。**只在需要「看」的时候用**：审美判断 / 最终验收 / 给人看。' +
      'only 可只渲染一条轨 / 一个排版元素（临时隐藏其它层，工程不改）。',
    args: {
      t: t(),
      size: F.size({ description: '默认工程分辨率。' }),
      only: F.any({ description: '隔离渲染：{ trackId?, elementId? }。' }),
      region: F.any({ description: '局部放大：{x,y,w,h}（0..1 的裁切框，裁完放大到 ≥480px 宽）。' }),
    },
  },
  {
    name: 'artmatic_render_sequence',
    kind: 'view',
    description:
      '一段时间的若干帧拼成**一张联系表**（行优先，每格左下角烧时间戳）。' +
      '判断节奏 / 卡点必须用它 —— 单帧看不出「这个重音落在拍上没」。' +
      'from / to / step 都是秒；默认 6 帧均分，最多 24 帧。',
    args: {
      from: F.number({ description: '起始秒，默认 0。' }),
      to: F.number({ description: '结束秒（不含），默认工程时长。' }),
      step: F.number({ description: '间隔秒；省略 = 6 帧均分。' }),
      size: F.size({ description: '单格尺寸，默认 320 宽。' }),
      cols: F.integer({ minimum: 1, maximum: 6, description: '列数，默认 3。' }),
      only: F.any({ description: '隔离渲染：{ trackId?, elementId? }。' }),
      region: F.any({ description: '局部放大：{x,y,w,h}。' }),
    },
  },
  {
    name: 'artmatic_variant_sheet',
    kind: 'view',
    description:
      '候选对比图：按画面意图分组（先看 get_capabilities().intents）把候选拼成一张联系表。' +
      '不传 target = 预渲染缩略图静态总览（零 GPU，生成器只走这一种）；传 target = 在工程浅拷贝上' +
      '逐个应用候选并渲染同一时刻，不落盘、不抬版本。target: { scope: frame|clip|track|cut, clipId?, ' +
      'trackId?, side?, t? }。effect 用目录默认参数；transition 的 cut 每候选给 25/50/75% 三格。' +
      'page 省略 = 第 1 页；结果带 page/pageCount 与按图序排列的 cells。' +
      '反馈/有状态特效用帧历史预热后再取目标帧，避免单帧拼图得到空态黑图。',
    args: {
      kind: F.string({ required: true, enum: ['effect', 'transition', 'generator'] }),
      group: F.string({ description: '意图 / 分组 id。' }),
      ids: F.stringArray({ description: '显式候选 id 列表（与 group 二选一）。' }),
      page: F.integer({ minimum: 1, description: '页码，默认 1。' }),
      target: F.any({ description: '省略 = 静态缩略图；现场模式对象见工具描述。' }),
      cols: F.integer({ minimum: 1, maximum: 6, description: '强制列数。' }),
      size: F.size({ description: '单格尺寸。' }),
    },
  },
  {
    name: 'artmatic_param_sweep',
    kind: 'view',
    description:
      '参数扫掠图：把一个数值参数依次取多个值，在当前画面拼成联系表，不写工程。' +
      '支持特效实例（链里有多个实例时给 instanceId 或 defId）或 algo 生成器源。' +
      '被曲线 / 关键帧驱动的参数会被拒绝（直接改字面值不会生效）。反馈/有状态特效每格先预热。',
    args: {
      clipId: F.string({ required: true, description: '片段 id。' }),
      instanceId: F.string({ description: '特效实例 id。' }),
      defId: F.string({ description: '按特效 defId 选实例。' }),
      param: F.string({ required: true, description: '数值参数键。' }),
      values: F.any({ description: '显式取值数组（2..12）。' }),
      from: F.number({ description: '区间起点（与 to 同给）。' }),
      to: F.number({ description: '区间终点。' }),
      steps: F.integer({ minimum: 2, maximum: 12, description: '区间采样数，默认 5。' }),
      t: t(),
      only: F.any({ description: '隔离渲染：{ trackId?, elementId?, clipId? }。' }),
      size: F.size({ description: '单格尺寸。' }),
    },
  },
  {
    name: 'artmatic_layer_sheet',
    kind: 'view',
    description:
      '分层对照图：把 t 时刻真正参与合成的每一层单独隔离成一格；带特效链的轨道再多给一格' +
      '关掉特效的对照。状态/反馈特效逐格预热。不写工程。effects:"only" 可跳过对照格。',
    args: {
      t: t(),
      trackIds: F.stringArray({ description: '只看这些视觉轨（默认全部参与合成的轨）。' }),
      clipIds: F.stringArray({ description: '只看这些源片段（替代整轨）。' }),
      effects: F.string({ enum: ['compare', 'only'], description: 'compare（默认）| only。' }),
      size: F.size({ description: '单格尺寸。' }),
    },
  },
  {
    name: 'artmatic_font_sheet',
    kind: 'view',
    description:
      '字体样张：scope 取 system（默认，当前系统预装目录，经真实渲染校验剔除缺的）、builtin（内置四族）、' +
      'all（两者合并）或 user（本机用户自装字体——需用户先在界面里读取本机字体）。每页 20 个族，标注' +
      '族名 / 角色 / 语言覆盖，按覆盖选拉丁或中文样张。传 families 时逐个做渲染校验，没装的进 missing，' +
      '对应格标 resolved:false 并显示 MISSING（不会静默画成回落字体）。不弹 Local Font Access 授权；' +
      '省略 page = 第 1 页；越界返回 pageCount。',
    args: {
      page: F.integer({ minimum: 1, description: '页码，默认 1。' }),
      scope: F.string({ enum: ['system', 'builtin', 'all', 'user'], description: '来源范围，默认 system。' }),
      sample: F.string({ description: '自定义样张文本。' }),
      families: F.stringArray({ description: '显式字体族名列表（替代系统目录）。' }),
    },
  },
  {
    name: 'artmatic_palette_sheet',
    kind: 'view',
    description:
      '配色方案拼图：语义角色色带（bg / ink / text / accent / muted）+ 明底 / 暗底两半样张 + ' +
      'WCAG 对比度读数。paletteIds 给方案 id（每页 6 套，省略 = 当前工程色板）；roles 给角色/槽位' +
      '局部覆盖（如 {bg:"#0b0b0f", accent:"#ff8a00"}），会以 base（缺省 = 当前色板）为底拼一份**不落库**' +
      '的预览格。返回 cells 与图同序（id / name / description / roles / 全槽位色值 / contrast）。纯读。',
    args: {
      paletteIds: F.stringArray({ description: '要预览的方案 id 列表；省略 = 当前工程色板。' }),
      roles: F.any({ description: '角色 / 槽位 → hex 的局部覆盖；仅预览，不保存。' }),
      base: F.string({ description: 'roles 预览的基准方案 id（省略 = 当前工程色板）。' }),
      page: F.integer({ minimum: 1, description: '页码，默认 1（每页 6 套）。' }),
    },
  },
  {
    name: 'artmatic_demo_search',
    kind: 'view',
    description:
      '搜索内置范例库（真实工程，不是截图）。纯读、无工程也可用、零 GPU。' +
      '先按情境与气质检索，不按特效名：when = 画面在片中的位置/任务，mood = 视觉气质，' +
      'palette = mono（黑白控制变量）/ color（彩色），tags = 可复用的具体技法，q = 中英文自由词。' +
      '所有筛选值都接受规范值或中英文别名（如 when:"标题卡" = "title-card"，palette:"黑白" = "mono"）。' +
      '返回 items（id / title / description / when / mood / tags / palette / coverT / kind）与 ' +
      'total / page / pageCount / pageSize / facets（全库可用筛选值）/ active。' +
      'description 写明内容说明 / 成立依据 / 可以参考什么 / 失效条件。用 id 调 artmatic_demo_open。',
    args: {
      q: F.string({ description: '自由词（标题 / id / 别名 / 描述；中英文均可）。' }),
      when: F.string({ description: '情境，如 type-only / title-card / footage-bg / lyrics-space / transition / color / rhythm（接受别名）。' }),
      mood: F.string({ description: '气质，如 minimal / bold / editorial / classical / cinematic / dark / retro（接受别名）。' }),
      palette: F.string({ description: '配色口径：mono（黑白控制变量）/ color（彩色）；接受 黑白 / 彩色。' }),
      tags: F.stringArray({ description: '技法标签（全部命中；接受别名）。' }),
      page: F.integer({ minimum: 1, description: '页码，默认 1。' }),
    },
  },
  {
    name: 'artmatic_demo_open',
    kind: 'view',
    description:
      '在私有离屏沙盒里打开一条范例并把后续全部工具的目标切到这份临时副本（用户工程 / 撤销栈 / ' +
      '播放头 / 界面均不受影响，不落盘）。同一时刻只允许一个沙盒（否则 conflict）。沙盒内 ' +
      'save/open/new 工程、import_media、media_op、export、插件安装/移除、写 memo/plan、' +
      'begin_tx / end_tx / cancel_tx / undo / redo 一律返回 unsupported。用完调 artmatic_demo_close。',
    args: {
      id: F.string({ required: true, description: '范例 id（来自 demo_search）。' }),
    },
  },
  {
    name: 'artmatic_demo_close',
    kind: 'view',
    description: '关闭当前范例沙盒并释放离屏渲染器，工具目标切回用户工程。返回 { closed, was }。',
    args: {},
  },
  {
    name: 'artmatic_export',
    kind: 'export',
    description:
      '导出到磁盘。**区间用帧号**（左闭右开）。' +
      '走的是与导出面板完全相同的驱动循环（硬约束 1.1：预览与导出同一条求值路径）。',
    args: {
      format: F.string({ required: true, enum: ['mp4', 'png', 'gif'] }),
      frameRange: F.frameRange({ description: '{ from, to } 帧号，左闭右开。' }),
      size: F.size({ description: '默认工程分辨率；GIF 默认 480 宽。' }),
      frameStep: F.integer({ minimum: 1, description: '抽帧步进，默认 1。' }),
      outPath: F.string({ description: '落盘路径。省略则写系统临时目录。' }),
    },
  },
  {
    name: 'artmatic_new_project',
    kind: 'project',
    description:
      '新建并激活一份工程。**冷启动时第一个该调的工具**：新起的实例里没有任何工程，' +
      '其余写工具（含 set_project / load_scene）一律返回 no-project。' +
      'demo=true 给开箱 demo（六条视觉轨 + 程序生成的音乐），否则一张空白时间轴（V1 + A1）。',
    args: {
      name: F.string({ description: '工程名，缺省「未命名工程」。' }),
      width: F.integer({ description: '画宽（px），缺省 1920；与 height 一起校验 >= 16。' }),
      height: F.integer({ description: '画高（px），缺省 1080。' }),
      fps: F.number({ description: '帧率，缺省 30，上限 240。' }),
      demo: F.boolean({ description: 'true = 开箱 demo 舞台。' }),
    },
  },
  {
    name: 'artmatic_open_project',
    kind: 'project',
    description:
      "打开一份工程。给 name 走 OPFS（headless 驱动用），不给则弹系统目录选择器（需要用户手势）。",
    args: { name: F.string() },
  },
  {
    name: 'artmatic_save_project',
    kind: 'project',
    description: '保存当前工程到它的目录句柄。未绑定目录时会失败（不是「另存为」）。',
    args: {},
  },

  /* ------------------------------------------------------- 说明（按需取） */
  {
    name: 'artmatic_help',
    kind: 'read',
    description:
      '取一份说明：plugin-api（插件怎么写：着色器头 / 参数类型 / 派发规则 / 例子）|' +
      'timeline | typography | workflow | images。写插件之前先取 plugin-api。',
    args: { topic: F.string({ description: '主题名。省略 = 可用清单。' }) },
  },
  {
    name: 'artmatic_read_skill',
    kind: 'read',
    description:
      '读一份技能（某类任务的打法：步骤顺序、确切的工具参数、会静默失败的坑）。' +
      '**省略 name 先取索引** —— 索引才是技能清单的唯一真源，这里不抄一份（抄了就会漂）。' +
      '系统提示里只有每个技能的一行描述；正文靠这个工具取，file 取该技能带的参考文件。',
    args: {
      name: F.string({ description: '技能名（kebab-case）。省略 = 列出全部。' }),
      file: F.string({ description: '该技能列出的文件名，如 beat-tables.md。' }),
    },
  },

  /* ------------------------------------------------------------ 排版 */
  {
    name: 'artmatic_get_typography_capabilities',
    kind: 'read',
    description:
      '排版能力清单（图形 / 22 个程序化生成器 / 配色方案 / fonts / images / icons / animations / ' +
      'scripts / units）。**不传 sections 时只返回分段索引**（各段键 + JSON 字数）—— 完整清单约 ' +
      '59k 字符，超过工具结果上限。用 sections 按需取 1-2 段（如 ["units"] / ["generators"] / ' +
      '["themes"] / ["fonts"] / ["animations"] / ["scripts"]）；generators 段最大（约 19k），可再用 ' +
      'generatorIds 过滤。units 给 px / 0..1 比例 / rot 弧度 / 生成器坐标系；fonts 给三档字体清单' +
      '（内置 / 本机可渲染的平台预装 / 本机用户自装）+ 角色、语言覆盖、性格与适用场景、字重与推荐。',
    args: {
      sections: F.stringArray({
        description: '要取的顶层段键数组（省略 = 返回分段索引）。一次只取 1-2 段，结果会被截断。',
      }),
      generatorIds: F.stringArray({
        description: '只保留这些 SVG 生成器 id（过滤 generators 段；不传 sections 时等价于只要 generators）。',
      }),
    },
  },
  {
    name: 'artmatic_get_typography_doc',
    kind: 'read',
    description:
      '读文本片段的排版文档。detail:\'ids\' 只给元素 id / 类型 / 框，full 还给样式、填充、文本、' +
      '3D、动画（预设 / keys / 自定义 css 原文，可直接写回）与生成器状态。' +
      '省略 clipId 时用排版编辑器当前打开的那份。',
    args: {
      clipId: F.string({ description: '文本片段 id；省略 = 当前打开的排版文档。' }),
      detail: F.string({ enum: ['ids', 'full'] }),
    },
  },
  {
    name: 'artmatic_layout3d_read',
    kind: 'read',
    description:
      '读 3D 草稿片段（source.type=layout）的元素树、相机与光照。detail: tree（默认，形状参数以' +
      '键值给出、挤出轮廓只给 pathChars）/ full（带轮廓正文）/ shapes（只给形状与生成器目录：可用类型与' +
      '参数键 / 取值域，不碰工程）。生成器以 kind:"gen" 子节点出现在形状下面，顺序即作用顺序；' +
      '可编辑网格是 kind:"mesh"，给顶点 / 面数（顶点坐标只在 detail=full 且 ≤512 顶点时给）。' +
      '这一组工具属于 layout3d 工具集，默认不公布。',
    args: {
      clipId: F.string({ description: '草稿片段 id（detail=shapes 时可省略）。' }),
      detail: F.string({ enum: ['tree', 'full', 'shapes'] }),
    },
  },
  {
    name: 'artmatic_layout3d_edit',
    kind: 'write',
    description:
      '改 3D 草稿，**一笔撤销**。必填 op：' +
      'add{type,params?,path?,name?,parentId?,position?,rotation?,scale?,material?} | ' +
      'addLight{lightType:point|directional|spot,name?,parentId?,position?,rotation?,light?}' +
      '（**元素光源**，与全局 scene.sun / scene.ambient 分工：点光按距离平方衰减、聚光成锥、平行光按元素朝向打；' +
      '字段区间与每种灯的默认值见 get_capabilities().layout3d.lights） | ' +
      'update{nodeId,name?|hidden?|transform?|material?|light?|params?|path?}' +
      '（light{type?,color?,intensity?,distance?,decay?,angle?,penumbra?}；平行 / 聚光沿元素本地 -Z 照射，用 transform.rot 转向） | ' +
      'generator{nodeId:形状id,genType:array|twist|bevel|wireframe,params?,name?}（挂在该形状下面的生成器，按树序作用） | ' +
      'bake{nodeId:形状/布尔}（转成可编辑网格：顶点 + 面） | ' +
      'meshMove{nodeId,indices,delta:[x,y,z]} | meshExtrude{nodeId,faces,distance} | meshDelete{nodeId,faces} | ' +
      'remove{nodeIds} | group{nodeIds,name?} | ungroup{nodeId} | ' +
      'boolean{nodeIds,boolOp:union|subtract|intersect|xor} | ' +
      'camera{patch:{pos,target,fov,roll,ortho,orthoHeight}} | scene{patch:{sky,ambient,ambientColor,sun}} | replace{doc}。' +
      '组合 / 布尔要求同一层级且不接受生成器；角度是度、长度是场景单位。网格的顶点 / 面数在 layout3d_read 里。' +
      '返回改动后的节点 / 网格 / 生成器数。',
    args: {
      clipId: F.string({ required: true, description: '草稿片段 id。' }),
      op: F.string({
        required: true,
        description:
          'add | addLight | update | generator | bake | meshMove | meshExtrude | meshDelete | remove | group | ' +
          'ungroup | boolean | camera | scene | replace。',
      }),
      type: F.string({ description: 'add：形状类型（见 layout3d_read detail=shapes）。' }),
      lightType: F.string({ enum: ['point', 'directional', 'spot'], description: 'addLight：灯光类型。' }),
      light: F.any({
        description:
          'addLight/update：{type?,color?(#rrggbb),intensity?,distance?,decay?,angle?(度),penumbra?}。' +
          '强度是绝对值不是百分比（点光按距离平方衰减）。',
      }),
      params: F.scalars({ description: 'add/update/generator：参数（在默认值之上合并并按区间夹紧）。' }),
      path: F.string({ description: 'add/update：extrude / text3d 的轮廓 SVG path（d）。' }),
      name: F.string({ description: 'add/group/generator：节点名。' }),
      parentId: F.string({ description: 'add：父容器 id（省略 = 场景根）。' }),
      nodeId: F.string({ description: 'update/ungroup：目标节点；generator：要挂到的形状。' }),
      genType: F.string({
        enum: ['array', 'twist', 'bevel', 'wireframe'],
        description: 'generator：生成器类型。',
      }),
      indices: F.any({ description: 'meshMove：要平移的顶点下标数组。' }),
      delta: F.any({ description: 'meshMove：[dx,dy,dz]（场景单位）。' }),
      faces: F.any({ description: 'meshExtrude/meshDelete：面下标数组。' }),
      distance: F.number({ description: 'meshExtrude：沿面法线的距离。' }),
      nodeIds: F.stringArray({ description: 'remove/group/boolean：节点 id 数组。' }),
      boolOp: F.string({ enum: ['union', 'subtract', 'intersect', 'xor'] }),
      position: F.any({ description: 'add：[x,y,z] 位置。' }),
      rotation: F.any({ description: 'add：[x,y,z] 欧拉角（度）。' }),
      scale: F.any({ description: 'add：[x,y,z] 缩放。' }),
      transform: F.any({ description: 'update：{pos?,rot?,scl?}。' }),
      material: F.any({ description: 'add/update：{color,emissive,emissiveIntensity,opacity,metalness,roughness}。' }),
      patch: F.any({ description: 'camera/scene：要合并的字段。' }),
      doc: F.any({ description: 'replace：整份草稿文档（坏节点逐条丢弃）。' }),
      hidden: F.boolean({ description: 'update：隐藏 / 显示（挂在生成器上 = 停用它）。' }),
    },
  },
  {
    name: 'artmatic_layout3d_convert',
    kind: 'write',
    description:
      '把 3D 草稿转成 three.js 片段（source.type=three），落在同轨紧随其后，草稿保留。' +
      '原生图元生成可读的 THREE.* 构造器，生成式几何与布尔烘焙成顶点数据；转换后用 three_* 工具改。',
    args: {
      clipId: F.string({ required: true, description: '草稿片段 id。' }),
      trackId: F.string({ description: '目标轨（省略 = 草稿所在轨）。' }),
    },
  },
  {
    name: 'artmatic_typo_add_element',
    kind: 'write',
    description:
      '加排版元素。element.kind 决定形态：text{text,frame?,style?,fill?,boxFill?,boxStroke?,autoHeight?} |' +
      'shape{shape,frame?,fill?,stroke?,radius?,sides?,waist?,inner?,angle?,path?,pathUnit?,clipFrame?,imageFill?} |' +
      'image{assetId,frame?,fit?,radius?,crop?,key?,quad?,adjust?,recolor?,border?,filter?}。frame = {x,y,w,h,rot}（文档 px，左上原点）。' +
      'agent 造图形缺省 fill:none、stroke:null；text 的 autoHeight 缺省 true（宽固定、高随内容）。' +
      '三者都接受 animation / animations（与 typo_set_animation 同 schema，含自定义 css）' +
      '与 transform3d（元素级 3D）。',
    args: {
      clipId: F.string(),
      element: F.any({ required: true, description: '元素对象（见 description）。', schema: TYPO_ELEMENT_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_add_elements',
    kind: 'write',
    description:
      '批量加排版元素：一次调用 = 一笔撤销。elements 的**数组顺序即 z 序**（后面的在前）。' +
      '返回 { elementIds, elements }（含落库后的值）。',
    args: {
      clipId: F.string(),
      elements: F.any({
        required: true,
        description: '元素对象数组（形状同 typo_add_element.element）。',
        schema: { type: 'array', items: TYPO_ELEMENT_SCHEMA },
      }),
    },
  },
  {
    name: 'artmatic_typo_add_generated_shape',
    kind: 'write',
    description: '插入一个程序化 SVG 生成器（环 / 条码 / 等高线…）。参数与种子决定图案，之后就是普通图形元素。',
    args: {
      clipId: F.string(),
      genId: F.string({ required: true }),
      params: F.scalars(),
      seed: F.integer({ description: '32 位无符号种子。' }),
      frame: F.any({ description: '{x,y,w,h,rot}。', schema: TYPO_FRAME_SCHEMA }),
      name: F.string(),
      fill: F.any({ schema: TYPO_PAINT_SCHEMA }),
      stroke: F.any({ schema: TYPO_STROKE_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_search_icons',
    kind: 'read',
    description:
      '按关键词搜内置 Lucide 图标名（kebab-case：arrow-up / search / circle-dot）。多词是 AND，前缀命中排前。' +
      '返回 { total, names }：total 是命中总数，names 受 limit 截断。空查询从字母序开头列。' +
      '中文查询返回空 —— 图标名是英文，先把概念翻成英文词（箭头 → arrow）。',
    args: {
      query: F.string({ required: true, description: '英文关键词（kebab-case 友好）。' }),
      limit: F.integer({ description: '最多返回几个（1..100，默认 40）。' }),
    },
  },
  {
    name: 'artmatic_typo_add_icons',
    kind: 'write',
    description:
      '插入 Lucide 图标（普通图形：无填充 + 圆头描边），一个名字一个元素，一次调用一笔撤销。' +
      'names 是 typo_search_icons 给出的精确名字；未知名字在改动之前报错并列出。元素名 = 图标名。' +
      '默认描边宽度 ICON_STROKE_WIDTH（100/12，视觉上与 Lucide 同粗细）、默认强调色，可用 stroke 覆盖。' +
      '多个名字排成近正方形网格；frame 只在只给一个名字时生效。返回 { elementIds, elements }。',
    args: {
      clipId: F.string(),
      names: F.stringArray({ required: true, description: '图标名数组（= 每个元素的 name）。' }),
      frame: F.any({ description: '{x,y,w,h,rot}（只对单个图标生效）。', schema: TYPO_FRAME_SCHEMA }),
      stroke: F.any({ description: 'Stroke 对象，覆盖默认描边。', schema: TYPO_STROKE_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_update_element',
    kind: 'write',
    description:
      '改一个元素：name / frame / blend / opacity / visible / locked / text / style / fill / boxFill /' +
      'boxStroke / glyphStroke / autoHeight（仅文本）/ stroke / radius / sides / waist / inner / angle / evenOdd /' +
      ' fit / crop（{x,y,w,h} 源图 0..1，null = 恢复整图）/ gen / transform3d（逐层合并，null 关闭）/' +
      ' path（仅 shape:"svg"，写入会烘焙掉生成器绑定）/ pathUnit / clipFrame / animations / animation / addAnimation / removeAnimations。' +
      '图片元素另有 key（原色抠像 {color #rrggbb, tolerance?, softness?, spill?}，逐层合并、null 关闭）/' +
      ' quad（四角 {tl,tr,br,bl}，每个 [x,y] 0..1，null 关闭）/' +
      ' adjust（{brightness,contrast,saturation,sharpen,soften,curves}，逐层合并、null 关闭）/' +
      ' recolor（{color,shadow,amount}，颜色 #rrggbb）/ border（{color,width}，颜色可 #rrggbb 或 @主题槽，画在图内）/' +
      ' filter（{id,amount, shadow?,highlight? 仅 duotone 的两色 hex}，id 见' +
      ' get_typography_capabilities({sections:["images"]}).images.filter.ids）；图形另有 imageFill（{assetId,fit}，用路径裁剪图片，' +
      '此时 fill 被忽略 —— 这就是「裁剪为形状」）。图片裁剪 / 对齐 / 裁剪为形状等组合动作走 typo_image_op。',
    args: {
      clipId: F.string(),
      elementId: F.string({ required: true }),
      patch: F.any({ required: true, schema: TYPO_PATCH_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_update_elements',
    kind: 'write',
    description:
      '批量改元素属性：一次调用 = 一笔撤销。updates = [{ elementId, patch }]；' +
      '所有 id 在改动之前校验。返回改后的 elements。',
    args: {
      clipId: F.string(),
      updates: F.any({
        required: true,
        description: '[{ elementId, patch }]',
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: { elementId: { type: 'string' }, patch: TYPO_PATCH_SCHEMA },
            required: ['elementId', 'patch'],
          },
        },
      }),
    },
  },
  {
    name: 'artmatic_typo_set_animation',
    kind: 'write',
    description:
      '设置 / 替换 / 清除元素动画（与编辑器同一套 CSS 动画，导出里同样生效）。' +
      '**首选**结构化轨道：{ prop, keys:[{ t, v, ease?, color? }], loop?, easing? } ——' +
      '一条动画只动一个属性。prop = x | y | sx | sy | rot | opacity | blur，或任意 CSS 属性名' +
      '（kebab-case：letter-spacing / clip-path / color / transform）。' +
      't 是**相对片段起点的绝对秒**（不是 0..1、不是帧号），也接受 { beat: n }；' +
      'v 是数字（x/y 为 px、sx/sy 为倍数、rot 为度、opacity 0..1、blur 为 px）或任意属性的原始字符串；' +
      'ease 是「从本帧到下一帧」那一段的缓动（关键字或 [x1,y1,x2,y2]），不填则继承条目 easing；' +
      'color 是可选的 #rrggbb **标记色**（只给编辑器做记号，不进样式表，读回时原样带回）。' +
      'delay / duration 由第一帧与最后一帧派生（传了也不改变时序）。' +
      '要让几个属性错开起落，就发多条动画（mode:"add"）—— 每条各自是一条 CSS 动画、各有各的 delay；' +
      '同一作用层（target）里不要对同一属性发两条。' +
      'target（可选）："box"（缺省）动**整个元素框**，文本框底板与边框跟着一起走' +
      '（clip-path 裁到框、rot 转整块）；"content" 只动文字 / 图形 / 图片本身、文本框底色' +
      '不动（只在明确要「只转字」时才用）。两层可以各自动同一属性。' +
      '其余形态照旧：{ css } / { preset, duration?, delay?, loop?, easing? } / ' +
      '{ keys:[{ at, opacity?, x?, y?, sx?, sy?, rot?, blur? }], duration?, delay?, easing? }' +
      '（旧式：at 为 0..1 或 { beat:n }，会按属性拆成多条轨道，t = delay + at × duration）。' +
      'css 是编辑器「自定义动画」的语法：一个或多个 @keyframes 块 + 一条顶层 ' +
      'animation: 名字 时长 …;（多条用逗号分隔）；只填 keyframes 体（from{…}to{…}）也可，' +
      '时序取 duration / delay / loop / easing。任何可动的 CSS 属性都能写（3D 旋转 / clip-path /' +
      ' 颜色 / 背景位移…），名字按元素命名空间化。顶层选择器 / @import / @charset / @namespace ' +
      '会被拒绝并给出具体原因。' +
      'duration / delay 单位秒；loop: "once" | "infinite" | 数字。' +
      '预设名见 get_typography_capabilities({sections:["animations"]}).animations.presets。animation:null 清空，' +
      'mode:"add" 叠加一条。',
    args: {
      clipId: F.string(),
      elementId: F.string({ required: true }),
      animation: F.any({ description: '动画对象，或 null 清空。', schema: TYPO_ANIMATION_SCHEMA }),
      mode: F.string({ enum: ['replace', 'add'] }),
    },
  },
  {
    name: 'artmatic_typo_copy_style',
    kind: 'write',
    description:
      '把**一个元素**的样子刷到其它元素上（编辑器的「格式刷 / 动画刷」同一条路径）：一次调用 = 一笔撤销。' +
      "what:'format'（缺省）只复制**外观**：填充（图形的 fill 落到文本框的 boxFill，反之亦然）、" +
      '描边（同样的对角映射）、圆角、文本样式（字体 / 字号 / 字重 / 行高 / 对齐 / 字色 / 装饰 / 高亮）、' +
      '图片处理（fit / crop / key / quad / adjust / recolor / border / filter）、阴影与虚化；' +
      '**不**复制内容（runs / assetId）、几何（frame / transform3d）与 opacity / blend。' +
      "what:'animation' 用源的动画**整份替换**目标的动画（重新发 id；源没有动画 = 清空目标）。" +
      '目标种类没有的字段静默跳过（图形没有 fit / crop）。返回 { changed, elements }；changed = 0 表示本来就一样。',
    args: {
      clipId: F.string(),
      sourceId: F.string({ required: true, description: '从哪个元素复制。' }),
      targetIds: F.stringArray({ required: true, description: '要刷到的元素 id（源自己会被忽略）。' }),
      what: F.string({ enum: ['format', 'animation'] }),
    },
  },
  {
    name: 'artmatic_typo_set_scripts',
    kind: 'write',
    description:
      '整表替换排版文档的**逐帧脚本**（一笔撤销；数组顺序即执行顺序；[] 清空，省略字段则保留）。' +
      '每条 = { id?, name?, code, enabled?, targets?, needs? }。code 是**同步函数体**，ctx 在作用域内：' +
      'ctx.t / frame / fps / duration / w / h / seed；ctx.el(id) / els(kind?) → style(decls) /' +
      ' transform({x,y,rotate,scale,skew})（x/y 文档 px，rotate 角度）/ opacity / visible / attr /' +
      ' path(d)（shape:"svg"，坐标系看该元素 pathUnit）/ var(name,value) / canvas()（2D，需 needs:["canvas"]）' +
      ' / box() / d；ctx.chars(elId) → 逐字句柄（需 needs:["chars"]）；纯函数 rand(i) / ease /' +
      ' clamp / lerp / smoothstep / morph(a,b,k) / hsl / log。' +
      '禁止：跨帧状态、Math.random / Date.now / 定时器 / 网络 / await。' +
      '结构需求：needs:["chars"] 生成逐字 span（编辑该文本时暂停），"canvas" 在元素内插 2D 画布。' +
      '限制：8 条 / 单条 2 万字符 / 总计 6.4 万 / 每帧 5 千次写 / 单脚本 12ms。' +
      '完整 API 见 get_typography_capabilities({sections:["scripts"]}).scripts。' +
      '⚠️ 脚本默认不运行（全局偏好），关闭时画面与没有脚本完全一致 —— 必须提示用户去开启，' +
      '不要假定效果已经可见。',
    args: {
      clipId: F.string(),
      scripts: F.any({ required: true, description: '脚本对象数组；[] 清空。', schema: TYPO_SCRIPTS_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_measure',
    kind: 'read',
    description:
      '排版几何体检（不渲染）：每个元素的框、文字实际内容高度 / 行数 / 被裁掉多少、' +
      '出画距离、元素两两相交（文本压字单独标出）。文本元素的 fontResolved=false 表示声明的' +
      '字体族（含行内覆盖）在本机渲染不出来、读数来自回落字体，summary.unresolvedFonts 列这些族。',
    args: {
      clipId: F.string(),
      elementIds: F.stringArray({ description: '只看这些元素（省略 = 全部）。' }),
    },
  },
  {
    name: 'artmatic_typo_set_text',
    kind: 'write',
    description: '替换元素的文本（丢弃旧的逐段格式）。',
    args: { clipId: F.string(), elementId: F.string({ required: true }), text: F.string({ required: true }) },
  },
  {
    name: 'artmatic_typo_remove_element',
    kind: 'write',
    description: '从排版文档里删掉一个元素（一笔撤销；组合会在写库后自动收口）。',
    args: { clipId: F.string(), elementId: F.string({ required: true }) },
  },
  {
    name: 'artmatic_typo_reorder_element',
    kind: 'write',
    description:
      '调层级（数组下标即 z 序，越靠后越前）：front | back | forward | backward，' +
      '或 op:"index" + index 移到绝对位置（0 = 最后面）。',
    args: {
      clipId: F.string(),
      elementId: F.string({ required: true }),
      op: F.string({ required: true, enum: ['front', 'back', 'forward', 'backward', 'index'] }),
      index: F.integer({ minimum: 0, description: 'op:"index" 时的目标下标。' }),
    },
  },
  {
    name: 'artmatic_typo_group',
    kind: 'write',
    description: '成组（成员共享背景 / 边框外壳；在数组里变成连续一段）。',
    args: {
      clipId: F.string(),
      elementIds: F.stringArray({ required: true }),
      name: F.string(),
    },
  },
  {
    name: 'artmatic_typo_ungroup',
    kind: 'write',
    description: '解组（只影响这些元素所在的组）。',
    args: { clipId: F.string(), elementIds: F.stringArray({ required: true }) },
  },
  {
    name: 'artmatic_typo_update_group',
    kind: 'write',
    description:
      '改分组底板（成组只建壳，不给样式的话壳是不可见的）。' +
      'patch: { name?, fill?（Paint）, stroke?（Stroke 或 null）, radius?（px）, padding?（px，外壳比成员大出多少）}。',
    args: {
      clipId: F.string(),
      groupId: F.string({ required: true }),
      patch: F.any({ required: true, description: '{ name?, fill?, stroke?, radius?, padding? }', schema: TYPO_GROUP_PATCH_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_boolean',
    kind: 'write',
    description:
      '图形布尔运算（z 序 = 文档顺序，不是 elementIds 顺序）。op: union | difference | intersection | xor。' +
      '差集以**最底下**的那个为被减数（后画的挖掉先画的）。结果是**一个新** shape:"svg" 元素，' +
      '放在最上面那个操作数的位置；操作数被移除、结果不带动画。结果为空时报错且不改文档。',
    args: {
      clipId: F.string(),
      elementIds: F.stringArray({ required: true }),
      op: F.string({ required: true, enum: ['union', 'difference', 'intersection', 'xor'] }),
    },
  },
  {
    name: 'artmatic_typo_divide',
    kind: 'write',
    description:
      '拆分：把重叠图形切成互不重叠的若干片，每片沿用「盖在它最上面的那个操作数」的外观。' +
      '操作数被移除，结果片保留原组。返回新元素 id。',
    args: { clipId: F.string(), elementIds: F.stringArray({ required: true }) },
  },
  {
    name: 'artmatic_typo_convert_to_path',
    kind: 'write',
    description:
      '转路径：参数化图形就地转（同 id，0..100 authored）；生成器图形只摘掉 gen 绑定；' +
      '文本走真实字形轮廓（DOM 排版 + HarfBuzz），产出一个或多个 pathUnit:"px" 的 svg 图形，' +
      '第一个沿用原 id，多个时包进新组合。**整批原子**：字体缺失 / 竖排 / 合成粗体等任何一条失败都不改文档。' +
      '文本转换较慢。',
    args: { clipId: F.string(), elementIds: F.stringArray({ required: true }) },
  },
  {
    name: 'artmatic_typo_hand_drawn',
    kind: 'write',
    description:
      '手绘风格：把图形轮廓改成平滑的随机崎岖（手绘 / 抖动线效果）。结果是**烘焙后的路径**' +
      '（shape 变成 "svg"，pathUnit "px"）：id / 填充 / 描边 / 动画 / 组都保留，' +
      '形状参数与生成器绑定被清掉。洞（圆环 / 方框 / 字形轮廓）仍然是洞 —— 每个点的位移' +
      '都按「到最近非相邻边的距离」夹过，轮廓不会自交。对同一批元素再调一次会继续加噪。' +
      'amplitude = 最大位移（文档 px，缺省 ≈ 短边×0.022，1.2..7）；wavelength = 噪声波长' +
      '（px，缺省 ≈ 短边×0.55，28..140）；seed 让结果可复现（省略 = 每个元素各抖各的）。' +
      '文本 / 图片元素跳过。返回被改动的元素 id。',
    args: {
      clipId: F.string(),
      elementIds: F.stringArray({ required: true }),
      amplitude: F.number({ description: '最大位移（文档 px，0.2..48）。' }),
      wavelength: F.number({ description: '噪声波长（文档 px，8..400）。' }),
      seed: F.integer({ description: '随机种子（同种子 + 同几何 = 同一结果）。' }),
    },
  },
  {
    name: 'artmatic_typo_image_op',
    kind: 'write',
    description:
      '图片几何工具（编辑器「图片格式」的同名动作），一次一个 op、一笔撤销；elementIds 必须是未锁定的图片元素。' +
      '返回 { elementIds, changed }（实际被改动的元素）。op：' +
      'crop-aspect { ratio } = 按源图宽高比居中裁剪（ratio = 宽/高，正数；须有素材原始像素尺寸），' +
      'contain/none 会提成 cover；' +
      'crop-reset = 恢复整图（删 crop）；' +
      'crop-box { elementIds: [一个 id], box: { x0,y0,x1,y1 } } = 与画布上拖裁剪框相同（元素局部 px，' +
      '未旋转框左上为原点；框缩到裁剪区域并写入 crop）；' +
      'clip-shape { shape } = 裁剪为形状（就地变成 shape + imageFill {fit:"cover"}，保留 id / 动画 / 组；' +
      'shape 为预设键：rect / round-rect / corner-rect / notched-rect / ellipse / triangle / pentagon / ' +
      'hexagon / octagon / star5 / star6 / trapezoid / parallelogram / diamond / pie / arc / chord / ' +
      'crescent / ring / frame / arrow，line 不可用）；' +
      'align-canvas { mode } = 对齐画布（center / center-h / center-v / fit / fill / stretch）。',
    args: {
      clipId: F.string(),
      op: F.string({
        required: true,
        enum: ['crop-aspect', 'crop-reset', 'crop-box', 'clip-shape', 'align-canvas'],
      }),
      elementIds: F.stringArray({ required: true, description: '未锁定的图片元素 id（crop-box 恰好一个）。' }),
      ratio: F.number({ description: 'crop-aspect：源图宽高比 width / height（>0）。' }),
      box: F.any({
        description: 'crop-box：{ x0, y0, x1, y1 }，元素局部 px。',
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
      shape: F.string({ description: 'clip-shape：形状预设键（rect / ellipse / round-rect / star5 …）。' }),
      mode: F.string({
        enum: ['center', 'center-h', 'center-v', 'fit', 'fill', 'stretch'],
        description: 'align-canvas：对齐方式。',
      }),
    },
  },
  {
    name: 'artmatic_typo_set_canvas_size',
    kind: 'write',
    description:
      '改画幅（文档设计分辨率）。scaleContent:true = 元素 / 字号 / 描边 / 阴影 / 3D 的 px 一起按比例重排' +
      '（真正的「换画幅」）；false = 只改画布，元素留在原像素位置（构图会挪、超出被裁）。',
    args: {
      clipId: F.string(),
      size: F.size({ required: true }),
      scaleContent: F.boolean({ description: '默认 false。' }),
    },
  },
  {
    name: 'artmatic_typo_set_camera',
    kind: 'write',
    description:
      '设排版 2.5D 镜头（视差）的**基准**位姿。字段**合并**到当前镜头上；null = 复位。' +
      'x / y 是文档 px 的平移（+x = 镜头向右看，元素向左滑）；zoom 0.05..40（1 = 不缩放）；' +
      'rot 是度数。只有带 depth 的元素会动（typo_update_element.depth）：0（缺省）= 无穷远不动，' +
      '1 = 完全跟随镜头，中间线性过渡 —— 差别就是视差。' +
      '**有关键帧的通道忽略基准值**，那几条走 artmatic_typo_set_camera_animation。' +
      '且不改变图层矩形：被推出画布的内容由画布边缘裁掉。',
    args: {
      clipId: F.string(),
      camera: F.camera({ required: true, description: '{ x?, y?, zoom?, rot? }（可以只给一部分）或 null。', schema: TYPO_CAMERA_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_set_camera_animation',
    kind: 'write',
    description:
      '给**一条**镜头通道打关键帧（文档级动画，与元素自己的动画无关）。' +
      '整条通道**覆盖写**；keys 传 null 或 [] = 删掉这条通道（回到 typo_set_camera 的基准值）。' +
      'keys = [{ t, v, ease? }]：t 是**片段内绝对秒**（0 = 片段起点），v 的量纲由通道决定' +
      '（x / y 为 px，zoom 为倍数，rot 为度数）；ease 作用于「本帧 → 下一帧」，可选 ' +
      '"linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out" | [x1,y1,x2,y2] | { steps, jump }。' +
      '四条通道互相独立；首帧之前 / 末帧之后保持。当前关键帧从 get_typography_doc 的 cameraTracks 读回。',
    args: {
      clipId: F.string(),
      channel: F.string({ required: true, description: '"x" | "y" | "zoom" | "rot"。' }),
      // 结构由控制平面校验（ease 有四种写法，JSON Schema 表达不了）。
      keys: F.any({ required: true, description: '[{ t, v, ease? }]（至少 1 帧），或 null / [] 删除。', schema: TYPO_CAMERA_KEYS_SCHEMA }),
    },
  },
  {
    name: 'artmatic_typo_layout',
    kind: 'write',
    description:
      '排版布局：align（axis + target canvas|selection）| distribute（axis h|v，至少 3 个）|' +
      'grid（cols, rows?, gap?, margin?）| row | column。省略 elementIds = 所有未锁定元素。' +
      'margin 单位文档 px，对 align（target:"canvas"）、grid、row、column 生效：align 省略时贴画布边，' +
      'grid/row/column 省略时默认 round(min(w,h)*0.06)（1920×1080 为 65）。',
    args: {
      clipId: F.string(),
      op: F.string({ required: true, enum: ['align', 'distribute', 'grid', 'row', 'column'] }),
      axis: F.string(),
      target: F.string({ enum: ['canvas', 'selection'] }),
      elementIds: F.stringArray(),
      cols: F.integer({ minimum: 1 }),
      rows: F.integer({ minimum: 1 }),
      gap: F.number({ minimum: 0 }),
      margin: F.number({ minimum: 0 }),
    },
  },
  {
    name: 'artmatic_typo_set_background',
    kind: 'write',
    description: '文档背景（Paint：none | solid | linear | radial | texture）。',
    args: { clipId: F.string(), paint: F.any({ required: true, schema: TYPO_PAINT_SCHEMA }) },
  },
  {
    name: 'artmatic_typo_set_theme',
    kind: 'write',
    description:
      '切配色方案；只有用 @slot 引用的元素会换色（裸 hex 不跟）。theme 传 null = 默认方案。' +
      '三档 scope（都是一笔撤销）：clip（缺省，只改这一份）/' +
      'default（只改工程默认方案：非排版取色卡按它解析、新片段继承它，已有文本文档不动）/' +
      'project（默认 + 所有文本文档）。除非用户要全工程换色，别用 project。' +
      '未知 id 会被拒绝，不静默回落。',
    args: {
      clipId: F.string(),
      theme: F.string(),
      scope: F.string({ enum: ['clip', 'default', 'project'] }),
    },
  },
  {
    name: 'artmatic_typo_save_theme',
    kind: 'write',
    description:
      '新建 / 更新一份自定义配色方案，并立即设为当前方案。colors 是**局部补丁**' +
      '（键见 get_typography_capabilities({sections:["themeSlots"]}).themeSlots），省略的槽沿用 base 的值。' +
      'base = 复制基准（内置或自定义 id）；id = 更新已有的自定义方案' +
      '（scope:"clip" 且还有别的文本片段在用它时会**另存副本**，只改当前片段；' +
      '要改整个工程用 scope:"project"）。',
    args: {
      clipId: F.string(),
      id: F.string(),
      base: F.string(),
      name: F.string(),
      colors: F.any({ description: '局部色槽 → hex。', schema: TYPO_COLORS_SCHEMA }),
      scope: F.string({ enum: ['clip', 'project'] }),
    },
  },
  {
    name: 'artmatic_typo_remove_theme',
    kind: 'write',
    description: '删除一份自定义配色方案，并抹掉工程里对它的引用（typographyTheme + 各文档）。内置方案删不掉。',
    args: { themeId: F.string({ required: true }) },
  },
  {
    name: 'artmatic_typo_replace_doc',
    kind: 'write',
    description:
      '整体替换文档（一笔撤销）。坏元素整条丢弃而不是整次失败 —— 看返回的 dropped；' +
      '不认识的键逐条列在 droppedKeys，非法动画条目列在 droppedAnimations' +
      '（如 elements[2].animations[0]），都不是静默归一化。动画（预设 / keys / 自定义 css）' +
      '会被保留，所以 detail:full 读出来的文档改完可以直接写回。图形沿用 typo_add_element 的默认值' +
      '（省略 fill = none、省略 stroke = null）。text 是纯文本，逐段行内格式不在这条路上。',
    args: { clipId: F.string(), doc: F.any({ required: true, schema: TYPO_DOC_SCHEMA }) },
  },

  /* ------------------------------------------------------------ 插件 */
  {
    name: 'artmatic_plugin_try',
    kind: 'write',
    description:
      '校验 + 载入内存 + 真 GL 编译一个单文件插件（**不写盘**）。返回限定 id（effects / generators / ' +
      'hooks / three）与结构化 issue，' +
      '模型据此自修复后再次调用（同一个 id 会热替换草稿）。' +
      '**省略 source** = 用当前草稿（plugin_edit 之后）或磁盘上的已安装文件 —— 小改动不必重发全文。' +
      '**需要用户确认**：试挂会在页面主世界立刻执行源码；不传 confirm 时返回 code=needs-approval。',
    args: {
      id: F.string({ required: true, description: '[a-z0-9][a-z0-9._-]*' }),
      name: F.string({ description: '展示名。省略时沿用草稿 / 已安装记录里的名字。' }),
      source: F.string({ description: '完整 ESM 源码（export const plugin = …）。省略 = 用草稿。' }),
      confirm: F.boolean({
        description: '由客户端用户明确同意后传 true；MCP 客户端不要替用户做这个决定。',
      }),
    },
  },
  {
    name: 'artmatic_plugin_view',
    kind: 'read',
    description:
      '带行号分页读插件源码。每行形如 `  12 | code`；text 末尾是 ' +
      '`[N more lines; continue with offset=M]` 或 `[end of file (N lines)]`。' +
      'origin=draft 表示读到的是这次会话的草稿，file 表示磁盘上的已安装文件。',
    args: {
      pluginId: F.string({ required: true }),
      offset: F.integer({ description: '1-based 起始行，默认 1。' }),
      limit: F.integer({ description: '每页行数，默认 200，上限 500。' }),
    },
  },
  {
    name: 'artmatic_plugin_edit',
    kind: 'write',
    description:
      '按唯一字面量替换插件源码。oldString 必须在文件里**恰好出现一次**：' +
      '0 次返回 not-found，2 次以上返回 invalid-argument 并在 detail.lines 给出全部行号。' +
      '只改内存草稿（不执行、不写盘）：用 plugin_try（省略 source）生效，plugin_install 落盘。',
    args: {
      pluginId: F.string({ required: true }),
      oldString: F.string({ required: true, description: '要替换的精确字面量，必须唯一。' }),
      newString: F.string({ required: true, description: '替换后的文本；空字符串 = 删除该处。' }),
    },
  },
  {
    name: 'artmatic_plugin_grep',
    kind: 'read',
    description:
      '在插件源码里按正则搜索。返回 1-based 行号与整行；total 是 max 截断前的命中数；' +
      'context 可带前后各至多 2 行。正则非法 → invalid-argument。',
    args: {
      pluginId: F.string({ required: true }),
      pattern: F.string({ required: true, description: 'JavaScript 正则源码（不带 flags，用 ignoreCase）。' }),
      ignoreCase: F.boolean(),
      context: F.integer({ description: '命中行前后各带几行（0–2）。' }),
      max: F.integer({ description: '最多返回多少条，默认 40，上限 200。' }),
    },
  },
  {
    name: 'artmatic_plugin_check',
    kind: 'read',
    description:
      '静态语法检查（acorn 真解析，**不执行**）。issue 带 1-based 行列与稳定 code：' +
      'syntax | import | dynamic-import | no-export | bad-format。插件是单文件，任何 import 都会在加载时失败。',
    args: { pluginId: F.string({ required: true }) },
  },
  {
    name: 'artmatic_plugin_install',
    kind: 'write',
    description:
      '把试挂中的插件写进工程 plugins/ 或全局插件目录（scope:"global"）。**需要用户确认**：' +
      '不传 confirm 时返回 code=needs-approval，面板上点「安装」之后页面内会带 confirm=true 再调一次。',
    args: {
      pluginId: F.string({ required: true }),
      scope: F.string({ description: 'project（默认） | global' }),
      confirm: F.boolean({ description: '页面内审批后由界面传 true；MCP 客户端不要自己传。' }),
    },
  },
  {
    name: 'artmatic_plugin_list',
    kind: 'read',
    description: '已安装插件（状态 / 作用域 / 权限 / 条目数 / issue / 是否有草稿）。',
    args: { scope: F.string({ description: 'project（默认） | global' }) },
  },
  {
    name: 'artmatic_plugin_discard',
    kind: 'write',
    description: '丢弃内存里的草稿（不删已安装的文件）。',
    args: { pluginId: F.string({ required: true }) },
  },
  {
    name: 'artmatic_plugin_remove',
    kind: 'write',
    description: '摘注册表 + 删工程目录或全局目录里的插件文件。',
    args: {
      pluginId: F.string({ required: true }),
      scope: F.string({ description: 'project（默认） | global' }),
    },
  },
  {
    name: 'artmatic_plugin_source',
    kind: 'read',
    description: '取当前草稿源码（给审批 / 对比用）。',
    args: { pluginId: F.string({ required: true }) },
  },
  {
    name: 'artmatic_ui_screenshot',
    kind: 'read',
    description:
      '截取整个 Artmatic 界面（Agent 抽屉 / 时间轴 / 检查器 / 插件面板）。' +
      '只截应用窗口内的内容，portal 到 body 的对话框（设置 / 插件管理器）不在图里。' +
      '长边上限 1600 px；scale 只能在这个上限内继续下调。',
    args: { scale: F.number() },
  },
  {
    name: 'artmatic_plugin_ui',
    kind: 'read',
    description:
      '已装插件的面板与动作（manifest v3）。action:list 返回每个插件的 panels 与 actions；' +
      '每个面板带 kind（float|modal|dock）与 side（left|right，停靠面板进哪一列 —— ' +
      '右列与检查器共用容器、每个面板一节，由清单决定、不是界面状态）。' +
      'open / close 开关一个面板（只改界面状态，不动工程内容）。',
    args: {
      action: F.string({ required: true }),
      pluginId: F.string(),
      panelId: F.string(),
    },
  },
  {
    name: 'artmatic_plugin_invoke',
    kind: 'write',
    description:
      '执行插件动作（与插件面板里的按钮同一条代码路径）。args 按动作参数名给；' +
      '省略的用默认值，未知键会被拒绝。返回值超过 16KB 会截断。',
    args: {
      pluginId: F.string({ required: true }),
      actionId: F.string({ required: true }),
      args: F.actionArgs(),
    },
  },
  {
    name: 'artmatic_plugin_export_preflight',
    kind: 'read',
    description: '执行插件导出器预检（只读兼容性警告与文件数/体积估算）。',
    args: {
      pluginId: F.string({ required: true }),
      exporterId: F.string({ required: true }),
      args: F.actionArgs(),
    },
  },
  {
    name: 'artmatic_plugin_import',
    kind: 'write',
    description: '执行插件导入器（manifest v5，自动包事务）。支持 content/encoding 或本机 path。',
    args: {
      pluginId: F.string({ required: true }),
      importerId: F.string({ required: true }),
      filename: F.string({ required: true }),
      content: F.string(),
      encoding: F.string(),
      path: F.string(),
      args: F.actionArgs(),
    },
  },

  /* -------------------------------------------------------- 工具集（永远公布） */
  {
    name: 'artmatic_toolsets',
    kind: 'meta',
    description:
      '工具集索引：每组有哪些工具名、现在公布了哪几组、公布 / 总数。' +
      '默认只公布 core（剪辑 / 渲染 / 导出 / 工程）；排版 29 个与插件 12 个要先挂上。' +
      '**这里列出的工具都能直接调** —— 公布与否只管它出现在 tools/list 里，不管能不能执行。',
    args: {},
  },
  {
    name: 'artmatic_use_toolset',
    kind: 'meta',
    description:
      '挂上 / 摘掉一组工具（MCP `notifications/tools/list_changed`）。' +
      '做排版之前 name:"typography"，调插件之前 name:"plugin"，name:"all" 恢复全集。' +
      '客户端不刷新工具表时重开一次会话；那之前照样能按名字调用（工具没有被禁用）。',
    args: {
      name: F.string({ required: true }),
      on: F.boolean(),
    },
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** `tools/list` 的返回体。 */
export function listToolDescriptors() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: buildSchema(tool.args),
  }));
}
