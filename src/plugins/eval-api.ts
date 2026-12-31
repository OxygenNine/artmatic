/**
 * eval-api.ts — 插件只读求值接口（`api.eval` 与 `ExportContext.eval` 共用）。
 *
 * 直接复用 `core/modulation.ts::resolveParam`、`core/clips.ts::fadeWeight` 与
 * `typography/camera-tracks.ts::withCameraAt` + `typography/camera.ts::screenFrame`，
 * 严守「时间只有一个来源 `t`」与「求值只有一份真源」。
 */

import { fadeWeight } from '../core/clips';
import { emptyModTable, modTable, resolveParam, type ResolveCtx } from '../core/modulation';
import type { AnyClip, Project } from '../core/schema';
import { screenFrame } from '../typography/camera';
import { withCameraAt } from '../typography/camera-tracks';
import type {
  PluginEvalApi,
  PluginEvaluatedClip,
  PluginEvaluatedTypography,
  PluginEvaluatedTypographyElement,
} from './api-types';

function findClip(project: Project, clipId: string): AnyClip | null {
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === clipId) return clip;
    }
  }
  return null;
}

function resolveCtxFor(project: Project, clip: AnyClip): ResolveCtx {
  return {
    grid: project.beatGrid,
    fps: project.fps,
    seed: project.seed,
    clipStart: clip.kind === 'audio' ? 0 : clip.start,
    mods: project.modulators ? modTable(project.modulators) : emptyModTable(),
  };
}

function numericOrZero(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function evalFade(clip: AnyClip, tSec: number): number {
  if (clip.kind === 'effect') return 1;
  const fadeSec = numericOrZero((clip as { fadeSec?: number }).fadeSec);
  const fadeIn = numericOrZero((clip as { fadeIn?: number }).fadeIn);
  const fadeOut = numericOrZero((clip as { fadeOut?: number }).fadeOut);
  if (fadeIn > 0 || fadeOut > 0) {
    const dur = Math.max(0, clip.end - clip.start);
    const local = tSec - clip.start;
    let w = 1;
    if (fadeIn > 0 && local < fadeIn) w = Math.min(w, Math.max(0, Math.min(1, local / fadeIn)));
    if (fadeOut > 0 && local > dur - fadeOut) {
      w = Math.min(w, Math.max(0, Math.min(1, (dur - local) / fadeOut)));
    }
    return w;
  }
  if (fadeSec > 0) return fadeWeight(clip, fadeSec, tSec);
  return 1;
}

function deepReadonlyCopy<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const child of Object.values(v as Record<string, unknown>)) deepReadonlyCopy(child);
  }
  return v;
}

export function createPluginEvalApi(getProject: () => Project | null): PluginEvalApi {
  return {
    curveAt(clipId: string, paramKey: string, tSec: number, baseValue = 0): number | null {
      const project = getProject();
      if (!project || !Number.isFinite(tSec)) return null;
      const clip = findClip(project, clipId);
      if (!clip) return null;
      const ctx = resolveCtxFor(project, clip);
      const val = resolveParam(clip, paramKey, Number.isFinite(baseValue) ? baseValue : 0, tSec, ctx);
      return Number.isFinite(val) ? val : null;
    },

    clipAt(clipId: string, tSec: number): PluginEvaluatedClip | null {
      const project = getProject();
      if (!project || !Number.isFinite(tSec)) return null;
      const clip = findClip(project, clipId);
      if (!clip) return null;
      const ctx = resolveCtxFor(project, clip);
      const active = !clip.hidden && tSec >= clip.start && tSec < clip.end;
      const localT = tSec - clip.start;

      if (clip.kind === 'source') {
        const tf = clip.transform;
        const opacityBase = numericOrZero(clip.opacity);
        const opacity = Math.max(0, Math.min(1, resolveParam(clip, 'opacity', opacityBase, tSec, ctx)));
        const fade = evalFade(clip, tSec);
        const sourceParams: Record<string, number | string> = {};
        if ('params' in clip.source && clip.source.params && typeof clip.source.params === 'object') {
          for (const [k, raw] of Object.entries(clip.source.params)) {
            if (typeof raw === 'number') {
              // algo 源参数在 `algos/runtime.ts` 里直接使用参数名 `k` 作为曲线键。
              sourceParams[k] = resolveParam(clip, k, raw, tSec, ctx);
            } else if (typeof raw === 'string') {
              sourceParams[k] = raw;
            }
          }
        }
        return deepReadonlyCopy({
          clipId: clip.id,
          active,
          localT,
          opacity: opacity * fade,
          fade,
          transform: {
            x: resolveParam(clip, 'transform.x', numericOrZero(tf.x), tSec, ctx),
            y: resolveParam(clip, 'transform.y', numericOrZero(tf.y), tSec, ctx),
            sx: resolveParam(clip, 'transform.sx', tf.sx ?? 1, tSec, ctx),
            sy: resolveParam(clip, 'transform.sy', tf.sy ?? 1, tSec, ctx),
            rot: resolveParam(clip, 'transform.rot', numericOrZero(tf.rot), tSec, ctx),
          },
          sourceParams,
          effects: [],
        });
      }

      if (clip.kind === 'effect') {
        const effects = clip.chain.map((inst) => {
          const params: Record<string, number | string> = {};
          for (const [k, raw] of Object.entries(inst.values)) {
            if (typeof raw === 'number') {
              params[k] = resolveParam(clip, `${inst.instanceId}.${k}`, raw, tSec, ctx);
            } else if (typeof raw === 'string') {
              params[k] = raw;
            }
          }
          return {
            id: inst.instanceId,
            defId: inst.defId,
            enabled: inst.enabled,
            params,
          };
        });
        return deepReadonlyCopy({
          clipId: clip.id,
          active,
          localT,
          opacity: 1,
          fade: 1,
          transform: { x: 0, y: 0, sx: 1, sy: 1, rot: 0 },
          sourceParams: {},
          effects,
        });
      }

      const fade = evalFade(clip, tSec);
      // 音频增益曲线键约定为 `'gain'`（绝对时间，见 `core/audio-envelope.ts`）。
      const gain = resolveParam(clip, 'gain', 1, tSec, ctx);
      return deepReadonlyCopy({
        clipId: clip.id,
        active,
        localT,
        opacity: fade,
        fade,
        transform: { x: 0, y: 0, sx: 1, sy: 1, rot: 0 },
        sourceParams: { gain, gainDb: numericOrZero(clip.gainDb) },
        effects: [],
      });
    },

    typographyAt(clipId: string, tSec: number): PluginEvaluatedTypography | null {
      const project = getProject();
      if (!project || !Number.isFinite(tSec)) return null;
      const clip = findClip(project, clipId);
      if (!clip || clip.kind !== 'source' || clip.source.type !== 'text') return null;
      const localT = tSec - clip.start;
      const view = withCameraAt(clip.source.doc, localT);
      const elements: PluginEvaluatedTypographyElement[] = view.elements.map((el) => {
        const f = screenFrame(view, el);
        return {
          id: el.id,
          kind: el.kind,
          visible: el.visible,
          opacity: typeof el.opacity === 'number' ? el.opacity : 1,
          frame: {
            x: f.x,
            y: f.y,
            w: f.w,
            h: f.h,
            rot: f.rot,
          },
        };
      });
      return deepReadonlyCopy({
        clipId: clip.id,
        localT,
        size: { w: view.size.w, h: view.size.h },
        elements,
      });
    },
  };
}
