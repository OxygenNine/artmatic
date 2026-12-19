<script lang="ts">
  /**
   * ThreeClipBar — 操控页底部的片段内时间条（替代 Transport）。
   *
   * 时间轴在操控页是隐藏的，但画面上的参数可能被曲线驱动，需要沿片段内时间
   * 拖动播放头看效果；这里只覆盖 `clip.start..clip.end`，不显示整条时间线。
   */
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import IconButton from '../controls/IconButton.svelte';
  import Slider from '../controls/Slider.svelte';

  interface Props {
    clipId: string;
  }
  const { clipId }: Props = $props();

  const clip = $derived.by(() => {
    void appState.version;
    if (!clipId) return null;
    const found = appState.store.findClip(clipId);
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'three') return null;
    return { start: found.clip.start, end: found.clip.end };
  });

  const fps = $derived.by(() => {
    void appState.version;
    return Math.max(1, appState.store.project.fps);
  });
  const duration = $derived(clip ? Math.max(1 / fps, clip.end - clip.start) : 1);
  const localT = $derived(clip ? Math.max(0, Math.min(duration, appState.playT - clip.start)) : 0);

  let scrubbing = $state(false);

  function scrub(v: number): void {
    if (!clip) return;
    if (appState.playing && !scrubbing) {
      scrubbing = true;
      appState.pause();
    }
    appState.seek(clip.start + v);
  }

  function endScrub(): void {
    scrubbing = false;
  }

  function fmt(t: number): string {
    const m = Math.floor(t / 60);
    const s = (t % 60).toFixed(2).padStart(5, '0');
    return `${m}:${s}`;
  }
</script>

{#if clip}
  <div class="tcb" data-testid="three-clipbar-row">
    <IconButton
      icon={appState.playing ? 'pause' : 'play'}
      label={appState.playing ? tr('three.clipbar.pause') : tr('three.clipbar.play')}
      shortcut="Space"
      tipPlacement="top"
      testid="three-clipbar-play"
      onclick={() => appState.togglePlay()}
    />
    <span class="tcb-time" data-testid="three-clipbar-time">
      {fmt(localT)}<em>/ {fmt(duration)}</em>
    </span>
    <Slider
      value={localT}
      min={0}
      max={duration}
      step={1 / fps}
      ariaLabel={tr('three.clipbar.scrub')}
      testid="three-clipbar-slider"
      oninput={scrub}
      onchange={endScrub}
    />
  </div>
{/if}

<style>
  .tcb {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    min-width: 0;
    flex: 1 1 auto;
  }
  .tcb-time {
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tcb-time em {
    color: var(--text-dim);
    font-style: normal;
  }
</style>
