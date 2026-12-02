/**
 * convert.ts — 「3D 草稿 → three.js 片段」的唯一实现。
 *
 * 两个入口共用它：3D 草稿编辑器里的工具栏 / 右键菜单，以及时间轴片段右键菜单。
 * 各写一份的话，草稿转换出来的片段在两条路上会差一个字段（实测最容易漏的是
 * `origin`，检查器于是把手工做的场景说成「Agent 编写的代码」）。
 */

import { defaultTransform, newId, type SourceClip } from '../../core/schema';
import type { Layout3DDoc } from '../../layout3d/document';
import { layoutToThreeCode } from '../../layout3d/codegen';
import { compileThreeCode } from '../../three/code';
import { appState } from '../app-state.svelte';

export type LayoutConvertResult =
  | { ok: true; clipId: string }
  | { ok: false; reason: string };

/**
 * 把一份 3D 草稿转换成 three 片段，放在**同一条轨**上、紧跟草稿片段之后。
 *
 * 草稿本身留着 —— 转换是「复制一份可编程的」，不是替换。调用方负责提示成功 /
 * 失败（这里不 flash：3D 编辑器里失败时还要把原因写进自己的 notice 区）。
 */
export function convertLayoutDocToThree(clipId: string, doc: Layout3DDoc): LayoutConvertResult {
  const found = appState.store.findClip(clipId);
  if (!found) return { ok: false, reason: 'clip-missing' };
  const src = found.clip;
  if (src.kind !== 'source' || src.source.type !== 'layout') {
    return { ok: false, reason: 'not-layout' };
  }

  const res = layoutToThreeCode(doc);
  if (!res.ok) return { ok: false, reason: res.warnings.join('; ') };
  const check = compileThreeCode(res.code);
  if (!check.ok) return { ok: false, reason: check.error };

  const next: SourceClip = {
    kind: 'source',
    id: newId(),
    start: src.end,
    end: src.end + (src.end - src.start),
    label: `${src.label} · 3D`,
    fadeSec: src.fadeSec,
    curves: {},
    // `origin` 是**来源标记**：检查器据此把「手工搭的场景」与 Agent 写的代码
    // 分开说。它不影响渲染（code 已经是完整程序）。
    source: { type: 'three', code: res.code, origin: 'layout' },
    blend: src.blend,
    opacity: 1,
    transform: defaultTransform(),
    fit: 'contain',
  };
  appState.store.addClip(found.track.id, next);
  appState.selectedClipId = next.id;
  return { ok: true, clipId: next.id };
}
