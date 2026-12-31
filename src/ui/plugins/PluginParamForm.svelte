<script lang="ts">
  /**
   * PluginParamForm — 动作 / 导出器 / 导入器共用的原生参数表单。
   * 支持标量（range / select / checkbox / color / text）与 v5 引用型（asset / clip / track）。
   */
  import Select from '../controls/Select.svelte';
  import NumberInput from '../controls/NumberInput.svelte';
  import type { SelectOption } from '../controls/select-model';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { resolveLabel } from '../../i18n/label';
  import type { PluginActionArg, PluginActionArgs, PluginActionParam } from '../../plugins/api-types';

  interface Props {
    params: readonly PluginActionParam[];
    values: PluginActionArgs;
    disabled?: boolean;
    onchange: (key: string, value: PluginActionArg) => void;
  }
  const { params, values, disabled = false, onchange }: Props = $props();

  function refOptions(p: PluginActionParam): SelectOption<string>[] {
    void appState.version;
    const opts: SelectOption<string>[] = p.required ? [] : [{ value: '', label: '—' }];
    const proj = appState.project;
    if (p.type === 'asset') {
      for (const a of Object.values(proj.assets ?? {})) {
        if (p.kind && a.kind !== p.kind) continue;
        opts.push({ value: a.id, label: a.name || a.id });
      }
      return opts;
    }
    if (p.type === 'track') {
      for (const t of proj.tracks) {
        if (p.kind && t.kind !== p.kind) continue;
        opts.push({ value: t.id, label: t.name || t.id });
      }
      return opts;
    }
    if (p.type === 'clip') {
      for (const t of proj.tracks) {
        for (const c of t.clips) {
          if (p.kind && c.kind !== p.kind) continue;
          if (p.sourceType && (c.kind !== 'source' || c.source.type !== p.sourceType)) continue;
          opts.push({ value: c.id, label: c.label || c.id });
        }
      }
      return opts;
    }
    return opts;
  }

  function selectOptions(p: PluginActionParam): SelectOption<string>[] {
    return (p.options ?? []).map((o) => ({
      value: o.value,
      label: resolveLabel(o.labelKey, tr),
    }));
  }
</script>

{#if params.length > 0}
  <div class="ppf">
    {#each params as p (p.key)}
      <label class="ppf-lbl" for={`ppf-${p.key}`}>{resolveLabel(p.labelKey, tr)}</label>
      <div class="ppf-ctl">
        {#if p.type === 'range'}
          <NumberInput
            value={Number(values[p.key] ?? p.defaultValue ?? 0)}
            min={p.min ?? 0}
            max={p.max ?? 1}
            step={p.step ?? 0.01}
            {disabled}
            onchange={(v) => onchange(p.key, v)}
          />
        {:else if p.type === 'select'}
          <Select
            options={selectOptions(p)}
            value={String(values[p.key] ?? p.defaultValue ?? '')}
            {disabled}
            onchange={(v) => onchange(p.key, v)}
          />
        {:else if p.type === 'checkbox'}
          <input
            id={`ppf-${p.key}`}
            type="checkbox"
            checked={Boolean(values[p.key] ?? p.defaultValue)}
            {disabled}
            onchange={(e) => onchange(p.key, (e.currentTarget as HTMLInputElement).checked ? 1 : 0)}
          />
        {:else if p.type === 'color'}
          <input
            id={`ppf-${p.key}`}
            type="color"
            value={String(values[p.key] ?? p.defaultValue ?? '#ffffff')}
            {disabled}
            onchange={(e) => onchange(p.key, (e.currentTarget as HTMLInputElement).value)}
          />
        {:else if p.type === 'text'}
          <input
            id={`ppf-${p.key}`}
            type="text"
            class="ppf-text"
            value={String(values[p.key] ?? p.defaultValue ?? '')}
            maxlength={p.maxLength}
            placeholder={p.placeholderKey ? resolveLabel(p.placeholderKey, tr) : undefined}
            {disabled}
            oninput={(e) => onchange(p.key, (e.currentTarget as HTMLInputElement).value)}
          />
        {:else if p.type === 'asset' || p.type === 'clip' || p.type === 'track'}
          <Select
            options={refOptions(p)}
            value={String(values[p.key] ?? p.defaultValue ?? '')}
            {disabled}
            onchange={(v) => onchange(p.key, v)}
          />
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .ppf {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    align-items: center;
    gap: var(--sp-2) var(--sp-3);
  }
  .ppf-lbl {
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }
  .ppf-ctl {
    display: flex;
    align-items: center;
    min-width: 0;
  }
  .ppf-text {
    width: 100%;
    max-width: 240px;
    height: var(--control-h);
  }
</style>
