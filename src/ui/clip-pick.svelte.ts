/**
 * clip-pick.svelte.ts — 「在时间轴上直接点一个片段」的拾取模式。
 *
 * 两个入口共用：特效的**绑定片段**与特效参数的**外部蒙版**。两者的候选集不同
 * （绑定的目标是「这一层」，同轨排除；蒙版是依赖边，只要不成环），但交互完全
 * 一样：进入后时间轴上可选的片段变灰、hover 变主题色，点一下就写入并退出。
 *
 * 状态放在这里而不是检查器：Timeline 的片段与检查器的按钮要读同一份，而它们
 * 不在同一棵组件树里。
 */

import { appState } from './app-state.svelte';
import { maskEdges, maskPathExists, type MaskChannel } from '../core/mask';
import { tr } from '../i18n/index.svelte';

export type ClipPickIntent =
  /** 把特效链绑定到某一层（`EffectClip.boundClipId`）。 */
  | { kind: 'bind'; ownerId: string }
  /** 给某个特效实例接外部蒙版（`inputs.mask`），`channel` / `invert` 是写入时的通道设置。 */
  | { kind: 'mask'; ownerId: string; instanceId: string; channel: MaskChannel; invert?: boolean };

class ClipPick {
  /** 正在拾取什么。null = 没在拾取。 */
  intent = $state<ClipPickIntent | null>(null);

  /**
   * 候选集缓存。
   *
   * `ClipView` 会对**每一条片段**问一次「我能不能点」，而候选集要建整张依赖图
   * （蒙版）—— 不缓存就是每个片段建一次图 = O(n²)，片段上百时每次提交都卡一下。
   * 键是「工程版本 + 意图」：任一变化都必然重算（片段被删 / 挪轨 / 改绑定）。
   */
  private cache: { version: number; key: string; set: Set<string> } | null = null;

  /** 时间轴上哪些片段可以点（按版本 + 意图缓存，见上）。 */
  get candidates(): Set<string> {
    void appState.version;
    const it = this.intent;
    const key = it ? `${it.kind}:${it.ownerId}:${it.kind === 'mask' ? it.instanceId : ''}` : '';
    if (this.cache && this.cache.version === appState.version && this.cache.key === key) {
      return this.cache.set;
    }
    const set = this.computeCandidates(it);
    this.cache = { version: appState.version, key, set };
    return set;
  }

  private computeCandidates(it: ClipPickIntent | null): Set<string> {
    const out = new Set<string>();
    if (!it) return out;

    if (it.kind === 'bind') {
      const found = appState.store.findClip(it.ownerId);
      if (!found || found.clip.kind !== 'effect') return out;
      for (const t of appState.project.tracks) {
        // 同轨被排除：特效与同轨的 source 在时间上不重叠，绑了也看不见效果。
        if (t.kind !== 'visual' || t.id === found.track.id) continue;
        for (const c of t.clips) if (c.kind === 'source') out.add(c.id);
      }
      return out;
    }

    /*
     * 蒙版：候选 = 全部视觉轨上的 source 片段，**去掉会成环的**。
     * 环判据与下拉同一份（`maskEdges` 一次建图 + `maskPathExists` 逐点查）——
     * 每个候选各调一次 `maskRefCreatesCycle` 会变成 O(n²)，片段一多就卡。
     */
    const graph = maskEdges(appState.project);
    for (const t of appState.project.tracks) {
      if (t.kind !== 'visual') continue;
      for (const c of t.clips) {
        if (c.kind !== 'source') continue;
        if (maskPathExists(graph, c.id, it.ownerId)) continue;
        out.add(c.id);
      }
    }
    return out;
  }

  isCandidate(clipId: string): boolean {
    return this.candidates.has(clipId);
  }

  isPickingBind(ownerId: string): boolean {
    const it = this.intent;
    return it?.kind === 'bind' && it.ownerId === ownerId;
  }

  isPickingMask(ownerId: string, instanceId: string): boolean {
    const it = this.intent;
    return it?.kind === 'mask' && it.ownerId === ownerId && it.instanceId === instanceId;
  }

  /** 开 / 关绑定拾取（同一个特效再按一次 = 取消）。 */
  toggleBind(ownerId: string): void {
    this.intent = this.isPickingBind(ownerId) ? null : { kind: 'bind', ownerId };
  }

  /** 开 / 关蒙版拾取。 */
  toggleMask(ownerId: string, instanceId: string, channel: MaskChannel, invert = false): void {
    this.intent = this.isPickingMask(ownerId, instanceId)
      ? null
      : { kind: 'mask', ownerId, instanceId, channel, ...(invert ? { invert: true } : {}) };
  }

  disarm(): void {
    this.intent = null;
  }

  /**
   * 点中一个片段：写入并退出拾取。返回是否真的写上了 —— 不可选的目标（被删 /
   * 换轨 / 成环）保持拾取模式，用户还能再点一次，而不是默默什么都没发生。
   */
  pick(clipId: string): boolean {
    const it = this.intent;
    if (!it || !this.isCandidate(clipId)) return false;

    if (it.kind === 'bind') {
      appState.store.setEffectBoundClip(it.ownerId, clipId);
    } else {
      const ok = appState.store.setEffectMaskRef(it.ownerId, it.instanceId, {
        kind: 'clip',
        clipId,
        channel: it.channel,
        ...(it.invert ? { invert: true } : {}),
      });
      if (!ok) {
        appState.flash(tr('insp.maskCycle'), 'error');
        return false;
      }
    }
    // 绑完把选中集收回到**发起拾取的那个片段**上：检查器要留在刚改过的对象上。
    appState.selectClip(it.ownerId);
    this.disarm();
    return true;
  }
}

export const clipPick = new ClipPick();
