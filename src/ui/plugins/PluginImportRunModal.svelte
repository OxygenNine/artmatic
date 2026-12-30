<script lang="ts">
  import Modal from '../controls/Modal.svelte';
  import Button from '../controls/Button.svelte';
  import Select from '../controls/Select.svelte';
  import type { SelectOption } from '../controls/select-model';
  import PluginParamForm from './PluginParamForm.svelte';
  import {
    clearPendingPluginImport,
    pluginImportUi,
    runPendingPluginImport,
  } from './plugin-import.svelte';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { resolveLabel } from '../../i18n/label';
  import type { PluginActionArg, PluginActionArgs } from '../../plugins/api-types';

  const pending = $derived(pluginImportUi.pending);
  let selectedKey = $state('');
  let args = $state<PluginActionArgs>({});
  let targetMode = $state<'current' | 'new'>('current');
  let busy = $state(false);

  const activeCandidate = $derived.by(() => {
    if (!pending || pending.candidates.length === 0) return null;
    return (
      pending.candidates.find((c) => `${c.pluginId}/${c.importer.id}` === selectedKey) ??
      pending.candidates[0]!
    );
  });

  const showTargetChoice = $derived(Boolean(activeCandidate?.importer.targetProject && appState.hasProject));

  const options = $derived<SelectOption<string>[]>(
    (pending?.candidates ?? []).map((c) => ({
      value: `${c.pluginId}/${c.importer.id}`,
      label: `${resolveLabel(c.importer.name, tr)} (${c.pluginId})`,
    })),
  );

  $effect(() => {
    const cur = activeCandidate;
    if (!cur) return;
    const defaults: PluginActionArgs = {};
    for (const p of cur.importer.params) {
      defaults[p.key] = p.type === 'checkbox' ? (p.defaultValue ? 1 : 0) : p.defaultValue;
    }
    args = defaults;
    if (cur.importer.targetProject && appState.hasProject) {
      const hasClips = appState.project.tracks.some((t) => t.clips.length > 0);
      targetMode = hasClips ? 'new' : 'current';
    } else {
      targetMode = 'current';
    }
  });

  function setArg(key: string, value: PluginActionArg): void {
    args = { ...args, [key]: value };
  }

  async function onRun(): Promise<void> {
    if (!pending || !activeCandidate || busy) return;
    busy = true;
    try {
      await runPendingPluginImport(
        activeCandidate.pluginId,
        activeCandidate.importer.id,
        pending.file,
        args,
        showTargetChoice ? targetMode : (appState.hasProject ? 'current' : 'new'),
      );
    } finally {
      busy = false;
    }
  }
</script>

{#if pending && activeCandidate}
  <Modal title={tr('pl.import.title')} testid="plugin-import-run" onclose={clearPendingPluginImport}>
    <p class="pir-file mono">{pending.file.name}</p>

    {#if options.length > 1}
      <div class="pir-pick">
        <span class="pir-lbl">{tr('pl.import.choose')}</span>
        <Select
          {options}
          value={`${activeCandidate.pluginId}/${activeCandidate.importer.id}`}
          onchange={(v) => (selectedKey = v)}
        />
      </div>
    {/if}

    {#if showTargetChoice}
      <fieldset class="pir-target" data-testid="plugin-import-target">
        <legend class="pir-target-lbl">{tr('pl.import.target')}</legend>
        <label class="pir-radio">
          <input type="radio" name="plugin-import-target" value="current" bind:group={targetMode} disabled={busy} />
          <span>{tr('pl.import.targetCurrent')}</span>
        </label>
        <label class="pir-radio">
          <input type="radio" name="plugin-import-target" value="new" bind:group={targetMode} disabled={busy} />
          <span>{tr('pl.import.targetNew')}</span>
        </label>
      </fieldset>
    {/if}

    {#if activeCandidate.importer.desc}
      <p class="pir-desc">{resolveLabel(activeCandidate.importer.desc, tr)}</p>
    {/if}

    <PluginParamForm
      params={activeCandidate.importer.params}
      values={args}
      disabled={busy}
      onchange={setArg}
    />

    {#snippet footer()}
      <Button label={tr('pl.risk.cancel')} variant="outline" onclick={clearPendingPluginImport} />
      <Button
        label={tr('pl.import.run')}
        variant="accent"
        disabled={busy}
        testid="plugin-import-run-ok"
        onclick={() => void onRun()}
      />
    {/snippet}
  </Modal>
{/if}

<style>
  .pir-file {
    margin: 0 0 var(--sp-3);
    color: var(--text-primary);
    font-size: var(--fs-xs);
  }
  .mono {
    font-family: var(--font-mono);
  }
  .pir-pick {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
  }
  .pir-lbl {
    width: 84px;
    flex-shrink: 0;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }
  .pir-desc {
    margin: 0 0 var(--sp-3);
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .pir-target {
    margin: 0 0 var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    display: flex;
    gap: var(--sp-4);
    align-items: center;
  }
  .pir-target-lbl {
    padding: 0 var(--sp-1);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }
  .pir-radio {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--text-primary);
    font-size: var(--fs-xs);
    cursor: pointer;
  }
</style>
