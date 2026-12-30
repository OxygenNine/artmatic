/**
 * plugin-commands.ts — 插件**唯一**的写入口：命令名 → 控制平面方法。
 *
 * 命令名与 Agent 工具同名（`typo_add_element` / `set_params` …），参数形状也一致
 * —— 插件作者与模型看的是同一套文档。两个命名空间：排版（`PLUGIN_COMMANDS`）
 * 与时间轴（`PLUGIN_TIMELINE_COMMANDS`）。`tests/unit/plugin-commands.test.ts`
 * 断言两张表与 `src/agent/tools.ts` 对齐。
 *
 * 失败一律抛 `Error`（消息来自 `ControlError.message`）。
 */

import type { AgentControlPlane } from '../../agent/control-plane';
import * as typo from '../../agent/typography';
import type { MaskRef } from '../../core/mask';
import type {
  PluginCommandName,
  PluginTimelineCommandName,
} from '../../plugins/api-types';

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** `clipId` 缺省 = 排版编辑器当前那份（控制平面自己会解析）。 */
function clipArg(args: Record<string, unknown>): string | undefined {
  return typeof args.clipId === 'string' && args.clipId ? args.clipId : undefined;
}

/** 取出 `ControlResult.data`，失败转成一句可抛的 Error。 */
function unwrap<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.data;
}

export async function runPluginCommand(
  control: AgentControlPlane,
  name: PluginCommandName,
  rawArgs?: Record<string, unknown>,
): Promise<unknown> {
  const args = asRecord(rawArgs);
  switch (name) {
    case 'typo_add_element':
      return unwrap(
        await control.addTypographyElement(clipArg(args), asRecord(args.element) as never),
      );
    case 'typo_add_elements':
      return unwrap(
        await control.addTypographyElements(
          clipArg(args),
          (Array.isArray(args.elements) ? args.elements : []) as never,
        ),
      );
    case 'typo_update_element':
      return unwrap(
        await control.updateTypographyElement(
          clipArg(args),
          String(args.elementId ?? ''),
          asRecord(args.patch) as never,
        ),
      );
    case 'typo_update_elements':
      return unwrap(
        await control.updateTypographyElements(
          clipArg(args),
          (Array.isArray(args.updates) ? args.updates : []) as never,
        ),
      );
    case 'typo_remove_element':
      return unwrap(await control.removeTypographyElement(clipArg(args), String(args.elementId ?? '')));
    case 'typo_set_canvas_size': {
      const size = asRecord(args.size);
      return unwrap(
        await control.setTypographyCanvasSize(
          clipArg(args),
          { w: Number(size.w ?? 0), h: Number(size.h ?? 0) },
          args.scaleContent === true,
        ),
      );
    }
    case 'typo_set_theme':
      return unwrap(
        await control.setTypographyTheme(
          clipArg(args),
          typeof args.theme === 'string' ? args.theme : null,
          typo.themeScopeOf(args.scope),
        ),
      );
    case 'typo_set_animation':
      return unwrap(
        await control.setTypographyAnimation(
          clipArg(args),
          String(args.elementId ?? ''),
          args.animation ?? null,
          args.mode === 'add' ? 'add' : 'replace',
        ),
      );
    case 'typo_set_camera':
      return unwrap(
        await control.setTypographyCamera(
          clipArg(args),
          (args.camera === null ? null : asRecord(args.camera)) as never,
        ),
      );
    case 'typo_set_camera_animation':
      return unwrap(
        await control.setTypographyCameraAnimation(
          clipArg(args),
          String(args.channel ?? '') as never,
          (Array.isArray(args.keys) ? args.keys : args.keys === null ? null : []) as never,
        ),
      );
    case 'typo_layout':
      return unwrap(
        await control.layoutTypography(clipArg(args), {
          op: String(args.op ?? '') as never,
          ...(typeof args.axis === 'string' ? { axis: args.axis as never } : {}),
          ...(typeof args.target === 'string' ? { target: args.target as never } : {}),
          ...(Array.isArray(args.elementIds) ? { elementIds: args.elementIds.map(String) } : {}),
          ...(typeof args.cols === 'number' ? { cols: args.cols } : {}),
          ...(typeof args.rows === 'number' ? { rows: args.rows } : {}),
          ...(typeof args.gap === 'number' ? { gap: args.gap } : {}),
          ...(typeof args.margin === 'number' ? { margin: args.margin } : {}),
        }),
      );
    case 'typo_reorder_element':
      return unwrap(
        await control.reorderTypographyElement(
          clipArg(args),
          String(args.elementId ?? ''),
          String(args.op ?? '') as never,
          typeof args.index === 'number' ? args.index : undefined,
        ),
      );
    default: {
      const never: never = name;
      throw new Error(`unknown command: ${String(never)}`);
    }
  }
}

/** 每条命令的必需参数键。给 Agent 工具描述与 `plugin-spec.ts` 共用一份。 */
export const PLUGIN_COMMAND_ARGS: Record<PluginCommandName, { required: string[]; optional: string[] }> = {
  typo_add_element: { required: ['element'], optional: ['clipId'] },
  typo_add_elements: { required: ['elements'], optional: ['clipId'] },
  typo_update_element: { required: ['elementId', 'patch'], optional: ['clipId'] },
  typo_update_elements: { required: ['updates'], optional: ['clipId'] },
  typo_remove_element: { required: ['elementId'], optional: ['clipId'] },
  typo_set_canvas_size: { required: ['size'], optional: ['clipId', 'scaleContent'] },
  typo_set_theme: { required: [], optional: ['clipId', 'theme', 'scope'] },
  typo_set_animation: { required: ['elementId'], optional: ['clipId', 'animation', 'mode'] },
  typo_set_camera: { required: ['camera'], optional: ['clipId'] },
  typo_set_camera_animation: { required: ['channel', 'keys'], optional: ['clipId'] },
  typo_layout: { required: ['op'], optional: ['clipId', 'axis', 'target', 'elementIds', 'cols', 'rows', 'gap', 'margin'] },
  typo_reorder_element: { required: ['elementId', 'op'], optional: ['clipId', 'index'] },
};

/* --------------------------------------------------------------- 时间轴 */

function needClipId(args: Record<string, unknown>): string {
  const id = typeof args.clipId === 'string' ? args.clipId : '';
  if (!id) throw new Error('clipId is required for timeline commands');
  return id;
}

/** `Record<string, number|string>`；非标量在这里就挡下（控制平面还会再校验一遍）。 */
function asScalars(v: unknown, what: string): Record<string, number | string> {
  const rec = asRecord(v);
  const out: Record<string, number | string> = {};
  for (const [k, x] of Object.entries(rec)) {
    if (typeof x !== 'number' && typeof x !== 'string') {
      throw new Error(`${what}.${k}: expected number or string`);
    }
    out[k] = x;
  }
  return out;
}

/** `Record<string, number>`；供转场参数校验。 */
function asNumbers(v: unknown, what: string): Record<string, number> {
  const rec = asRecord(v);
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(rec)) {
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new Error(`${what}.${k}: expected finite number`);
    }
    out[k] = x;
  }
  return out;
}

/**
 * 时间轴命令。与 `runPluginCommand` 的分工只是「命令属于哪个命名空间」：
 * 两条路最终都走控制平面同一个方法，所以撤销 / 校验语义完全一致。
 */
export async function runPluginTimelineCommand(
  control: AgentControlPlane,
  name: PluginTimelineCommandName,
  rawArgs?: Record<string, unknown>,
): Promise<unknown> {
  const args = asRecord(rawArgs);
  switch (name) {
    case 'set_params': {
      const clipId = needClipId(args);
      const target = args.target === 'effect' ? 'effect' : 'source';
      if (target === 'effect') {
        const chainIndex = Number(args.chainIndex);
        if (!Number.isInteger(chainIndex) || chainIndex < 0) {
          throw new Error('set_params: chainIndex (integer) is required for target:"effect"');
        }
        const values = args.params === undefined ? undefined : asScalars(args.params, 'params');
        return unwrap(
          await control.setEffectParams(
            clipId,
            chainIndex,
            values,
            typeof args.enabled === 'boolean' ? args.enabled : undefined,
            args.mask === undefined ? undefined : (args.mask as MaskRef | null),
          ),
        );
      }
      return unwrap(await control.setClipSourceParams(clipId, asScalars(args.params ?? {}, 'params')));
    }
    case 'set_clip_props':
      return unwrap(await control.setClipProps(needClipId(args), asRecord(args.patch) as never));
    case 'set_generator':
      return unwrap(
        await control.setGenerator(
          needClipId(args),
          String(args.generator ?? ''),
          args.params === undefined ? undefined : asScalars(args.params, 'params'),
        ),
      );
    case 'add_track':
      return unwrap(
        await control.addTrack(
          args.kind === 'audio' ? 'audio' : 'visual',
          typeof args.name === 'string' ? args.name : undefined,
          typeof args.index === 'number' ? args.index : undefined,
        ),
      );
    case 'remove_track':
      return unwrap(await control.removeTrack(String(args.trackId ?? '')));
    case 'add_clip':
      return unwrap(
        await control.addClip(String(args.trackId ?? ''), {
          kind: args.kind as never,
          start: Number(args.start),
          end: Number(args.end),
          ...(typeof args.id === 'string' ? { id: args.id } : {}),
          ...(typeof args.label === 'string' ? { label: args.label } : {}),
          ...(typeof args.generator === 'string' ? { generator: args.generator } : {}),
          ...(args.params ? { params: asScalars(args.params, 'params') } : {}),
          ...(typeof args.color === 'string' ? { color: args.color } : {}),
          ...(typeof args.assetId === 'string' ? { assetId: args.assetId } : {}),
          ...(typeof args.srcIn === 'number' ? { srcIn: args.srcIn } : {}),
          ...(typeof args.speed === 'number' ? { speed: args.speed } : {}),
          ...(args.doc !== undefined ? { doc: args.doc as never } : {}),
          ...(typeof args.text === 'string' ? { text: args.text } : {}),
          ...(args.subtitleStyle !== undefined ? { subtitleStyle: args.subtitleStyle as never } : {}),
          ...(typeof args.code === 'string' ? { code: args.code } : {}),
          ...(args.ref !== undefined ? { ref: args.ref as never } : {}),
          ...(typeof args.blend === 'string' ? { blend: args.blend as never } : {}),
          ...(typeof args.opacity === 'number' ? { opacity: args.opacity } : {}),
          ...(typeof args.fit === 'string' ? { fit: args.fit as never } : {}),
          ...(typeof args.fadeSec === 'number' ? { fadeSec: args.fadeSec } : {}),
        }),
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
      return unwrap(await control.removeClip(needClipId(args)));
    case 'move_clip':
      return unwrap(
        await control.moveClip(
          needClipId(args),
          String(args.targetTrackId ?? ''),
          Number(args.newStart),
        ),
      );
    case 'resize_clip':
      return unwrap(
        await control.resizeClip(
          needClipId(args),
          args.edge === 'start' ? 'start' : 'end',
          Number(args.time),
        ),
      );
    case 'add_effect':
      return unwrap(
        await control.addEffect(
          needClipId(args),
          String(args.defId ?? ''),
          args.values === undefined ? undefined : asScalars(args.values, 'values'),
          typeof args.index === 'number' ? args.index : undefined,
          typeof args.enabled === 'boolean' ? args.enabled : undefined,
        ),
      );
    case 'remove_effect':
      return unwrap(await control.removeEffect(needClipId(args), Number(args.chainIndex)));
    case 'set_curve':
      return unwrap(
        await control.setCurve(
          needClipId(args),
          String(args.param ?? ''),
          (args.curve === undefined ? null : args.curve) as never,
        ),
      );
    case 'set_beat_marks':
      return unwrap(
        await control.setBeatMarks(
          Array.isArray(args.marks) ? args.marks.map(Number) : [],
        ),
      );
    case 'edit_sections':
      return unwrap(
        await control.editSections({
          op: String(args.op ?? ''),
          ...(typeof args.sectionId === 'string' ? { sectionId: args.sectionId } : {}),
          ...(typeof args.start === 'number' ? { start: args.start } : {}),
          ...(typeof args.at === 'number' ? { at: args.at } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
        } as never),
      );
    case 'set_project':
      return unwrap(
        await control.setProject({
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.fps === 'number' ? { fps: args.fps } : {}),
          ...(args.resolution !== undefined ? { resolution: asRecord(args.resolution) as never } : {}),
          ...(typeof args.duration === 'number' ? { duration: args.duration } : {}),
          ...(args.beatGrid !== undefined ? { beatGrid: asRecord(args.beatGrid) as never } : {}),
          ...(typeof args.overlapBehavior === 'string' ? { overlapBehavior: args.overlapBehavior as never } : {}),
        }),
      );
    case 'set_transition':
      return unwrap(
        await control.setTransition(
          needClipId(args),
          String(args.defId ?? ''),
          Number(args.duration),
          args.values === undefined ? undefined : asNumbers(args.values, 'values'),
          args.side === 'in' ? 'in' : 'out',
        ),
      );
    default: {
      const never: never = name;
      throw new Error(`unknown timeline command: ${String(never)}`);
    }
  }
}

/** 时间轴命令的必需 / 可选参数键（与 `tools.ts` 的同名工具对齐，单测会断言）。 */
export const PLUGIN_TIMELINE_COMMAND_ARGS: Record<
  PluginTimelineCommandName,
  { required: string[]; optional: string[] }
> = {
  set_params: { required: ['clipId', 'target'], optional: ['chainIndex', 'params', 'enabled', 'mask'] },
  set_clip_props: { required: ['clipId', 'patch'], optional: [] },
  set_generator: { required: ['clipId', 'generator'], optional: ['params'] },
  add_track: { required: ['kind'], optional: ['name', 'index'] },
  remove_track: { required: ['trackId'], optional: [] },
  add_clip: {
    required: ['trackId', 'kind', 'start', 'end'],
    optional: [
      'id',
      'label',
      'generator',
      'params',
      'color',
      'assetId',
      'srcIn',
      'speed',
      'doc',
      'text',
      'subtitleStyle',
      'code',
      'ref',
      'blend',
      'opacity',
      'fit',
      'fadeSec',
    ],
  },
  add_effect_clip: {
    required: ['trackId', 'start', 'end'],
    optional: ['chain', 'label', 'fadeSec', 'affectDepth', 'boundClipId'],
  },
  remove_clip: { required: ['clipId'], optional: [] },
  move_clip: { required: ['clipId', 'targetTrackId', 'newStart'], optional: [] },
  resize_clip: { required: ['clipId', 'edge', 'time'], optional: [] },
  add_effect: { required: ['clipId', 'defId'], optional: ['values', 'index', 'enabled'] },
  remove_effect: { required: ['clipId', 'chainIndex'], optional: [] },
  set_curve: { required: ['clipId', 'param'], optional: ['curve'] },
  set_beat_marks: { required: ['marks'], optional: [] },
  edit_sections: { required: ['op'], optional: ['sectionId', 'start', 'at', 'name'] },
  set_project: { required: [], optional: ['name', 'fps', 'resolution', 'duration', 'beatGrid', 'overlapBehavior'] },
  set_transition: { required: ['clipId', 'defId', 'duration'], optional: ['values', 'side'] },
};
