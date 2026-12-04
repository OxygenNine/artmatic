/**
 * clip-key-sync.ts — 复制出来的片段 → 把「锚定到拍」的关键帧整体平移。
 *
 * 背景：曲线有两种时间基准（见 `curve.ts` 的 `curveTime`）：
 *  - 普通曲线：`t` 相对**片段起点**，片段一挪它就跟着走，副本天然同相；
 *  - `beatAnchor` 曲线：`t` 相对**锚定的那一拍**，是绝对时间 —— 复制片段再
 *    拖到别处，关键帧还留在原来的拍上，相位全错。
 *
 * 这个模块只处理后者。平移量 = 当前起点 − `keySyncAt`，平移后再把基准更新成
 * 当前起点 —— 于是「同步 → 又拖了一段 → 再同步」只补最后那一段，不会累积。
 *
 * 纯函数，编辑器与 agent 共用。
 */

import type { AnyClip } from './schema';
import { beatAtTime, timeAtBeat, type BeatGrid } from './time';

/** 这条片段有没有「复制品待同步」的标记。 */
export function canSyncKeyframes(clip: AnyClip): boolean {
  return Number.isFinite(clip.keySyncAt) && Object.keys(clip.curves ?? {}).length > 0;
}

/** 有多少条曲线是锚定到拍的（= 真正需要平移的那些）。 */
export function anchoredCurveCount(clip: AnyClip): number {
  let n = 0;
  for (const cv of Object.values(clip.curves ?? {})) {
    if (cv?.beatAnchor && Number.isFinite(cv.beatAnchor.beat)) n += 1;
  }
  return n;
}

export interface KeySyncResult {
  /** 平移了几条曲线。 */
  shifted: number;
  /** 平移量（秒）。0 = 已经在正确位置。 */
  delta: number;
}

/**
 * 按当前片段起点平移所有锚定到拍的关键帧。
 *
 * **只动 `beatAnchor`**：相对片段起点的曲线已经在正确位置上，再平移一次就是
 * 把它们的相位拖歪（这是这个功能最容易被写成 bug 的地方）。
 */
export function syncClipKeyframes(clip: AnyClip, grid: BeatGrid): KeySyncResult {
  const at = clip.keySyncAt;
  if (!Number.isFinite(at)) return { shifted: 0, delta: 0 };
  const delta = clip.start - (at as number);
  if (Math.abs(delta) < 1e-6) return { shifted: 0, delta: 0 };

  let shifted = 0;
  for (const cv of Object.values(clip.curves ?? {})) {
    const anchor = cv?.beatAnchor;
    if (!anchor || !Number.isFinite(anchor.beat)) continue;
    // 锚点所在的绝对时刻往前走 delta，再折回拍 —— 不假设 delta 是整拍。
    cv.beatAnchor = { beat: beatAtTime(timeAtBeat(anchor.beat, grid) + delta, grid) };
    shifted += 1;
  }
  clip.keySyncAt = clip.start;
  return { shifted, delta };
}
