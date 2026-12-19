<script lang="ts">
  /**
   * ThreeSourcePanel — 操控页右列：只读源码页签 + Agent 面板入口。
   *
   * 源码与渲染 / 检查器走同一个解析入口 `resolveThreeCode`（引用型片段没有
   * 自己的代码，显示插件程序或缺失说明）。首版只读；编辑仍走 Agent 的
   * `set_three_code` / `plugin_edit`。
   */
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { resolveThreeCode, threeRefOf } from '../../three/ref';
  import AgentDrawer from '../agent/AgentDrawer.svelte';
  import IconButton from '../controls/IconButton.svelte';

  interface Props {
    clipId: string;
  }
  const { clipId }: Props = $props();

  const info = $derived.by(() => {
    void appState.version;
    void appState.pluginRevision;
    if (!clipId) return null;
    const found = appState.store.findClip(clipId);
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'three') return null;
    const ref = threeRefOf(found.clip.source);
    const code = resolveThreeCode(found.clip.source, (r) => appState.plugins.threeCode(r.plugin, r.name));
    return { ref, code };
  });
</script>

<aside class="tp-side" data-testid="three-side">
  {#if appState.agentOpen}
    <div class="tp-side-head">
      <span class="tp-side-title">{tr('agent.title')}</span>
      <IconButton
        icon="x"
        label={tr('three.closeAgent')}
        size="sm"
        testid="three-agent-close"
        onclick={() => appState.setAgentOpen(false)}
      />
    </div>
    <div class="tp-agent-host">
      <AgentDrawer />
    </div>
  {:else}
    <div class="tp-side-head">
      <span class="tp-tab" data-testid="three-source-tab">{tr('three.source')}</span>
      <IconButton
        icon="bot"
        label={tr('three.agent')}
        size="sm"
        testid="three-agent-open"
        onclick={() => appState.setAgentOpen(true)}
      />
    </div>
    <div class="tp-source" data-testid="three-source">
      {#if info}
        {#if info.ref}
          <p class="tp-note" data-testid="three-source-ref">
            {info.code === null
              ? tr('three.sourceRefMissing', { plugin: info.ref.plugin, name: info.ref.name })
              : tr('three.sourceRef', { plugin: info.ref.plugin, name: info.ref.name })}
          </p>
        {/if}
        {#if info.code === null}
          {#if !info.ref}
            <p class="tp-note">{tr('three.sourceMissing')}</p>
          {/if}
        {:else}
          <pre class="tp-code" data-testid="three-code">{info.code}</pre>
        {/if}
      {/if}
    </div>
  {/if}
</aside>

<style>
  .tp-side {
    grid-column: 3;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    background: var(--surface-1);
    border-left: 1px solid var(--border);
  }
  .tp-side-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
  }
  .tp-tab {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text);
  }
  .tp-side-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text);
  }
  .tp-source {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-2) var(--sp-3);
  }
  .tp-note {
    margin: 0 0 var(--sp-2);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: 1.5;
  }
  .tp-code {
    margin: 0;
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1.55;
    tab-size: 2;
    white-space: pre;
  }
  .tp-agent-host {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    display: flex;
  }
  .tp-agent-host :global(.agent-drawer) {
    border-right: 0;
    width: 100% !important;
    min-width: 0 !important;
    flex: 1 1 auto;
  }
</style>
