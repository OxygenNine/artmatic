/**
 * history.ts — 特效的**跨帧历史**判据（缩略图渲染器与现场拼图共用）。
 *
 * 反馈类特效（`u_feedback` / pre-pass feedback / 有状态追踪器）在新实例的
 * 第一帧里历史缓冲是空的：流线等高 / 培养皿这类会把整帧渲成纯黑或空态。
 * 单张静态缩略图曾各自连渲 12 帧建历史；现场拼图同样必须走预热，而不是只
 * 截一个孤立帧。
 */

import type { EffectShaderDef } from './shader-def';

/** 预热覆盖的时间（秒）。与缩略图渲染器的 12 帧 @ 30fps 一致。 */
export const SHEET_WARMUP_SECONDS = 0.4;
export const SHEET_WARMUP_MIN_FRAMES = 4;
export const SHEET_WARMUP_MAX_FRAMES = 12;

export function shaderNeedsHistory(shader: EffectShaderDef): boolean {
  return Boolean(
    shader.feedback ||
      shader.hdrFeedback ||
      shader.stateful ||
      shader.prePasses?.some((p) => p.feedback || p.delayedInput),
  );
}

/** 预热帧数：按工程 fps 取 0.4s，夹在 4..12 帧。 */
export function sheetWarmupFrames(fps: number): number {
  const n = Math.ceil(SHEET_WARMUP_SECONDS * finiteFps(fps));
  return Math.max(SHEET_WARMUP_MIN_FRAMES, Math.min(SHEET_WARMUP_MAX_FRAMES, n));
}

function finiteFps(fps: number): number {
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

/**
 * 从 `frames` 帧之前推进到目标帧之前（不含目标帧本身；目标帧由最终渲染给）。
 *
 * 帧号归零后重复渲染第 0 帧：目标就在开头时历史仍会积累几帧，避免整张图
 * 永远是空态。返回的时间都落在工程帧栅格上。
 */
export function warmupTimesFor(t: number, fps: number, frames: number): number[] {
  const f = finiteFps(fps);
  const targetFrame = Math.max(0, Math.round(t * f));
  const out: number[] = [];
  for (let k = frames; k >= 1; k -= 1) out.push(Math.max(0, targetFrame - k) / f);
  return out;
}
