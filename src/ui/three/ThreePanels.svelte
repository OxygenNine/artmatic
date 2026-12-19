<script lang="ts">
  /**
   * ThreePanels — 操控页左列：按 `group` 分组的可调项。
   *
   * 参数表来自代码里的 `params()`；这里只是它的投影与写入入口。
   * 被曲线 / 调制器驱动的 range 显示求值后的实际值并禁用滑杆（左下覆盖层的
   * 拖拽同样拒绝）；非驱动的 range 一次拖动是一笔撤销（beginTx → touch → endTx）。
   */
  import { onDestroy } from 'svelte';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { resolveLabel } from '../../i18n/label';
  import { modTable } from '../../core/modulation';
  import type { AnyClip } from '../../core/schema';
  import {
    coerceThreeValue,
    THREE_PARAM_VALUE_MAX,
    type ThreeParamDef,
  } from '../../three/code';
  import { groupThreeParams } from '../../three/controls';
  import { resolveThreeCode } from '../../three/ref';
  import { buildThreeView } from './three-view';
  import IconButton from '../controls/IconButton.svelte';
  import Button from '../controls/Button.svelte';
  import Field from '../controls/Field.svelte';
  import Slider from '../controls/Slider.svelte';
  import NumberInput from '../controls/NumberInput.svelte';
  import Select from '../controls/Select.svelte';
  import Checkbox from '../controls/Checkbox.svelte';
  import TextField from '../controls/TextField.svelte';
  import AssetField from '../controls/AssetField.svelte';
  import ColorField from '../ProjectColorField.svelte';
  import { appPatternSource } from '../pattern/pattern-import';

  interface Props {
    clipId: string;
  }
  const { clipId }: Props = $props();

  const patternAssets = appPatternSource();

  const view = $derived.by(() => {
    void appState.version;
    void appState.pluginRevision;
    const found = appState.store.findClip(clipId);
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'three') return null;
    const clip = found.clip;
    const src = found.clip.source;
    const code = resolveThreeCode(src, (r) => appState.plugins.threeCode(r.plugin, r.name));
    const project = appState.store.project;
    return buildThreeView({
      clip,
      code,
      rctx: {
        grid: project.beatGrid,
        fps: project.fps,
        seed: project.seed,
        clipStart: clip.start,
        mods: modTable(project.modulators),
        music: (t: number) => appState.audio.musicAt(t),
      },
      t: appState.playT,
    });
  });

  const visibleDefs = $derived(
    view ? view.defs.filter((p) => !p.visibleWhen || p.visibleWhen(view.values)) : [],
  );
  const groups = $derived(groupThreeParams(visibleDefs));

  function writeParam(key: string, value: number | string): void {
    appState.store.updateClip(clipId, tr('insp.editParam'), (draft: AnyClip) => {
      if (draft.kind === 'source' && draft.source.type === 'three') {
        draft.source.params = { ...(draft.source.params ?? {}), [key]: value };
      }
    });
  }

  /* ------------------------------------------------------- 滑杆拖动事务 */

  let gestureActive = $state(false);

  function liveNumber(p: ThreeParamDef, v: number): void {
    if (!view) return;
    if (!gestureActive) {
      appState.store.beginTx();
      gestureActive = true;
      appState.registerGestureCancel(cancelGesture);
    }
    const found = appState.store.findClip(clipId);
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'three') return;
    const next = coerceThreeValue(p, v);
    found.clip.source.params = { ...(found.clip.source.params ?? {}), [p.key]: next };
    appState.store.touch();
  }

  function endGesture(): void {
    if (!gestureActive) return;
    gestureActive = false;
    appState.registerGestureCancel(null);
    appState.store.endTx(tr('insp.editParam'));
  }

  function cancelGesture(): void {
    if (!gestureActive) return;
    gestureActive = false;
    appState.registerGestureCancel(null);
    appState.store.cancelTx();
  }

  function commitNumber(p: ThreeParamDef, v: number): void {
    if (gestureActive) {
      liveNumber(p, v);
      endGesture();
      return;
    }
    writeParam(p.key, coerceThreeValue(p, v));
  }

  onDestroy(() => {
    if (gestureActive) cancelGesture();
  });
</script>

<aside class="tp-panels" data-testid="three-panels">
  <header class="tp-head">
    <span class="tp-title">{tr('three.title')}</span>
    <IconButton
      icon="arrow-left"
      label={tr('three.back')}
      size="sm"
      testid="three-back"
      onclick={() => appState.closeThreeEditor()}
    />
  </header>

  <div class="tp-scroll">
    {#if view}
      {#if view.defs.length === 0 && view.controls.length === 0}
        <div class="tp-empty" data-testid="three-empty">
          <p class="tp-empty-title">{tr('three.empty')}</p>
          <div class="tp-empty-actions">
            <Button
              label={tr('three.viewSource')}
              icon="file-code"
              variant="outline"
              testid="three-empty-source"
              onclick={() => appState.setAgentOpen(false)}
            />
            <Button
              label={tr('three.askAgent')}
              icon="bot"
              variant="outline"
              testid="three-empty-agent"
              onclick={() => appState.setAgentOpen(true)}
            />
          </div>
        </div>
      {:else}
        {#each groups as g (g.id)}
          <section class="tp-group" data-testid={`three-group-${g.id || 'default'}`}>
            {#if groups.length > 1 || g.id !== ''}
              <div class="tp-group-head" data-testid={`three-group-head-${g.id || 'default'}`}>
                {g.id || tr('three.group.default')}
              </div>
            {/if}
            <div class="tp-group-body">
              {#each g.params as p (p.key)}
                {@const base = view.source.params?.[p.key] ?? p.defaultValue}
                {@const label = resolveLabel(p.label, tr)}
                <div
                  class="tp-row"
                  data-testid={`three-param-row-${p.key}`}
                  data-driven={view.driven.has(p.key) ? 'true' : undefined}
                >
                  {#if p.type === 'range'}
                    {#if view.driven.has(p.key)}
                      <Field label={label} tipText={tr('three.autoDrivenTip')}>
                        <Slider
                          min={p.min ?? 0}
                          max={p.max ?? 1}
                          step={p.step ?? 0.01}
                          value={Number(view.values[p.key] ?? p.defaultValue)}
                          ariaLabel={label}
                          disabled
                          testid={`three-param-slider-${p.key}`}
                          oninput={() => {}}
                        />
                        <NumberInput
                          value={Number(view.values[p.key] ?? p.defaultValue)}
                          min={p.min ?? 0}
                          max={p.max ?? 1}
                          step={p.step ?? 0.01}
                          width={58}
                          ariaLabel={tr('ctl.valueAria', { label })}
                          disabled
                          testid={`three-param-${p.key}`}
                          onchange={() => {}}
                        />
                        {#snippet trailing()}
                          <span
                            class="tp-auto"
                            data-testid={`three-param-driven-${p.key}`}
                            data-driven="true"
                            title={tr('three.autoDrivenTip')}
                          >
                            {tr('three.autoDriven')}
                          </span>
                        {/snippet}
                      </Field>
                    {:else}
                      <Field {label} tipText={p.rebuild ? tr('insp.bakedParamTip', { label }) : undefined}>
                        <Slider
                          min={p.min ?? 0}
                          max={p.max ?? 1}
                          step={p.step ?? 0.01}
                          value={Number(base)}
                          ariaLabel={label}
                          testid={`three-param-slider-${p.key}`}
                          oninput={(v) => liveNumber(p, v)}
                          onchange={(v) => commitNumber(p, v)}
                        />
                        <NumberInput
                          value={Number(base)}
                          min={p.min ?? 0}
                          max={p.max ?? 1}
                          step={p.step ?? 0.01}
                          width={58}
                          ariaLabel={tr('ctl.valueAria', { label })}
                          testid={`three-param-${p.key}`}
                          oninput={(v) => liveNumber(p, v)}
                          onchange={(v) => commitNumber(p, v)}
                          onliveend={() => endGesture()}
                        />
                      </Field>
                    {/if}
                  {:else if p.type === 'select'}
                    <Field {label}>
                      <Select
                        value={String(base)}
                        options={(p.options ?? []).map((o) => ({ value: o.value, label: resolveLabel(o.label, tr) }))}
                        testid={`three-param-${p.key}`}
                        optionTestidPrefix={`three-param-${p.key}-opt`}
                        onchange={(v) => writeParam(p.key, coerceThreeValue(p, v))}
                      />
                    </Field>
                  {:else if p.type === 'checkbox'}
                    <Field {label}>
                      <Checkbox
                        checked={Number(base) !== 0}
                        testid={`three-param-${p.key}`}
                        onchange={(v) => writeParam(p.key, v ? 1 : 0)}
                      />
                    </Field>
                  {:else if p.type === 'color'}
                    <Field {label}>
                      <ColorField
                        clipId={clipId}
                        label={label}
                        value={String(base)}
                        testid={`three-param-${p.key}`}
                        onchange={(v) => writeParam(p.key, coerceThreeValue(p, v))}
                      />
                    </Field>
                  {:else if p.type === 'asset'}
                    <AssetField
                      label={label}
                      value={String(base)}
                      items={() => patternAssets.list()}
                      testid={`three-param-${p.key}`}
                      onchange={(v) => writeParam(p.key, coerceThreeValue(p, v))}
                    />
                  {:else if p.type === 'text'}
                    <Field {label}>
                      <TextField
                        value={String(base)}
                        ariaLabel={label}
                        maxLength={THREE_PARAM_VALUE_MAX}
                        testid={`three-param-${p.key}`}
                        onchange={(v) => writeParam(p.key, coerceThreeValue(p, v))}
                      />
                    </Field>
                  {/if}
                </div>
              {/each}
            </div>
          </section>
        {/each}
        {#if view.defs.length > 0 && view.controls.length === 0}
          <p class="tp-hint" data-testid="three-controls-empty">{tr('three.controls.empty')}</p>
        {/if}
      {/if}
    {/if}
  </div>
</aside>

<style>
  .tp-panels {
    grid-column: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    background: var(--surface-1);
    border-right: 1px solid var(--border);
  }
  .tp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
  }
  .tp-title {
    font-size: var(--fs-md);
    font-weight: 600;
    color: var(--text);
  }
  .tp-scroll {
    flex: 1 1 auto;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .tp-group {
    border-bottom: 1px solid var(--border);
  }
  .tp-group-head {
    padding: var(--sp-2) var(--sp-3) var(--sp-1);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }
  .tp-group-body {
    padding: var(--sp-1) var(--sp-3) var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tp-row {
    min-width: 0;
  }
  .tp-auto {
    flex: 0 0 auto;
    padding: 1px 5px;
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: 1.4;
    white-space: nowrap;
  }
  .tp-hint {
    margin: 0;
    padding: var(--sp-3);
    color: var(--text-dim);
    font-size: var(--fs-sm);
  }
  .tp-empty {
    padding: var(--sp-4) var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .tp-empty-title {
    margin: 0;
    color: var(--text-dim);
    font-size: var(--fs-sm);
  }
  .tp-empty-actions {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
  }
</style>
