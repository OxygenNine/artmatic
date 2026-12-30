/**
 * executor.ts — 把模型的**工具调用**翻译成控制平面调用。
 *
 * 这里是「工具名 ↔ 方法」的**唯一映射**（应用内侧）。MCP 网关有它自己的一份
 * dispatch（那边还要过 CDP），但两边的工具名集合由 parity 单测钉住。
 *
 * 三条纪律：
 *  1. **不抛异常**：任何失败都变成 `{ ok:false, text, code }` 回给模型 ——
 *     它需要读 `code` 才能自我修复（与控制平面「不抛」同一条理由）。
 *  2. **截图走 `snapshotPng`**：与预览/导出一模一样的求值路径（含 onSeek 与
 *     排版异步光栅就绪）。控制平面内部已经把尺寸钉好又还原。
 *  3. **导出不回 base64**：一段 3 秒的 mp4 有几百 KB，塞进对话就是几万 token。
 *     应用内直接触发浏览器下载，只把体积/路径告诉模型。
 */

import type { AgentControlPlane } from '../control-plane';
import { ControlFailure } from '../types';
import { AGENT_TOOLS } from '../tools';
import { themeScopeOf } from '../typography';
import { shotSize } from '../shot-size';
import { LlmError, type LlmConfig, type ToolOutcome } from './types';
import type { ToolSource } from '../types';
import { supportsImages } from './providers/registry';
import {
  PARENT_OWNER,
  writeTargetsOf,
  type SubagentHost,
  type WriteFence,
  type WriteVerdict,
} from './subagents';
import { fetchPage, searchWeb, FETCH_TEXT_LIMIT, type SearchHit } from './web-tools';
import { toolAllowedInProfile, type AgentProfileId } from '../profile';

/** 工具结果回给模型时的文本上限（字符）。超出截断并注明。 */
export const TOOL_TEXT_LIMIT = 20_000;

/** 搜索 / 抓取的失败形状：`code` 要能让模型区分「换个词再搜」与「别搜了」。 */
function webError(e: unknown): ToolOutcome {
  if (e instanceof LlmError) return errText(e.detail ?? e.message, e.code, e.status ? { status: e.status } : undefined);
  return errText(e instanceof Error ? e.message : String(e), 'internal');
}

/** 搜索结果给模型看的形状：去掉 `rerank` 这类只有排序用的字段。 */
function compactHit(hit: SearchHit): Record<string, unknown> {
  return {
    title: hit.title,
    url: hit.url,
    ...(hit.summary ? { summary: hit.summary } : { summary: hit.snippet }),
    ...(hit.site ? { site: hit.site } : {}),
    ...(hit.date ? { date: hit.date } : {}),
    ...(hit.authority !== null && hit.authority >= 0 ? { authority: hit.authority } : {}),
  };
}

function clip(text: string): string {
  if (text.length <= TOOL_TEXT_LIMIT) return text;
  return `${text.slice(0, TOOL_TEXT_LIMIT)}\n…[truncated ${text.length - TOOL_TEXT_LIMIT} chars]`;
}

function okText(data: unknown): ToolOutcome {
  return { ok: true, text: clip(JSON.stringify(data)) };
}

/** 带出处的成功结果：出处只给面板 / 历史，模型看 `text` 里的 JSON。 */
function okTextWithSources(
  data: unknown,
  sources: ToolSource[],
  charge?: 'search' | 'fetch',
): ToolOutcome {
  const out = okText(data);
  return { ...out, ...(sources.length ? { sources } : {}), ...(charge ? { charge } : {}) };
}

function errText(message: string, code = 'internal', detail?: unknown): ToolOutcome {
  return {
    ok: false,
    code,
    ...(detail === undefined ? {} : { detail }),
    text: clip(JSON.stringify({ ok: false, error: { code, message, ...(detail === undefined ? {} : { detail }) } })),
  };
}

function unwrap(r: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; detail?: unknown } }): ToolOutcome {
  return r.ok ? okText(r.data) : errText(r.error.message, r.error.code, r.error.detail);
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function bytesToBase64(buf: Uint8Array): string {
  let latin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    latin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(latin);
}

/** PNG 的 IHDR 里读宽高（大端 32 位，偏移 16 / 20）。读不出就返回 0。 */
function pngSize(bytes: Uint8Array): { w: number; h: number } {
  if (bytes.length < 24) return { w: 0, h: 0 };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { w: view.getUint32(16), h: view.getUint32(20) };
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立刻 revoke 会让部分浏览器的下载悬空；下一个任务再释放。
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const EXT: Record<string, string> = { mp4: 'mp4', png: 'zip', gif: 'gif' };

/**
 * 需要过写栅栏的工具 = `writes: true` 的全部 + 一批「`writes` 是 false 但确实
 * 有副作用」的例外（试挂会执行源码、安装写盘、导出落盘、开事务改全局状态）。
 *
 * 漏一个的代价是「两个代理同时改同一个东西，而且没有任何报错」。
 */
const FENCED_TOOLS: ReadonlySet<string> = new Set<string>([
  ...AGENT_TOOLS.filter((t) => t.writes).map((t) => t.name),
  'plugin_edit',
  'plugin_try',
  'plugin_install',
  'plugin_discard',
  'plugin_remove',
  'export',
  'begin_transaction',
]);

function fenceMessage(v: WriteVerdict & { ok: false }): { text: string; code: string } {
  if (v.reason === 'unresolved') {
    return {
      code: 'invalid-argument',
      text:
        'This call touches the document that is currently open instead of an id you named, so it cannot be ' +
        'scoped while subagents are running. Pass an explicit clipId.',
    };
  }
  if (v.reason === 'tx-closed') {
    return {
      code: 'conflict',
      text:
        'The parent turn has finished, so this subagent can no longer modify the project ' +
        '(its writes would land outside the turn\'s undo entry). Read-only tools still work.',
    };
  }
  if (v.reason === 'scope') {
    return {
      code: 'conflict',
      text: `Target "${v.target}" is outside the scope declared when you were spawned. You cannot write there.`,
    };
  }
  return {
    code: 'conflict',
    text:
      `Target "${v.target}" is reserved by ${v.owner === PARENT_OWNER ? 'the parent agent' : `subagent ${v.owner}`}. ` +
      'Do not retry — report the conflict instead.',
  };
}

export interface ToolContext {
  /** 谁在调：`parent` 或子代理 id。写栅栏按它判冲突。 */
  ownerId?: string;
  /** 当轮的中止信号。`wait_for_agent` 靠它响应父代理的「停止」。 */
  signal?: AbortSignal;
  /** 当轮的 Agent Profile；缺省 `full`。执行入口按它再拒一次被禁的工具。 */
  profile?: AgentProfileId;
}

export type ToolExecutor = (
  name: string,
  args: Record<string, unknown>,
  ctx?: ToolContext,
) => Promise<ToolOutcome>;

export interface ExecutorDeps {
  /**
   * 取当前 `LlmConfig`（key / baseUrl / 模型）。**函数**而不是值：会话持有一个
   * 原地更新的 config 对象，传值会让「先发一句、再填 key」永远用旧 key。
   * 只有联网检索这类「对话之外的厂商 API」用到它。
   */
  llm?: () => LlmConfig;
  /**
   * 设置里的「截图回传」。**只用于回执**：出图工具在文本里写一句
   * `image: attached | withheld`。
   *
   * 不加这句时，关掉回传的子代理会收到 `{w, h, bytes}` 而**完全不知道**刚渲了
   * 一张它看不见的图 —— 表现是它反复采样数值、永远说不出画面哪里不对，而面板上
   * 那张缩略图又让父代理以为它看过。
   */
  screenshots?: () => boolean;
  /**
   * 写栅栏。**父与子共用同一个实例** —— 这是「两个代理不会同时改同一个片段」
   * 唯一成立的前提。省略 = 不隔离（MCP 网关那条路没有父子概念）。
   */
  fence?: WriteFence;
  /** 子代理宿主。**子代理自己的执行器不传**，于是 spawn 永远拿不到。 */
  subagents?: SubagentHost;
}

export function createToolExecutor(control: AgentControlPlane, deps: ExecutorDeps = {}): ToolExecutor {
  /** 截图尺寸要跟着工程宽高比走；describe 在一次会话里基本不变，缓存它。 */
  let stepSize: { w: number; h: number } | null = null;
  /**
   * 这张图会不会真的进模型上下文。三个条件缺一不可，任何一个不满足，模型只能拿到
   * 元数据 —— 所以必须**说出来**，而不是让它自己猜。
   */
  function imageField(): { image: 'attached' | 'withheld' } {
    if (deps.screenshots && !deps.screenshots()) return { image: 'withheld' };
    const cfg = deps.llm?.();
    // 没有会话（MCP 网关）时不判模型：那边图直接进工具结果。
    if (cfg && !supportsImages(cfg)) return { image: 'withheld' };
    return { image: 'attached' };
  }
  async function snapshotSize(size: unknown): Promise<{ w: number; h: number } | undefined> {
    if (size && typeof size === 'object') {
      const r = asRecord(size);
      const w = Number(r.w);
      const h = Number(r.h);
      if (Number.isFinite(w) && Number.isFinite(h) && w >= 2 && h >= 2) return { w: Math.round(w), h: Math.round(h) };
    }
    if (!stepSize) {
      const d = await control.describe();
      const res = d.ok ? d.data.resolution : { w: 16, h: 9 };
      stepSize = shotSize(res);
    }
    return stepSize;
  }

  return async (name, args, ctx) => {
    const owner = ctx?.ownerId ?? PARENT_OWNER;
    const profile: AgentProfileId = ctx?.profile ?? 'full';
    try {
      /*
       * Profile 闸门：即使会话层漏了拒绝，执行入口也不把被禁工具转给控制平面。
       * 子代理 / 测试直接调 executor 时同一份规则同样生效。
       */
      if (!toolAllowedInProfile(name, profile)) {
        return errText(
          `Tool \`${name}\` is not available in the current session profile (${profile}).`,
          'not-available',
          { profile },
        );
      }
      /*
       * 写栅栏：父与子共用同一个 fence 实例，所以**父也会被挡住** —— 一个子代理
       * 声明了某条片段的写权，父在它跑完之前改那条片段就是 conflict。这才是
       * 「工作区域明确分开」，不是单向保护。
       */
      if (deps.fence && FENCED_TOOLS.has(name)) {
        const verdict = deps.fence.check(owner, writeTargetsOf(name, args));
        if (!verdict.ok) {
          const m = fenceMessage(verdict);
          return errText(m.text, m.code);
        }
      }

      switch (name) {
        /* -------------------------------------------------------- 子代理 */
        case 'spawn_agent': {
          const host = deps.subagents;
          if (!host || !host.available() || owner !== PARENT_OWNER) {
            return errText('Subagents are not available here.', 'unsupported');
          }
          const preset = args.preset;
          const task = typeof args.task === 'string' ? args.task.trim() : '';
          const scope = args.scope === undefined || args.scope === null ? null : asRecord(args.scope);
          return await host.spawn({
            preset: preset as never,
            task,
            scope: scope as never,
            mode: args.mode === 'wait' ? 'wait' : 'async',
          });
        }

        case 'wait_for_agent': {
          const host = deps.subagents;
          if (!host || owner !== PARENT_OWNER) return errText('Subagents are not available here.', 'unsupported');
          const id = typeof args.agentId === 'string' ? args.agentId.trim() : '';
          return await host.wait(id || undefined, ctx?.signal);
        }

        case 'cancel_agent': {
          const host = deps.subagents;
          if (!host || owner !== PARENT_OWNER) return errText('Subagents are not available here.', 'unsupported');
          const id = typeof args.agentId === 'string' ? args.agentId.trim() : '';
          if (!id) return errText('agentId is required.', 'invalid-argument');
          return await host.cancel(id);
        }

        /* ------------------------------------------------------------ 读 */
        case 'describe':
          return unwrap(await control.describe());

        case 'help': {
          const topic = typeof args.topic === 'string' ? args.topic : undefined;
          const r = await control.help(topic);
          // help 的正文是纯文本，不要再套一层 JSON 转义。
          return r.ok ? { ok: true, text: clip(r.data.text) } : errText(r.error.message, r.error.code);
        }

        case 'read_skill': {
          const name = typeof args.name === 'string' ? args.name.trim() : '';
          const file = typeof args.file === 'string' ? args.file.trim() : '';
          const r = await control.readSkill(name, file || undefined);
          // 与 help 同一条理由：正文是 markdown，套 JSON 会把换行变成 \n。
          return r.ok
            ? { ok: true, text: clip(r.data.text) }
            : errText(r.error.message, r.error.code, r.error.detail);
        }

        case 'get_scene':
          return unwrap(
            await control.getScene({
              ...(typeof args.t === 'number' ? { t: args.t } : {}),
              ...(args.detail === 'ids' || args.detail === 'full' ? { detail: args.detail } : {}),
            }),
          );

        case 'get_capabilities':
          return unwrap(
            await control.getCapabilities(
              {
                ...(args.detail === 'params' ? { detail: 'params' as const } : {}),
                ...(Array.isArray(args.ids) ? { ids: args.ids.filter((x): x is string => typeof x === 'string') } : {}),
              },
              profile,
            ),
          );

        case 'get_typography_capabilities': {
          const sections = Array.isArray(args.sections)
            ? args.sections.filter((x): x is string => typeof x === 'string')
            : [];
          const generatorIds = Array.isArray(args.generatorIds)
            ? args.generatorIds.filter((x): x is string => typeof x === 'string')
            : [];
          const res = await control.getTypographyCapabilities({
            ...(sections.length ? { sections } : {}),
            ...(generatorIds.length ? { generatorIds } : {}),
          });
          if (res.ok) {
            const text = JSON.stringify({ ok: true, data: res.data });
            /*
             * 不把超长 JSON 交给 `clip` 从中间剪断（会变成非法 JSON，模型无法解析）。
             * 分段后仍超限时回结构化失败，让模型改取更小的段或减少段数。
             */
            if (text.length > TOOL_TEXT_LIMIT) {
              return errText(
                `Requested typography capability sections serialize to ${text.length} chars, over the ` +
                  `${TOOL_TEXT_LIMIT}-char tool result limit. Request fewer/smaller sections (one at a time; ` +
                  'use generatorIds to narrow generators), or call get_typography_capabilities() with no ' +
                  'sections to read the index and section sizes.',
                'invalid-argument',
                { chars: text.length, limit: TOOL_TEXT_LIMIT },
              );
            }
            return { ok: true, text };
          }
          return unwrap(res);
        }

        case 'get_typography_doc':
          return unwrap(
            await control.getTypographyDoc(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              args.detail === 'ids' ? 'ids' : 'full',
            ),
          );

        case 'get_clip':
          return unwrap(await control.getClip(String(args.clipId ?? '')));

        /* ---------------------------------------------------------- 范例库 */
        case 'demo_search':
          return unwrap(
            await control.demoSearch({
              ...(typeof args.q === 'string' ? { q: args.q } : {}),
              ...(typeof args.when === 'string' ? { when: args.when } : {}),
              ...(typeof args.mood === 'string' ? { mood: args.mood } : {}),
              ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
              ...(typeof args.palette === 'string' ? { palette: args.palette } : {}),
              ...(typeof args.page === 'number' ? { page: args.page } : {}),
            }),
          );

        case 'demo_open':
          return unwrap(await control.demoOpen(String(args.id ?? '')));

        case 'demo_close':
          return unwrap(await control.demoClose());

        /* ------------------------------------------------------------ 3D 草稿 */
        case 'layout3d_read':
          return unwrap(
            await control.layout3dRead(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              args.detail === 'full' || args.detail === 'shapes' || args.detail === 'tree'
                ? { detail: args.detail }
                : undefined,
            ),
          );

        case 'layout3d_edit': {
          // 逐字段解析在控制平面里（三条入口共用一份，见 `layout3dEdit` 的注释）。
          const { clipId: editClipId, ...editArgs } = args as Record<string, unknown>;
          return unwrap(await control.layout3dEdit(String(editClipId ?? ''), editArgs));
        }

        case 'layout3d_convert':
          return unwrap(
            await control.layout3dConvert(
              String(args.clipId ?? ''),
              typeof args.trackId === 'string' ? { trackId: args.trackId } : undefined,
            ),
          );

        case 'project_stats':
          return unwrap(await control.projectStats());

        case 'undo_state':
          return unwrap(await control.undoState());

        case 'frame_signature': {
          const sig = await control.frameSignature({
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
            ...(args.size ? { size: asRecord(args.size) as { w: number; h: number } } : {}),
            ...(typeof args.grid === 'number' ? { grid: Math.max(1, Math.round(args.grid)) } : {}),
            ...(args.only ? { only: asRecord(args.only) as never } : {}),
          });
          if (!sig.ok) return errText(sig.error.message, sig.error.code, sig.error.detail);
          // 与 render_frame 同一条理由：隔离隐藏了哪些层必须回显，否则
          // 「数值一模一样」会被误判成「参数没生效」。
          const layers = await control.frameLayers({
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
            ...(args.only ? { only: asRecord(args.only) as never } : {}),
          });
          return okText({ ...sig.data, ...(layers.ok ? { layers: layers.data.layers } : {}) });
        }

        case 'render_frame': {
          const size = await snapshotSize(args.size);
          const r = await control.snapshotPng({
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
            ...(size ? { size } : {}),
            ...(args.only ? { only: asRecord(args.only) as never } : {}),
            ...(args.region ? { region: asRecord(args.region) as never } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const bytes = r.data;
          const dim = pngSize(bytes);
          const t = typeof args.t === 'number' ? args.t : undefined;
          const caption =
            `Rendered frame${t === undefined ? '' : ` at t=${t}s`} (${dim.w}x${dim.h})` +
            `${args.region ? ', zoomed' : ''}.`;
          // 回显「这一帧到底合成了哪些层」：`only` 把特效轨一起隐藏时，截图与参数
          // 无效长得一模一样，只有这份清单能区分两者。
          const layers = await control.frameLayers({
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
            ...(args.only ? { only: asRecord(args.only) as never } : {}),
          });
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: {
                  w: dim.w,
                  h: dim.h,
                  bytes: bytes.byteLength,
                  ...imageField(),
                  ...(layers.ok ? { layers: layers.data.layers } : {}),
                },
              }),
            ),
            images: [{ base64: bytesToBase64(bytes), mimeType: 'image/png', caption }],
          };
        }

        case 'note_read':
          return unwrap(await control.readAgentMemo('note'));

        case 'note_write':
          return unwrap(await control.writeAgentMemo('note', typeof args.text === 'string' ? args.text : ''));

        case 'plan_read':
          return unwrap(await control.readAgentMemo('plan'));

        case 'plan_write':
          return unwrap(await control.writeAgentMemo('plan', typeof args.text === 'string' ? args.text : ''));

        case 'ui_screenshot': {
          const r = await control.screenshotUi({
            ...(typeof args.scale === 'number' ? { scale: args.scale } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { bytes, w, h, warnings, preview } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: {
                  w,
                  h,
                  bytes: bytes.byteLength,
                  ...imageField(),
                  ...(warnings.length ? { warnings } : {}),
                  ...(preview ? { preview } : {}),
                },
              }),
            ),
            images: [
              { base64: bytesToBase64(bytes), mimeType: 'image/png', caption: `Artmatic UI ${w}x${h}.` },
            ],
          };
        }

        case 'variant_sheet': {
          const size = args.size ? await snapshotSize(args.size) : undefined;
          const r = await control.variantSheet({
            kind: args.kind as 'effect' | 'transition' | 'generator',
            ...(typeof args.group === 'string' ? { group: args.group } : {}),
            ...(Array.isArray(args.ids) ? { ids: args.ids.map(String) } : {}),
            ...(typeof args.page === 'number' ? { page: args.page } : {}),
            ...(args.target ? { target: asRecord(args.target) as never } : {}),
            ...(typeof args.cols === 'number' ? { cols: args.cols } : {}),
            ...(size ? { size } : {}),
            ...(ctx?.signal ? { signal: ctx.signal } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, ...meta } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: {
                  ...meta,
                  bytes: png.byteLength,
                  ...imageField(),
                  layout: 'row-major; each cell label at bottom-left; cell order = cells[] order',
                },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Candidate sheet: page ${meta.page}/${meta.pageCount}, ${meta.cells.length} cells.`,
              },
            ],
          };
        }

        case 'param_sweep': {
          const size = args.size ? await snapshotSize(args.size) : undefined;
          const r = await control.paramSweep({
            clipId: String(args.clipId ?? ''),
            ...(typeof args.instanceId === 'string' ? { instanceId: args.instanceId } : {}),
            ...(typeof args.defId === 'string' ? { defId: args.defId } : {}),
            param: String(args.param ?? ''),
            ...(Array.isArray(args.values) ? { values: args.values.map(Number) } : {}),
            ...(typeof args.from === 'number' ? { from: args.from } : {}),
            ...(typeof args.to === 'number' ? { to: args.to } : {}),
            ...(typeof args.steps === 'number' ? { steps: args.steps } : {}),
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
            ...(args.only ? { only: asRecord(args.only) as never } : {}),
            ...(size ? { size } : {}),
            ...(ctx?.signal ? { signal: ctx.signal } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, ...meta } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: { ...meta, bytes: png.byteLength, ...imageField() },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Parameter sweep: ${meta.cells.length} values.`,
              },
            ],
          };
        }

        case 'layer_sheet': {
          const size = args.size ? await snapshotSize(args.size) : undefined;
          const r = await control.layerSheet({
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
            ...(Array.isArray(args.trackIds) ? { trackIds: args.trackIds.map(String) } : {}),
            ...(Array.isArray(args.clipIds) ? { clipIds: args.clipIds.map(String) } : {}),
            ...(args.effects === 'only' ? { effects: 'only' as const } : {}),
            ...(size ? { size } : {}),
            ...(ctx?.signal ? { signal: ctx.signal } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, ...meta } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: { ...meta, bytes: png.byteLength, ...imageField() },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Layer sheet: ${meta.cells.length} cells.`,
              },
            ],
          };
        }

        case 'font_sheet': {
          const r = await control.fontSheet({
            ...(typeof args.page === 'number' ? { page: args.page } : {}),
            ...(typeof args.scope === 'string' ? { scope: args.scope as 'system' | 'builtin' | 'all' | 'user' } : {}),
            ...(typeof args.sample === 'string' ? { sample: args.sample } : {}),
            ...(Array.isArray(args.families) ? { families: args.families.map(String) } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, ...meta } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: {
                  ...meta,
                  bytes: png.byteLength,
                  ...imageField(),
                  layout: '4 columns; each cell label at top-left, sample in the target font',
                },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Font sheet: page ${meta.page}/${meta.pageCount} (${meta.source}, ${meta.os}).`,
              },
            ],
          };
        }

        case 'palette_sheet': {
          const r = await control.paletteSheet({
            ...(Array.isArray(args.paletteIds) ? { paletteIds: args.paletteIds.map(String) } : {}),
            ...(args.roles && typeof args.roles === 'object' && !Array.isArray(args.roles)
              ? { roles: asRecord(args.roles) as Record<string, string> }
              : {}),
            ...(typeof args.base === 'string' ? { base: args.base } : {}),
            ...(typeof args.page === 'number' ? { page: args.page } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, ...meta } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: {
                  ...meta,
                  bytes: png.byteLength,
                  ...imageField(),
                  layout: 'row-major cells; each cell: role swatches, light (bg) half, dark (ink) half; numbers are WCAG contrast ratios',
                },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Palette sheet: page ${meta.page}/${meta.pageCount}, ${meta.cells.length} palettes.`,
              },
            ],
          };
        }

        case 'render_sequence': {
          const size = args.size ? await snapshotSize(args.size) : undefined;
          const r = await control.renderSequence({
            ...(typeof args.from === 'number' ? { from: args.from } : {}),
            ...(typeof args.to === 'number' ? { to: args.to } : {}),
            ...(typeof args.step === 'number' ? { step: args.step } : {}),
            ...(size ? { size } : {}),
            ...(typeof args.cols === 'number' ? { cols: args.cols } : {}),
            ...(args.only ? { only: asRecord(args.only) as never } : {}),
            ...(args.region ? { region: asRecord(args.region) as never } : {}),
            // 面板的「停止」= abort 这一轮：透传下去，否则拼图要渲完 24 格才收工。
            ...(ctx?.signal ? { signal: ctx.signal } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, times, cols, rows, w, h } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: {
                  times,
                  cols,
                  rows,
                  w,
                  h,
                  bytes: png.byteLength,
                  ...imageField(),
                  layout: 'row-major, time label bottom-left of each cell',
                },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Contact sheet: ${times.length} frames from ${times[0]?.toFixed(2)}s in ${cols}x${rows} cells.`,
              },
            ],
          };
        }

        /* ---------------------------------------------------------- 工程写 */
        case 'new_project':
          return unwrap(
            await control.newProject({
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(typeof args.width === 'number' ? { width: args.width } : {}),
              ...(typeof args.height === 'number' ? { height: args.height } : {}),
              ...(typeof args.fps === 'number' ? { fps: args.fps } : {}),
              ...(args.demo === true ? { demo: true } : {}),
            }),
          );

        /* -------------------------------------------------------- 时间轴写 */
        case 'add_track':
          return unwrap(
            await control.addTrack(
              args.kind === 'audio' ? 'audio' : 'visual',
              typeof args.name === 'string' ? args.name : undefined,
              typeof args.index === 'number' && Number.isFinite(args.index)
                ? Math.round(args.index)
                : undefined,
            ),
          );

        case 'remove_track':
          return unwrap(await control.removeTrack(String(args.trackId ?? '')));

        case 'move_track':
          return unwrap(await control.moveTrack(Number(args.from), Number(args.to)));

        case 'set_track':
          return unwrap(
            await control.setTrack(String(args.trackId ?? ''), {
              ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(typeof args.muted === 'boolean' ? { muted: args.muted } : {}),
            }),
          );

        case 'add_clip':
          return unwrap(
            await control.addClip(
              String(args.trackId ?? ''),
              {
              kind: args.kind as never,
              start: Number(args.start),
              end: Number(args.end),
              ...(typeof args.id === 'string' ? { id: args.id } : {}),
              ...(typeof args.label === 'string' ? { label: args.label } : {}),
              ...(typeof args.generator === 'string' ? { generator: args.generator } : {}),
              ...(args.params ? { params: asRecord(args.params) as Record<string, number | string> } : {}),
              ...(typeof args.color === 'string' ? { color: args.color } : {}),
              ...(typeof args.assetId === 'string' ? { assetId: args.assetId } : {}),
              ...(typeof args.srcIn === 'number' ? { srcIn: args.srcIn } : {}),
              ...(typeof args.speed === 'number' ? { speed: args.speed } : {}),
              ...(args.doc !== undefined ? { doc: args.doc } : {}),
              ...(typeof args.text === 'string' ? { text: args.text } : {}),
              ...(args.subtitleStyle && typeof args.subtitleStyle === 'object'
                ? { subtitleStyle: args.subtitleStyle as never }
                : {}),
              ...(typeof args.code === 'string' ? { code: args.code } : {}),
              ...(args.ref && typeof args.ref === 'object' ? { ref: args.ref as never } : {}),
              ...(typeof args.blend === 'string' ? { blend: args.blend as never } : {}),
              ...(typeof args.opacity === 'number' ? { opacity: args.opacity } : {}),
              ...(typeof args.fit === 'string' ? { fit: args.fit as never } : {}),
              ...(typeof args.fadeSec === 'number' ? { fadeSec: args.fadeSec } : {}),
              },
              profile,
            ),
          );

        case 'add_effect_clip':
          return unwrap(
            await control.addEffectClip(String(args.trackId ?? ''), {
              start: Number(args.start),
              end: Number(args.end),
              ...(Array.isArray(args.chain) ? { chain: args.chain as never } : {}),
              ...(typeof args.label === 'string' ? { label: args.label } : {}),
              ...(typeof args.fadeSec === 'number' ? { fadeSec: args.fadeSec } : {}),
              ...(typeof args.affectDepth === 'number' ? { affectDepth: args.affectDepth } : {}),
              ...(typeof args.boundClipId === 'string' ? { boundClipId: args.boundClipId } : {}),
            }),
          );

        case 'remove_clip':
          return unwrap(await control.removeClip(String(args.clipId ?? '')));

        case 'move_clip':
          return unwrap(
            await control.moveClip(String(args.clipId ?? ''), String(args.targetTrackId ?? ''), Number(args.newStart)),
          );

        case 'resize_clip':
          return unwrap(
            await control.resizeClip(String(args.clipId ?? ''), args.edge === 'start' ? 'start' : 'end', Number(args.time)),
          );

        case 'sync_clip_keyframes':
          return unwrap(await control.syncClipKeyframes(String(args.clipId ?? '')));

        case 'split_clip':
          return unwrap(await control.splitClip(String(args.clipId ?? ''), Number(args.at)));

        case 'set_clip_props':
          return unwrap(await control.setClipProps(String(args.clipId ?? ''), asRecord(args.patch)));

        case 'set_palette':
          return unwrap(
            await control.setPalette(
              typeof args.paletteId === 'string' && args.paletteId !== '' ? args.paletteId : null,
              {
                ...(args.scope === 'project' || args.scope === 'clip' ? { scope: args.scope } : {}),
                ...(typeof args.clipId === 'string' ? { clipId: args.clipId } : {}),
              },
            ),
          );

        case 'save_palette':
          return unwrap(
            await control.savePalette({
              ...(typeof args.id === 'string' ? { id: args.id } : {}),
              ...(typeof args.base === 'string' ? { base: args.base } : {}),
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(typeof args.description === 'string' ? { description: args.description } : {}),
              ...(args.colors === undefined ? {} : { colors: args.colors }),
              ...(args.apply === 'project' || args.apply === 'clip' || args.apply === 'none'
                ? { apply: args.apply }
                : {}),
              ...(typeof args.clipId === 'string' ? { clipId: args.clipId } : {}),
            }),
          );

        case 'set_design_tokens':
          return unwrap(await control.setDesignTokens(args.patch));

        case 'set_params':
          return unwrap(
            args.target === 'effect'
              ? await control.setEffectParams(
                  String(args.clipId ?? ''),
                  Number(args.chainIndex),
                  args.params === undefined
                    ? undefined
                    : (asRecord(args.params) as Record<string, number | string>),
                  typeof args.enabled === 'boolean' ? args.enabled : undefined,
                  /*
                   * `mask` 的三态必须原样传下去：`undefined`（没给，不动）、
                   * `null`（摘掉）、对象（接上）。写成 `args.mask ?? null` 会把
                   * 「没给」变成「摘掉」—— 每次点参数都会把蒙版清掉。
                   */
                  'mask' in args
                    ? (args.mask as never)
                    : undefined,
                )
              : await control.setClipSourceParams(
                  String(args.clipId ?? ''),
                  asRecord(args.params) as Record<string, number | string>,
                  profile,
                ),
          );

        case 'randomize_params': {
          const raw = args.keys;
          const keys = Array.isArray(raw) ? raw.map((k) => String(k)) : undefined;
          return unwrap(await control.randomizeSourceParams(String(args.clipId ?? ''), keys, profile));
        }

        case 'set_generator':
          return unwrap(
            await control.setGenerator(
              String(args.clipId ?? ''),
              String(args.generator ?? ''),
              args.params === undefined
                ? undefined
                : (asRecord(args.params) as Record<string, number | string>),
              profile,
            ),
          );

        case 'seed_pattern_from_asset':
          return unwrap(
            await control.seedPatternFromAsset(
              String(args.clipId ?? ''),
              String(args.param ?? ''),
              String(args.assetId ?? ''),
              profile,
            ),
          );

        case 'set_three_code':
          return unwrap(await control.setThreeCode(String(args.clipId ?? ''), String(args.code ?? '')));

        case 'three_status':
          return unwrap(await control.threeStatus(String(args.clipId ?? '')));

        case 'three_view':
          return unwrap(
            await control.threeView({
              clipId: String(args.clipId ?? ''),
              ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
              ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
            }),
          );

        case 'three_grep':
          return unwrap(
            await control.threeGrep({
              clipId: String(args.clipId ?? ''),
              pattern: String(args.pattern ?? ''),
              ...(typeof args.ignoreCase === 'boolean' ? { ignoreCase: args.ignoreCase } : {}),
              ...(typeof args.context === 'number' ? { context: args.context } : {}),
              ...(typeof args.max === 'number' ? { max: args.max } : {}),
            }),
          );

        case 'set_curve':
          return unwrap(
            await control.setCurve(
              String(args.clipId ?? ''),
              String(args.param ?? ''),
              (args.curve ?? null) as never,
              profile,
            ),
          );

        case 'list_modulators':
          return unwrap(await control.listModulators());

        case 'set_modulator':
          return unwrap(
            await control.setModulator({
              id: typeof args.id === 'string' && args.id ? args.id : undefined,
              name: typeof args.name === 'string' ? args.name : undefined,
              expr: typeof args.expr === 'string' ? args.expr : undefined,
              min: typeof args.min === 'number' ? args.min : undefined,
              max: typeof args.max === 'number' ? args.max : undefined,
            }),
          );

        case 'remove_modulator':
          return unwrap(await control.removeModulator(String(args.id ?? '')));

        case 'bind_modulator':
          return unwrap(
            await control.bindModulator(
              {
                clipId: String(args.clipId ?? ''),
                param: String(args.param ?? ''),
                modulatorId: String(args.modulatorId ?? ''),
                gain: typeof args.gain === 'number' ? args.gain : undefined,
                mode: args.mode === 'mul' ? 'mul' : args.mode === 'add' ? 'add' : undefined,
              },
              profile,
            ),
          );

        case 'unbind_modulator':
          return unwrap(
            await control.unbindModulator(
              String(args.clipId ?? ''),
              String(args.param ?? ''),
              typeof args.modulatorId === 'string' && args.modulatorId ? args.modulatorId : undefined,
              profile,
            ),
          );

        case 'add_effect':
          return unwrap(
            await control.addEffect(
              String(args.clipId ?? ''),
              String(args.defId ?? ''),
              asRecord(args.values) as Record<string, number | string>,
              typeof args.index === 'number' ? args.index : undefined,
              typeof args.enabled === 'boolean' ? args.enabled : undefined,
            ),
          );

        case 'remove_effect':
          return unwrap(await control.removeEffect(String(args.clipId ?? ''), Number(args.chainIndex)));

        case 'reorder_effect':
          return unwrap(await control.reorderEffect(String(args.clipId ?? ''), Number(args.from), Number(args.to)));

        case 'set_transition':
          return unwrap(
            await control.setTransition(
              String(args.clipId ?? ''),
              String(args.defId ?? ''),
              Number(args.duration),
              asRecord(args.values) as Record<string, number>,
              args.side === 'in' ? 'in' : 'out',
            ),
          );

        case 'clear_transition':
          return unwrap(
            await control.clearTransition(String(args.clipId ?? ''), args.side === 'in' ? 'in' : 'out'),
          );

        case 'get_asset_ranges':
          return unwrap(await control.getAssetRanges(String(args.assetId ?? '')));

        case 'set_asset_range':
          return unwrap(
            await control.setAssetRange(String(args.assetId ?? ''), {
              ...(typeof args.rangeId === 'string' ? { id: args.rangeId } : {}),
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              inSec: Number(args.inSec),
              outSec: Number(args.outSec),
            }),
          );

        case 'remove_asset_range':
          return unwrap(
            await control.removeAssetRange(String(args.assetId ?? ''), String(args.rangeId ?? '')),
          );

        case 'set_active_range':
          return unwrap(
            await control.setActiveRange(
              String(args.assetId ?? ''),
              typeof args.rangeId === 'string' && args.rangeId ? args.rangeId : null,
            ),
          );

        case 'detach_video_audio':
          return unwrap(await control.detachVideoAudio(String(args.clipId ?? '')));

        case 'set_audio_lock':
          return unwrap(
            await control.setAudioLock(String(args.clipId ?? ''), args.locked !== false),
          );

        case 'set_clip_audio':
          return unwrap(
            await control.setClipAudio(String(args.clipId ?? ''), {
              ...(typeof args.gainDb === 'number' ? { gainDb: args.gainDb } : {}),
              ...(typeof args.fadeIn === 'number' ? { fadeIn: args.fadeIn } : {}),
              ...(typeof args.fadeOut === 'number' ? { fadeOut: args.fadeOut } : {}),
              ...(typeof args.muted === 'boolean' ? { muted: args.muted } : {}),
            }),
          );

        case 'analyze_music':
          return unwrap(
            await control.analyzeMusic({
              ...(typeof args.clipId === 'string' ? { clipId: args.clipId } : {}),
              ...(typeof args.minSectionBars === 'number'
                ? { minSectionBars: args.minSectionBars }
                : {}),
              ...(typeof args.markSections === 'boolean' ? { markSections: args.markSections } : {}),
              ...(typeof args.includeBars === 'boolean' ? { includeBars: args.includeBars } : {}),
            }),
          );

        case 'render_music_map': {
          const r = await control.renderMusicMap({
            ...(typeof args.clipId === 'string' ? { clipId: args.clipId } : {}),
            ...(typeof args.width === 'number' ? { width: args.width } : {}),
            ...(typeof args.height === 'number' ? { height: args.height } : {}),
            ...(typeof args.t === 'number' ? { t: args.t } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const { png, w, h, sections, bars, windowStart, windowEnd } = r.data;
          return {
            ok: true,
            text: clip(
              JSON.stringify({
                ok: true,
                data: { w, h, bytes: png.byteLength, ...imageField(), sections, bars, windowStart, windowEnd },
              }),
            ),
            images: [
              {
                base64: bytesToBase64(png),
                mimeType: 'image/png',
                caption: `Music map ${w}x${h}: ${sections} sections over ${bars} bars.`,
              },
            ],
          };
        }

        case 'estimate_beat_grid':
          return unwrap(await control.estimateBeatGrid());

        case 'set_beat_marks':
          return unwrap(
            await control.setBeatMarks(Array.isArray(args.marks) ? (args.marks as number[]) : []),
          );

        case 'media_list':
          return unwrap(await control.listMediaPool());

        case 'media_op':
          // `confirm` 不在这里传：需要审批时控制平面回 needs-approval，用户点过之后
          // 由会话层带 `confirm:true` 重放（模型不能自己批准）。
          return unwrap(
            await control.mediaPoolOp({
              op: String(args.op ?? '') as never,
              ...(typeof args.assetId === 'string' ? { assetId: args.assetId } : {}),
            }),
          );

        case 'import_media':
          /*
           * 应用内 Agent 只会给 `path` / `url`：字节那条（`bytes`）是 MCP 网关读盘
           * 之后的私有通道，模型不该能凭空塞一段字节进工程。
           */
          return unwrap(
            await control.importMedia({
              ...(typeof args.path === 'string' ? { path: args.path } : {}),
              ...(typeof args.url === 'string' ? { url: args.url } : {}),
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(typeof args.trackId === 'string' ? { trackId: args.trackId } : {}),
              ...(typeof args.start === 'number' ? { start: args.start } : {}),
            }),
          );

        case 'rename_asset':
          return unwrap(
            await control.renameAsset(String(args.assetId ?? ''), String(args.name ?? '')),
          );

        case 'set_project':
          return unwrap(
            await control.setProject({
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(typeof args.fps === 'number' ? { fps: args.fps } : {}),
              ...(args.resolution ? { resolution: asRecord(args.resolution) as { w: number; h: number } } : {}),
              ...(typeof args.duration === 'number' ? { duration: args.duration } : {}),
              ...(args.beatGrid ? { beatGrid: asRecord(args.beatGrid) as never } : {}),
              ...(typeof args.overlapBehavior === 'string' ? { overlapBehavior: args.overlapBehavior as never } : {}),
            }),
          );

        case 'edit_sections': {
          const op = String(args.op ?? '');
          const sectionId = typeof args.sectionId === 'string' ? args.sectionId : '';
          switch (op) {
            case 'add':
              return unwrap(
                await control.editSections({
                  op: 'add',
                  start: Number(args.start),
                  ...(typeof args.name === 'string' ? { name: args.name } : {}),
                }),
              );
            case 'split':
              return unwrap(
                await control.editSections({ op: 'split', sectionId, at: Number(args.at) }),
              );
            case 'rename':
              return unwrap(
                await control.editSections({ op: 'rename', sectionId, name: String(args.name ?? '') }),
              );
            case 'remove':
              return unwrap(await control.editSections({ op: 'remove', sectionId }));
            case 'move':
              return unwrap(
                await control.editSections({ op: 'move', sectionId, start: Number(args.start) }),
              );
            default:
              return errText(`unknown edit_sections op: ${op}`, 'invalid-argument', {
                validIds: ['add', 'split', 'rename', 'remove', 'move'],
              });
          }
        }

        case 'edit_issues': {
          const op = String(args.op ?? '');
          // 控制平面用 `!== undefined` 判断「这个字段要不要改」，所以只把真的给了的
          // 键送过去 —— 全塞上去会把「没改颜色」变成「把颜色改成 undefined」。
          const num = (v: unknown): number | undefined =>
            typeof v === 'number' && Number.isFinite(v) ? v : undefined;
          const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
          const rect = {
            ...(num(args.x) === undefined ? {} : { x: num(args.x) }),
            ...(num(args.y) === undefined ? {} : { y: num(args.y) }),
            ...(num(args.w) === undefined ? {} : { w: num(args.w) }),
            ...(num(args.h) === undefined ? {} : { h: num(args.h) }),
          };
          const rest = {
            ...(num(args.start) === undefined ? {} : { start: num(args.start) }),
            ...(num(args.end) === undefined ? {} : { end: num(args.end) }),
            ...(str(args.color) === undefined ? {} : { color: str(args.color) }),
            ...(str(args.note) === undefined ? {} : { note: str(args.note) }),
          };
          switch (op) {
            case 'add':
              return unwrap(
                await control.editIssues({
                  op: 'add',
                  // x / y 缺失时给 NaN：控制平面会以 badRect 明确拒绝，而不是静默标在中心。
                  x: num(args.x) ?? Number.NaN,
                  y: num(args.y) ?? Number.NaN,
                  ...(num(args.w) === undefined ? {} : { w: num(args.w) }),
                  ...(num(args.h) === undefined ? {} : { h: num(args.h) }),
                  ...rest,
                  note: str(args.note) ?? '',
                }),
              );
            case 'update':
              return unwrap(
                await control.editIssues({
                  op: 'update',
                  issueId: String(args.issueId ?? ''),
                  ...rect,
                  ...rest,
                }),
              );
            case 'remove':
              return unwrap(
                await control.editIssues({ op: 'remove', issueId: String(args.issueId ?? '') }),
              );
            case 'clear':
              return unwrap(await control.editIssues({ op: 'clear' }));
            default:
              return errText(`unknown edit_issues op: ${op}`, 'invalid-argument', {
                validIds: ['add', 'update', 'remove', 'clear'],
              });
          }
        }

        case 'load_scene':
          return unwrap(await control.loadScene(args.project));

        case 'begin_transaction':
          return unwrap(await control.beginTx());

        case 'commit_transaction':
          return unwrap(await control.endTx(typeof args.label === 'string' ? args.label : 'agent: turn'));

        case 'cancel_transaction':
          return unwrap(await control.cancelTx());

        case 'undo':
          return unwrap(await control.undo());

        case 'redo':
          return unwrap(await control.redo());

        /* ------------------------------------------------------------ 排版 */
        case 'typo_add_element':
          return unwrap(
            await control.addTypographyElement(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              asRecord(args.element) as never,
            ),
          );

        case 'typo_add_elements':
          return unwrap(
            await control.addTypographyElements(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              (Array.isArray(args.elements) ? args.elements : []) as never,
            ),
          );

        case 'typo_measure':
          return unwrap(
            await control.measureTypography(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : undefined,
            ),
          );

        case 'typo_add_generated_shape':
          return unwrap(
            await control.addGeneratedShape(typeof args.clipId === 'string' ? args.clipId : undefined, {
              genId: String(args.genId ?? ''),
              ...(args.params ? { params: asRecord(args.params) as Record<string, number | string> } : {}),
              ...(typeof args.seed === 'number' ? { seed: args.seed } : {}),
              ...(args.frame ? { frame: asRecord(args.frame) as never } : {}),
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(args.fill !== undefined ? { fill: args.fill } : {}),
              ...(args.stroke !== undefined ? { stroke: args.stroke } : {}),
            }),
          );

        case 'typo_search_icons':
          return unwrap(
            await control.searchTypographyIcons(
              String(args.query ?? ''),
              typeof args.limit === 'number' ? args.limit : undefined,
            ),
          );

        case 'typo_add_icons':
          return unwrap(
            await control.addTypographyIcons(typeof args.clipId === 'string' ? args.clipId : undefined, {
              names: Array.isArray(args.names) ? args.names.map(String) : [],
              ...(args.frame ? { frame: asRecord(args.frame) as never } : {}),
              ...(args.stroke !== undefined ? { stroke: args.stroke } : {}),
            }),
          );

        case 'typo_update_element':
          return unwrap(
            await control.updateTypographyElement(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.elementId ?? ''),
              asRecord(args.patch) as never,
            ),
          );

        case 'typo_update_elements':
          return unwrap(
            await control.updateTypographyElements(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              (Array.isArray(args.updates) ? args.updates : []) as never,
            ),
          );

        case 'typo_set_animation':
          return unwrap(
            await control.setTypographyAnimation(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.elementId ?? ''),
              args.animation ?? null,
              args.mode === 'add' ? 'add' : 'replace',
            ),
          );

        case 'typo_copy_style':
          return unwrap(
            await control.copyTypographyStyle(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.sourceId ?? ''),
              Array.isArray(args.targetIds) ? args.targetIds.map(String) : [],
              args.what === 'animation' ? 'animation' : 'format',
            ),
          );

        case 'typo_set_scripts':
          return unwrap(
            await control.setTypographyScripts(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              args.scripts ?? [],
            ),
          );

        case 'typo_set_text':
          return unwrap(
            await control.setTypographyText(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.elementId ?? ''),
              String(args.text ?? ''),
            ),
          );

        case 'typo_remove_element':
          return unwrap(
            await control.removeTypographyElement(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.elementId ?? ''),
            ),
          );

        case 'typo_reorder_element':
          return unwrap(
            await control.reorderTypographyElement(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.elementId ?? ''),
              (args.op as never) ?? 'front',
              typeof args.index === 'number' ? args.index : undefined,
            ),
          );

        case 'typo_update_group':
          return unwrap(
            await control.updateTypographyGroup(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.groupId ?? ''),
              asRecord(args.patch),
            ),
          );

        case 'typo_boolean':
          return unwrap(
            await control.booleanTypographyShapes(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
              String(args.op ?? 'union') as never,
            ),
          );

        case 'typo_divide':
          return unwrap(
            await control.divideTypographyShapes(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
            ),
          );

        case 'typo_convert_to_path':
          return unwrap(
            await control.convertTypographyToPath(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
            ),
          );

        case 'typo_hand_drawn':
          return unwrap(
            await control.handDrawnTypographyShapes(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
              {
                amplitude: Number.isFinite(Number(args.amplitude)) ? Number(args.amplitude) : undefined,
                wavelength: Number.isFinite(Number(args.wavelength)) ? Number(args.wavelength) : undefined,
                seed: Number.isFinite(Number(args.seed)) ? Number(args.seed) : undefined,
              },
            ),
          );

        case 'typo_image_op':
          return unwrap(
            await control.imageTypographyOp(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              {
                op: String(args.op ?? '') as never,
                elementIds: Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
                ...(args.ratio !== undefined ? { ratio: Number(args.ratio) } : {}),
                ...(args.box !== undefined ? { box: args.box as never } : {}),
                ...(typeof args.shape === 'string' ? { shape: args.shape } : {}),
                ...(typeof args.mode === 'string' ? { mode: args.mode as never } : {}),
              },
            ),
          );

        case 'typo_set_camera':
          return unwrap(
            await control.setTypographyCamera(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              args.camera ?? null,
            ),
          );

        case 'typo_set_camera_animation':
          return unwrap(
            await control.setTypographyCameraAnimation(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              String(args.channel ?? ''),
              args.keys ?? null,
            ),
          );

        case 'typo_set_canvas_size':
          return unwrap(
            await control.setTypographyCanvasSize(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              asRecord(args.size) as { w: number; h: number },
              args.scaleContent === true,
            ),
          );

        case 'typo_group':
          return unwrap(
            await control.groupTypographyElements(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
              typeof args.name === 'string' ? args.name : undefined,
            ),
          );

        case 'typo_ungroup':
          return unwrap(
            await control.ungroupTypographyElements(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              Array.isArray(args.elementIds) ? args.elementIds.map(String) : [],
            ),
          );

        case 'typo_layout':
          return unwrap(
            await control.layoutTypography(typeof args.clipId === 'string' ? args.clipId : undefined, {
              op: String(args.op ?? 'align') as never,
              ...(typeof args.axis === 'string' ? { axis: args.axis as never } : {}),
              ...(args.target === 'selection' ? { target: 'selection' as const } : {}),
              ...(Array.isArray(args.elementIds) ? { elementIds: args.elementIds.map(String) } : {}),
              ...(typeof args.cols === 'number' ? { cols: args.cols } : {}),
              ...(typeof args.rows === 'number' ? { rows: args.rows } : {}),
              ...(typeof args.gap === 'number' ? { gap: args.gap } : {}),
              ...(typeof args.margin === 'number' ? { margin: args.margin } : {}),
            } as never),
          );

        case 'typo_set_background':
          return unwrap(
            await control.setTypographyBackground(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              args.paint,
            ),
          );

        case 'typo_set_theme':
          return unwrap(
            await control.setTypographyTheme(
              typeof args.clipId === 'string' ? args.clipId : undefined,
              typeof args.theme === 'string' ? args.theme : null,
              // 三档（clip / default / project）的判据只有一处：`agent/typography.ts`
              themeScopeOf(args.scope),
            ),
          );

        case 'typo_save_theme':
          return unwrap(
            await control.saveTypographyTheme(typeof args.clipId === 'string' ? args.clipId : undefined, {
              ...(typeof args.id === 'string' ? { id: args.id } : {}),
              ...(typeof args.base === 'string' ? { base: args.base } : {}),
              ...(typeof args.name === 'string' ? { name: args.name } : {}),
              ...(args.colors === undefined ? {} : { colors: args.colors }),
              scope: args.scope === 'project' ? 'project' : 'clip',
            }),
          );

        case 'typo_remove_theme':
          return unwrap(await control.removeTypographyTheme(String(args.themeId ?? '')));

        case 'typo_replace_doc':
          return unwrap(
            await control.replaceTypographyDoc(typeof args.clipId === 'string' ? args.clipId : undefined, args.doc),
          );

        /* ------------------------------------------------------------ 插件 */
        case 'plugin_try':
          return unwrap(
            await control.pluginTry(
              {
                id: String(args.id ?? ''),
                name: String(args.name ?? ''),
                // 省略 = 用草稿（`plugin_edit` 之后那条路），见 `tryPlugin` 的注释。
                ...(typeof args.source === 'string' ? { source: args.source } : {}),
              },
              profile,
            ),
          );

        case 'plugin_view':
          return unwrap(
            await control.pluginView({
              pluginId: String(args.pluginId ?? ''),
              ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
              ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
            }),
          );

        case 'plugin_grep':
          return unwrap(
            await control.pluginGrep({
              pluginId: String(args.pluginId ?? ''),
              pattern: String(args.pattern ?? ''),
              ...(typeof args.ignoreCase === 'boolean' ? { ignoreCase: args.ignoreCase } : {}),
              ...(typeof args.context === 'number' ? { context: args.context } : {}),
              ...(typeof args.max === 'number' ? { max: args.max } : {}),
            }),
          );

        case 'plugin_edit':
          return unwrap(
            await control.pluginEdit({
              pluginId: String(args.pluginId ?? ''),
              oldString: String(args.oldString ?? ''),
              newString: String(args.newString ?? ''),
            }),
          );

        case 'plugin_check':
          return unwrap(await control.pluginCheck(String(args.pluginId ?? '')));

        case 'plugin_install':
          // confirm:false → 未确认时返回 needs-approval，由面板弹确认卡。
          return unwrap(
            await (args.scope === 'global'
              ? control.pluginInstall(String(args.pluginId ?? ''), false, profile, 'global')
              : control.pluginInstall(String(args.pluginId ?? ''), false, profile)),
          );

        case 'plugin_list':
          return unwrap(
            await control.pluginList(args.scope === 'global' ? 'global' : 'project'),
          );

        case 'plugin_discard':
          return unwrap(await control.pluginDiscard(String(args.pluginId ?? '')));

        case 'plugin_remove':
          return unwrap(
            await control.pluginRemove(
              String(args.pluginId ?? ''),
              args.scope === 'global' ? 'global' : 'project',
            ),
          );

        case 'plugin_source':
          return unwrap(await control.pluginSource(String(args.pluginId ?? '')));

        case 'plugin_ui': {
          const action = String(args.action ?? 'list');
          if (action === 'open') {
            return unwrap(
              await control.openPluginPanel(String(args.pluginId ?? ''), String(args.panelId ?? '')),
            );
          }
          if (action === 'close') {
            return unwrap(
              await control.closePluginPanel(String(args.pluginId ?? ''), String(args.panelId ?? '')),
            );
          }
          if (action !== 'list') {
            return errText(`unknown plugin_ui action: ${action}`, 'invalid-argument', {
              validIds: ['list', 'open', 'close'],
            });
          }
          return unwrap(await control.listPluginUi());
        }

        case 'plugin_invoke':
          return unwrap(
            await control.invokePluginAction(
              String(args.pluginId ?? ''),
              String(args.actionId ?? ''),
              args.args === undefined ? undefined : (args.args as Record<string, unknown>),
            ),
          );

        case 'plugin_export_preflight':
          return unwrap(
            await control.pluginExportPreflight(
              String(args.pluginId ?? ''),
              String(args.exporterId ?? ''),
              args.args === undefined ? undefined : (args.args as Record<string, unknown>),
            ),
          );

        case 'plugin_import':
          return unwrap(
            await control.pluginImport({
              pluginId: String(args.pluginId ?? ''),
              importerId: String(args.importerId ?? ''),
              filename: String(args.filename ?? ''),
              content: String(args.content ?? ''),
              encoding: args.encoding === 'base64' ? 'base64' : 'utf8',
              args: args.args === undefined ? undefined : (args.args as Record<string, unknown>),
            }),
          );

        /* -------------------------------------------------------- 联网检索 */
        /*
         * 这两个工具不碰工程，走**厂商的附加 API**（注册表 `apis`）。用页面里
         * 那份 `LlmConfig`（key / baseUrl）—— 所以它们拿不到 key 时应该干脆不出现
         * 在工具表里（`toolsFor`），而不是等到调用才发现。
         */
        case 'web_search': {
          const cfg = deps.llm?.();
          if (!cfg) return errText('agent is not configured', 'unsupported');
          const query = typeof args.query === 'string' ? args.query : '';
          if (!query.trim()) return errText('query is empty', 'invalid-argument');
          try {
            const hits = await searchWeb(cfg, {
              query,
              ...(typeof args.count === 'number' ? { count: args.count } : {}),
            });
            // 空结果是合法答复（官方：正常结束但无匹配）。把「查了但没找到」与
            // 「没查」区分开，模型才不会为了同一条 query 再搜三次。
            return okTextWithSources(
              { query, count: hits.length, results: hits.map(compactHit) },
              hits.map((h) => ({ title: h.title || h.url, url: h.url, kind: 'search' })),
              'search',
            );
          } catch (e) {
            return webError(e);
          }
        }

        case 'web_fetch': {
          const cfg = deps.llm?.();
          if (!cfg) return errText('agent is not configured', 'unsupported');
          const url = typeof args.url === 'string' ? args.url : '';
          if (!url.trim()) return errText('url is empty', 'invalid-argument');
          try {
            const page = await fetchPage(cfg, url);
            const body =
              page.content.length > FETCH_TEXT_LIMIT
                ? `${page.content.slice(0, FETCH_TEXT_LIMIT)}\n…[truncated ${page.content.length - FETCH_TEXT_LIMIT} chars]`
                : page.content;
            // 纯文本直接给，不套 JSON：Markdown 被转义一遍之后读起来更差。
            return {
              ok: true,
              text: `${page.title ? `# ${page.title}\n\n` : ''}${body}`,
              // 抓取页的标题只以 `# 标题` 出现在正文里，出处得单独给。
              sources: [{ title: page.title || url, url, kind: 'fetch' as const }],
              charge: 'fetch' as const,
            };
          } catch (e) {
            return webError(e);
          }
        }

        /* ------------------------------------------------------------ 导出 */
        case 'export': {
          const format = args.format === 'png' || args.format === 'gif' ? args.format : 'mp4';
          const r = await control.export({
            format,
            ...(args.frameRange ? { frameRange: asRecord(args.frameRange) as never } : {}),
            ...(args.size ? { size: asRecord(args.size) as { w: number; h: number } } : {}),
            ...(typeof args.frameStep === 'number' ? { frameStep: args.frameStep } : {}),
          });
          if (!r.ok) return errText(r.error.message, r.error.code, r.error.detail);
          const name = `artmatic-${Date.now()}.${EXT[format] ?? 'bin'}`;
          saveBlob(r.data.blob, name);
          return okText({ downloadedAs: name, bytes: r.data.bytes, mimeType: r.data.mimeType });
        }

        default:
          return errText(`unknown tool: ${name}`, 'not-found');
      }
    } catch (e) {
      if (e instanceof ControlFailure) return errText(e.message, e.code, e.detail);
      return errText(e instanceof Error ? e.message : String(e), 'internal');
    }
  };
}
