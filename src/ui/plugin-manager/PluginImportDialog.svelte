<script lang="ts">
  /**
   * PluginImportDialog — 导入插件的**风险确认** + 零执行权限预览 + 安装作用域选择。
   *
   * 风险提示文案在 `pl.risk.*`，不得弱化。确认前只用 acorn 静态解析顶层清单字面量，
   * 绝不提前 `import()` 执行代码。
   */
  import Modal from '../controls/Modal.svelte';
  import Button from '../controls/Button.svelte';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { confirmImport, type PickedPlugin } from '../plugin-actions';
  import { peekPluginSource, type PluginStaticPeek } from '../../plugins/static-peek';
  import type { PluginScope } from '../../plugins/host';
  import { permissionLabel } from './plugin-panel-model';

  interface Props {
    pick: PickedPlugin;
    /** 确认或取消之后都调（调用方据此收起）。 */
    ondone: () => void;
  }
  const { pick, ondone }: Props = $props();

  // 固化初始值（Svelte 5 props 为 getter，ondone 会把父级 pending 置空）。
  // svelte-ignore state_referenced_locally
  const source: PickedPlugin = pick;

  let scope = $state<PluginScope>(appState.hasProject && appState.projectDir ? 'project' : 'global');
  let peek = $state<PluginStaticPeek | null>(null);

  $effect(() => {
    let live = true;
    const text = new TextDecoder().decode(source.bytes);
    void peekPluginSource(text).then((res) => {
      if (live) peek = res;
    });
    return () => {
      live = false;
    };
  });

  async function onConfirm(): Promise<void> {
    const chosenScope = scope;
    ondone();
    await confirmImport(source, chosenScope);
  }
</script>

<Modal title={tr('pl.risk.title')} testid="plugin-risk" onclose={ondone}>
  <p class="risk-body">{tr('pl.risk.body')}</p>
  <p class="risk-file">{tr('pl.risk.file', { name: source.name })}</p>

  {#if peek}
    <div class="perm-box" data-testid="plugin-risk-perms">
      <div class="perm-title">{tr('pl.perm.title')}</div>
      {#if peek.permissions === 'dynamic'}
        <p class="perm-note warn">{tr('pl.perm.dynamic')}</p>
      {:else if !peek.permissions || peek.permissions.length === 0}
        <p class="perm-note">{tr('pl.perm.none')}</p>
      {:else}
        <div class="perm-chips">
          {#each peek.permissions as perm (perm)}
            <span class="perm-chip">{permissionLabel(perm, tr)}</span>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <fieldset class="scope-box">
    <legend class="scope-title">{tr('pl.scope.pickLabel')}</legend>
    <label class="scope-opt" class:disabled={!appState.hasProject}>
      <input type="radio" name="plugin-scope" value="project" bind:group={scope} disabled={!appState.hasProject} />
      <span>{tr('pl.scope.project')}</span>
      <span class="scope-hint">{tr('pl.scope.projectHint')}</span>
    </label>
    <label class="scope-opt">
      <input type="radio" name="plugin-scope" value="global" bind:group={scope} />
      <span>{tr('pl.scope.global')}</span>
      <span class="scope-hint">{tr('pl.scope.globalHint')}</span>
    </label>
  </fieldset>

  {#snippet footer()}
    <Button label={tr('pl.risk.cancel')} variant="outline" testid="plugin-risk-cancel" onclick={ondone} />
    <Button label={tr('pl.risk.ok')} variant="accent" testid="plugin-risk-ok" onclick={() => void onConfirm()} />
  {/snippet}
</Modal>

<style>
  .risk-body {
    margin: 0 0 var(--sp-3);
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.6;
  }
  .risk-file {
    margin: 0 0 var(--sp-4);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    font-family: var(--font-mono);
  }
  .perm-box,
  .scope-box {
    margin: 0 0 var(--sp-4);
    padding: var(--sp-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }
  .perm-title,
  .scope-title {
    margin: 0 0 var(--sp-2);
    padding: 0;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    font-weight: 600;
  }
  .perm-note {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .perm-note.warn {
    color: var(--warning);
  }
  .perm-chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .perm-chip {
    padding: 1px 6px;
    border-radius: 2px;
    background: var(--surface-active);
    color: var(--text-primary);
    font-size: var(--fs-xs);
  }
  .scope-opt {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
    color: var(--text-primary);
    font-size: var(--fs-xs);
    cursor: pointer;
  }
  .scope-opt.disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .scope-hint {
    color: var(--text-muted);
  }
</style>
