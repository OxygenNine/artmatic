<script lang="ts">
  /**
   * MultiInspector — 选中多条片段时的检查器。
   *
   * 只做两类事：
   *  1. **共同的基础属性**（可见 / 混合 / 适配 / 不透明度 / 位置 / 缩放 / 旋转）；
   *  2. **参数表完全一致的批量参数**（判据与表在 `ui/clip-params.ts`）。
   *
   * 所有写入都走 `store.updateClips`：一次手势 / 一次点击 = 一笔撤销。
   * 逐条 `updateClip` 的话，拖一下滑杆会在撤销栈里留下几十条记录。
   *
   * 值不同时**不假装相同**：数字行标 `≠`，下拉多一条「混合」选项，
   * 复选框按「全为真」显示。用户看到的第一眼就该知道这一行的值不是统一的。
   */
  import { appState } from '../app-state.svelte';
  import Button from '../controls/Button.svelte';
  import Checkbox from '../controls/Checkbox.svelte';
  import ColorField from '../controls/ColorField.svelte';
  import Field from '../controls/Field.svelte';
  import NumericField from '../controls/NumericField.svelte';
  import Select from '../controls/Select.svelte';
  import {
    BLEND_MODES,
    type AnyClip,
    type BlendMode,
  } from '../../core/schema';
  import { setBase } from '../clip-edit';
  import {
    allAudio,
    allSource,
    anyParamBearing,
    batchParamLabel,
    batchParamsOf,
    sameValue,
    sharedNumber,
    sharedString,
    type BatchParamDef,
  } from '../clip-params';
  import { resolveLabel } from '../../i18n/label';
  import { tr } from '../../i18n/index.svelte';
  import { themeById, resolveThemeColor } from '../../typography/theme';

  interface Entry {
    id: string;
    clip: AnyClip;
  }

  /** 克隆一份用于展示：store 里的片段是原地改的对象，模板读不到变化。 */
  const entries = $derived.by(() => {
    void appState.version;
    const out: Entry[] = [];
    for (const id of appState.selectedClipIds) {
      const f = appState.store.findClip(id);
      if (f) out.push({ id, clip: structuredClone(f.clip) as AnyClip });
    }
    return out;
  });
  const clips = $derived(entries.map((e) => e.clip));
  const ids = $derived(entries.map((e) => e.id));
  const sourceAll = $derived(allSource(clips));
  const audioAll = $derived(allAudio(clips));
  const params = $derived(batchParamsOf(clips));

  const inspectorTheme = $derived.by(() => {
    void appState.version;
    return themeById(appState.project.typographyTheme, appState.project.customThemes);
  });

  // 全部走 `$derived`：`tr()` 读的是 locale 这个 `$state`，普通 const 会把
  // 文案冻在组件创建那一刻（切语言后这几项不动）。
  const blendOptions = $derived(BLEND_MODES.map((m) => ({ value: m.id, label: tr(m.labelKey) })));
  const fitOptions = $derived([
    { value: 'contain', label: tr('insp.fitContain') },
    { value: 'cover', label: tr('insp.fitCover') },
    { value: 'stretch', label: tr('insp.fitStretch') },
  ]);

  const mixedLabel = $derived(tr('insp.multiMixed'));
  const mixedOption = $derived(tr('insp.mixedValue'));

  /** 字体候选：内置 + 本机字体 + 当前值（后者防止「选了个已被删掉的字体」时下拉空白）。 */
  const fontOptions = $derived.by(() => {
    const set = new Set<string>([...appState.fontFamilies, ...appState.localFontFamilies]);
    for (const c of clips) {
      if (c.kind === 'source' && c.source.type === 'subtitle') set.add(c.source.style.fontFamily);
    }
    return [...set].map((f) => ({ value: f, label: f }));
  });

  function writeAll(label: string, fn: (c: AnyClip) => void): void {
    appState.store.updateClips(ids, label, fn);
  }

  /* ------------------------------------------------------- 基础属性 */

  const hiddenMixed = $derived.by(() => {
    if (!clips.length) return false;
    const first = clips[0]!.hidden === true;
    return clips.some((c) => (c.hidden === true) !== first);
  });
  const allVisible = $derived(clips.length > 0 && clips.every((c) => c.hidden !== true));

  /** 像单选里那样「有一个可见就整组隐藏」，与 H 键的批量语义一致。 */
  function toggleVisible(v: boolean): void {
    appState.store.setClipsHidden(ids, !v);
  }

  const opacity = $derived(sharedNumber(clips, (c) => (c.kind === 'source' ? c.opacity : 0)));
  const posX = $derived(sharedNumber(clips, (c) => (c.kind === 'source' ? c.transform.x : 0)));
  const posY = $derived(sharedNumber(clips, (c) => (c.kind === 'source' ? c.transform.y : 0)));
  const scaleX = $derived(sharedNumber(clips, (c) => (c.kind === 'source' ? c.transform.sx : 0)));
  const scaleY = $derived(sharedNumber(clips, (c) => (c.kind === 'source' ? c.transform.sy : 0)));
  const rot = $derived(sharedNumber(clips, (c) => (c.kind === 'source' ? c.transform.rot : 0)));
  const blend = $derived(sharedString(clips, (c) => (c.kind === 'source' ? c.blend : 'normal')));
  const fit = $derived(sharedString(clips, (c) => (c.kind === 'source' ? c.fit : 'contain')));
  const gain = $derived(sharedNumber(clips, (c) => (c.kind === 'audio' ? (c.gainDb ?? 0) : 0)));

  function setBaseAll(key: 'opacity' | 'transform.x' | 'transform.y' | 'transform.sx' | 'transform.sy' | 'transform.rot', v: number): void {
    // 缩放联动与单选同一份偏好：两轴一起写（不碰曲线），并且是**一笔**撤销。
    const alsoY = key === 'transform.sx' && appState.scaleLinked ? 'transform.sy' : null;
    const alsoX = key === 'transform.sy' && appState.scaleLinked ? 'transform.sx' : null;
    writeAll(tr('insp.editParam'), (c) => {
      setBase(c, key, v);
      if (alsoY) setBase(c, alsoY, v);
      if (alsoX) setBase(c, alsoX, v);
    });
  }

  function setGainDb(v: number): void {
    const db = Math.min(12, Math.max(-60, Number.isFinite(v) ? v : 0));
    writeAll(tr('insp.audioGain'), (c) => {
      if (c.kind === 'audio') c.gainDb = db === 0 ? undefined : db;
    });
  }

  /* --------------------------------------------------------- 批量参数 */

  /** 某个参数在各片段上的值是否一致。 */
  function paramMixed(def: BatchParamDef): boolean {
    if (!clips.length) return false;
    const first = def.read(clips[0]!);
    return clips.some((c) => !sameValue(first, def.read(c)));
  }

  function paramValue(def: BatchParamDef): number | string {
    return clips.length ? def.read(clips[0]!) : 0;
  }

  function writeParam(def: BatchParamDef, value: number | string): void {
    writeAll(tr('insp.editParam'), (c) => def.write(c, value));
  }

  /** 下拉的候选项。混合时插一条「混合」（空值 = 不是一次写入）。 */
  function optionsOf(def: BatchParamDef): { value: string; label: string }[] {
    const base = (def.options ?? []).map((o) => ({ value: o.value, label: resolveLabel(o.labelKey, tr) }));
    return paramMixed(def) ? [{ value: '', label: mixedOption }, ...base] : base;
  }

  function onSelect(def: BatchParamDef, v: string): void {
    if (v === '') return;
    writeParam(def, v);
  }

  function onColor(def: BatchParamDef, v: string): void {
    writeParam(def, resolveThemeColor(v, inspectorTheme));
  }
</script>

{#snippet mixedHint()}
  <span class="mi-mixed" title={mixedLabel} aria-hidden="true" data-testid="mixed-mark">≠</span>
{/snippet}

<div class="mi" data-testid="inspector-multi">
  <h3>
    {tr('insp.multiTitle', { n: entries.length })}
  </h3>

  <Field label={tr('insp.visible')} hint={hiddenMixed ? mixedHint : undefined}>
    <Checkbox
      checked={allVisible}
      testid="multi-hidden"
      onchange={(v) => toggleVisible(v)}
    />
  </Field>

  {#if sourceAll}
    <div class="section" data-testid="multi-base">
      <div class="section-head"><span class="section-title">{tr('insp.multiBase')}</span></div>

      <Field label={tr('insp.blend')} hint={blend === null ? mixedHint : undefined}>
        <Select
          value={blend ?? ''}
          options={[...(blend === null ? [{ value: '', label: mixedOption }] : []), ...blendOptions]}
          testid="multi-blend"
          optionTestidPrefix="multi-blend-opt"
          onchange={(v) => {
            if (v) writeAll(tr('insp.changeBlend'), (c) => { if (c.kind === 'source') c.blend = v as BlendMode; });
          }}
        />
      </Field>
      <Field label={tr('insp.fit')} hint={fit === null ? mixedHint : undefined}>
        <Select
          value={fit ?? ''}
          options={[...(fit === null ? [{ value: '', label: mixedOption }] : []), ...fitOptions]}
          testid="multi-fit"
          optionTestidPrefix="multi-fit-opt"
          onchange={(v) => {
            if (v) writeAll(tr('insp.changeFit'), (c) => { if (c.kind === 'source') c.fit = v as 'contain' | 'cover' | 'stretch'; });
          }}
        />
      </Field>

      <NumericField
        label={tr('insp.opacity')}
        min={0}
        max={1}
        step={0.01}
        value={opacity ?? 0}
        mixed={opacity === null}
        mixedTip={mixedLabel}
        sliderTestid="multi-opacity"
        numberTestid="multi-opacity-num"
        oninput={(v) => setBaseAll('opacity', v)}
      />
      <NumericField
        label={tr('insp.posX')}
        min={0}
        max={1}
        step={0.005}
        value={posX ?? 0}
        mixed={posX === null}
        mixedTip={mixedLabel}
        sliderTestid="multi-pos-x"
        numberTestid="multi-pos-x-num"
        oninput={(v) => setBaseAll('transform.x', v)}
      />
      <NumericField
        label={tr('insp.posY')}
        min={0}
        max={1}
        step={0.005}
        value={posY ?? 0}
        mixed={posY === null}
        mixedTip={mixedLabel}
        sliderTestid="multi-pos-y"
        numberTestid="multi-pos-y-num"
        oninput={(v) => setBaseAll('transform.y', v)}
      />
      <NumericField
        label={tr('insp.scaleX')}
        min={0.05}
        max={4}
        step={0.01}
        value={scaleX ?? 0}
        mixed={scaleX === null}
        mixedTip={mixedLabel}
        sliderTestid="multi-scale-x"
        numberTestid="multi-scale-x-num"
        oninput={(v) => setBaseAll('transform.sx', v)}
      />
      <NumericField
        label={tr('insp.scaleY')}
        min={0.05}
        max={4}
        step={0.01}
        value={scaleY ?? 0}
        mixed={scaleY === null}
        mixedTip={mixedLabel}
        sliderTestid="multi-scale-y"
        numberTestid="multi-scale-y-num"
        oninput={(v) => setBaseAll('transform.sy', v)}
      />
      <NumericField
        label={tr('insp.rotate')}
        min={-3.1416}
        max={3.1416}
        step={0.01}
        value={rot ?? 0}
        mixed={rot === null}
        mixedTip={mixedLabel}
        sliderTestid="multi-rot"
        numberTestid="multi-rot-num"
        oninput={(v) => setBaseAll('transform.rot', v)}
      />
    </div>
  {/if}

  {#if audioAll}
    <NumericField
      label={tr('insp.audioGain')}
      min={-60}
      max={12}
      step={0.5}
      value={gain ?? 0}
      mixed={gain === null}
      mixedTip={mixedLabel}
      sliderTestid="multi-gain"
      numberTestid="multi-gain-num"
      oninput={(v) => setGainDb(v)}
    />
  {/if}

  {#if params}
    <div class="section" data-testid="multi-params">
      <div class="section-head"><span class="section-title">{tr('insp.multiParams')}</span></div>
      {#each params as def (def.id)}
        {@const mixed = paramMixed(def)}
        {@const testKey = def.id.split(':')[0]}
        {#if def.type === 'range'}
          <NumericField
            label={batchParamLabel(def, tr)}
            tipText={def.id.startsWith('sub.size') ? tr('sub.sizeTip') : undefined}
            min={def.min ?? 0}
            max={def.max ?? 1}
            step={def.step ?? 0.01}
            value={Number(paramValue(def))}
            mixed={mixed}
            mixedTip={mixedLabel}
            sliderTestid={`multi-param-${testKey}`}
            numberTestid={`multi-param-num-${testKey}`}
            oninput={(v) => writeParam(def, v)}
          />
        {:else if def.type === 'select' || def.type === 'font'}
          <Field label={batchParamLabel(def, tr)} hint={mixed ? mixedHint : undefined}>
            <Select
              value={mixed ? '' : String(paramValue(def))}
              options={def.type === 'font'
                ? [...(mixed ? [{ value: '', label: mixedOption }] : []), ...fontOptions]
                : optionsOf(def)}
              testid={`multi-param-${testKey}`}
              optionTestidPrefix={`multi-param-opt-${testKey}`}
              onchange={(v) => onSelect(def, v)}
            />
          </Field>
        {:else if def.type === 'color'}
          <Field label={batchParamLabel(def, tr)} hint={mixed ? mixedHint : undefined}>
            <ColorField
              label={batchParamLabel(def, tr)}
              value={String(paramValue(def))}
              theme={inspectorTheme}
              testid={`multi-param-${testKey}`}
              onchange={(v) => onColor(def, v)}
            />
          </Field>
        {:else}
          <Field label={batchParamLabel(def, tr)} hint={mixed ? mixedHint : undefined}>
            <Checkbox
              checked={Number(paramValue(def)) !== 0}
              testid={`multi-param-${testKey}`}
              onchange={(v) => writeParam(def, v ? 1 : 0)}
            />
          </Field>
        {/if}
      {/each}
    </div>
  {:else if anyParamBearing(clips)}
    <p class="note" data-testid="multi-params-mismatch">{tr('insp.multiNoParams')}</p>
  {/if}

  <div class="mi-actions">
    <Button
      label={tr('insp.multiDelete', { n: entries.length })}
      icon="trash"
      variant="danger"
      testid="multi-delete"
      onclick={() => appState.removeClips(ids)}
    />
  </div>
</div>

<style>
  .mi {
    padding: var(--sp-3) var(--sp-4);
  }
  h3 {
    margin: 0 0 var(--sp-3);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .section {
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--border);
  }
  .section-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .section-title {
    flex: 1;
    min-width: 0;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .note {
    color: var(--text-muted);
    font-size: var(--fs-sm);
    margin: var(--sp-3) 0 var(--sp-2);
  }
  /* 「值不同」的标记：一个字符，配 tooltip。多写一句「选中项的值不同」会
     在每一行重复一遍，而它只需要被看见一次。 */
  .mi-mixed {
    margin-left: var(--sp-1);
    color: var(--warning);
    font-size: var(--fs-xs);
    line-height: 1;
    cursor: help;
  }
  .mi-actions {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
  }
</style>
