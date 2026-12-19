<script lang="ts">
  /**
   * ThreeEditor — three 操控页的全屏工程视图根（左参数面板 + 右源码 / Agent 面板）。
   *
   * 中间的画面复用 `App.svelte` 里常驻的 `<Preview>`（不另开 WebGL 上下文）；
   * 本组件只输出两个根 aside，直接作为 `.body` 网格的第 1 / 第 3 列子项。
   * 叠加在画面上的选择框由 `Preview.svelte` 里的 `ThreeOverlay` 负责。
   */
  import { onDestroy } from 'svelte';
  import ThreePanels from './ThreePanels.svelte';
  import ThreeSourcePanel from './ThreeSourcePanel.svelte';
  import { threePage } from './three-state.svelte';

  interface Props {
    clipId: string;
  }
  const { clipId }: Props = $props();

  $effect(() => {
    void clipId;
    threePage.reset();
  });

  onDestroy(() => threePage.reset());
</script>

<ThreePanels {clipId} />
<ThreeSourcePanel {clipId} />
