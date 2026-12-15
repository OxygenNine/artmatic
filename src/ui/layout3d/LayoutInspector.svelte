<script lang="ts">
  /**
   * LayoutInspector — 右列检查器。
   *
   * 三种形态，互斥：
   *  - 场景 / 摄像机（特殊行）：整场的天空与光照、相机的位置角度。
   *  - 单选元素：变换 + 材质 + 形状参数（参数表来自 `primitives.ts` 的目录）。
   *  - 多选：**只同步材质**（变换在视口里用手柄改），加上组合 / 布尔入口。
   *
   * 参数行由目录驱动，所以新增一个形状只需要在 `primitives.ts` 里加一条 ——
   * 这里不用改。滑杆的 `oninput` 写实时值、`onchange` 收手势（一次拖动 = 一笔撤销）。
   */
  import { tr } from '../../i18n/index.svelte';
  import type { MessageKey } from '../../i18n/locales';
  import NumberInput from '../controls/NumberInput.svelte';
  import ColorField from '../ProjectColorField.svelte';
  import Checkbox from '../controls/Checkbox.svelte';
  import TextField from '../controls/TextField.svelte';
  import Select from '../controls/Select.svelte';
  import Slider from '../controls/Slider.svelte';
  import { layoutUi } from './layout-state.svelte';
  import { appState } from '../app-state.svelte';
  import { shapeDef, mergeShapeParams } from '../../layout3d/primitives';
  import { genDef, mergeGenParams } from '../../layout3d/generators';
  import { LIGHT_LABEL_KEYS, LIGHT_TYPES, cloneNodesForView } from '../../layout3d/document';
  import Icon from '../Icon.svelte';
  import type { IconName } from '../icons';
  import type { Vec3 } from '../../layout3d/math';
  import type { LayoutBoolOp, LayoutLightType } from '../../layout3d/document';

  interface Props {
    stats: { meshes: number; triangles: number; generatorsClipped: number };
  }
  const { stats }: Props = $props();

  /*
   * 都拷一份：store 原地改，引用不变 ⇒ `$derived` 认为「没变」⇒ 面板不动。
   * 与 `Inspector.svelte` 里 `structuredClone(f.clip)` 是同一条理由（那边拷整条片段）。
   */
  const doc = $derived.by(() => {
    void appState.version;
    const d = layoutUi.doc;
    if (!d) return null;
    return {
      ...d,
      scene: { ...d.scene, sun: { ...d.scene.sun } },
      camera: { ...d.camera, pos: [...d.camera.pos] as [number, number, number], target: [...d.camera.target] as [number, number, number] },
    };
  });
  const selected = $derived.by(() => {
    void appState.version;
    return cloneNodesForView(layoutUi.selectedNodes);
  });
  const single = $derived(selected.length === 1 ? selected[0]! : null);

  const TRANSFORM_ROWS: { field: 'pos' | 'rot' | 'scl'; label: MessageKey; step: number }[] = [
    { field: 'pos', label: 'l3d.insp.position', step: 0.05 },
    { field: 'rot', label: 'l3d.insp.rotation', step: 1 },
    { field: 'scl', label: 'l3d.insp.scale', step: 0.02 },
  ];

  const BOOL_LABEL: Record<LayoutBoolOp, MessageKey> = {
    union: 'l3d.bool.union',
    subtract: 'l3d.bool.subtract',
    intersect: 'l3d.bool.intersect',
    xor: 'l3d.bool.xor',
  };

  /**
   * 缩放三轴联动（与检查器里片段缩放的「链接」同一个意思）。
   *
   * 联动时**保持比例**：改 X 只按 X 的变化倍率带动 Y/Z，而不是把三轴都写成
   * 新值 —— 后者会把一个 2×1×1 的长条一次性压成方的，且撤销也救不回本来形状。
   */
  let scaleLinked = $state(true);

  function setVec(field: 'pos' | 'rot' | 'scl', axis: number, value: number): void {
    const n = single;
    if (!n) return;
    const next = [...n.transform[field]] as Vec3;
    const prev = next[axis]!;
    next[axis] = value;
    if (field === 'scl' && scaleLinked && Math.abs(prev) > 1e-6) {
      const k = value / prev;
      for (let i = 0; i < 3; i++) if (i !== axis) next[i] = next[i]! * k;
    }
    layoutUi.setTransform(n.id, { [field]: next });
  }

  const shapeParams = $derived.by(() => {
    const n = single;
    if (!n || n.kind !== 'shape') return null;
    const def = shapeDef(n.shape.type);
    return def ? { def, values: mergeShapeParams(n.shape.type, n.shape.params) } : null;
  });

  /** 选中的是生成器时，参数表来自生成器目录（与形状目录同一套控件）。 */
  const genParams = $derived.by(() => {
    const n = single;
    if (!n || n.kind !== 'gen') return null;
    const def = genDef(n.gen.type);
    return def ? { def, values: mergeGenParams(n.gen.type, n.gen.params) } : null;
  });

  const GEN_ICON: Record<string, IconName> = {
    array: 'layout-grid',
    twist: 'wand-sparkles',
    frame: 'square-dashed',
  };

  /** 多选时用来取「当前的共同值」：没有共同值时退回第一个可选节点的值。 */
  const firstSolid = $derived(selected.find((n) => n.kind !== 'group' && n.kind !== 'gen' && n.kind !== 'light') ?? null);

  /** 网格编辑：选中面才能挤出 / 删除。 */
  const meshSel = $derived.by(() => {
    void appState.version;
    const n = single;
    const sel = layoutUi.meshSel;
    return n && sel && n.kind === 'mesh' && sel.nodeId === n.id ? sel : null;
  });
  let extrudeDistance = $state(0.2);

  /** 材质面板的行：单选用它自己的，多选用第一个有材质的元素。 */
  const materialTarget = $derived.by(() => {
    if (single && single.kind !== 'group' && single.kind !== 'gen' && single.kind !== 'light') return single;
    return firstSolid ?? null;
  });

  function materialOf(
    n: { kind: string; material?: { color: string; opacity: number; metalness: number; roughness: number; emissive: string; emissiveIntensity: number } } | null,
  ): { color: string; opacity: number; metalness: number; roughness: number; emissive: string; emissiveIntensity: number } {
    return n?.material ?? {
      color: '#ced3dc',
      opacity: 1,
      metalness: 0.05,
      roughness: 0.55,
      emissive: '#000000',
      emissiveIntensity: 1,
    };
  }
</script>

<aside class="insp" aria-label={tr('l3d.panel.inspector')} data-testid="l3d-inspector">
  {#if layoutUi.special === 'scene' && doc}
    <h3>{tr('l3d.node.scene')}</h3>
    <div class="row">
      <span class="k">{tr('l3d.insp.sky')}</span>
      <ColorField clipId={layoutUi.clipId ?? undefined} value={doc.scene.sky} label={tr('l3d.insp.sky')} onchange={(v) => layoutUi.setScene({ sky: v })} />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.transparent')}</span>
      <Checkbox
        checked={doc.scene.transparent === true}
        ariaLabel={tr('l3d.insp.transparent')}
        testid="l3d-transparent"
        onchange={(v) => layoutUi.setTransparent(v)}
      />
    </div>

    <h4>{tr('l3d.insp.sceneLight')}</h4>
    <div class="row">
      <span class="k">{tr('l3d.insp.sunAzimuth')}</span>
      <NumberInput
        value={doc.scene.sun.az}
        min={-180}
        max={180}
        step={1}
        fluid
        ariaLabel={tr('l3d.insp.sunAzimuth')}
        onchange={(v) => layoutUi.setSun({ az: v })}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.sunElevation')}</span>
      <NumberInput
        value={doc.scene.sun.elev}
        min={-90}
        max={90}
        step={1}
        fluid
        ariaLabel={tr('l3d.insp.sunElevation')}
        onchange={(v) => layoutUi.setSun({ elev: v })}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.sunIntensity')}</span>
      <Slider
        value={doc.scene.sun.intensity}
        min={0}
        max={10}
        step={0.05}
        ariaLabel={tr('l3d.insp.sunIntensity')}
        oninput={(v) => layoutUi.setSun({ intensity: v }, true)}
        onchange={() => layoutUi.endLive('l3d.insp.sunIntensity')}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.sunColor')}</span>
      <ColorField
        clipId={layoutUi.clipId ?? undefined}
        value={doc.scene.sun.color}
        label={tr('l3d.insp.sunColor')}
        onchange={(v) => layoutUi.setSun({ color: v })}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.ambient')}</span>
      <Slider
        value={doc.scene.ambient}
        min={0}
        max={3}
        step={0.02}
        ariaLabel={tr('l3d.insp.ambient')}
        oninput={(v) => layoutUi.setScene({ ambient: v }, true)}
        onchange={() => layoutUi.endLive('l3d.insp.sceneLight')}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.ambientColor')}</span>
      <ColorField
        clipId={layoutUi.clipId ?? undefined}
        value={doc.scene.ambientColor}
        label={tr('l3d.insp.ambientColor')}
        onchange={(v) => layoutUi.setScene({ ambientColor: v })}
      />
    </div>
  {:else if layoutUi.special === 'camera' && doc}
    <h3>{tr('l3d.node.camera')}</h3>
    {#each [{ field: 'pos' as const, label: 'l3d.insp.position' as MessageKey }, { field: 'target' as const, label: 'l3d.insp.target' as MessageKey }] as row (row.field)}
      <h4>{tr(row.label)}</h4>
      <div class="vec">
        {#each [0, 1, 2] as axis (axis)}
          <NumberInput
            value={doc.camera[row.field][axis]}
            min={-1000}
            max={1000}
            step={0.05}
            fluid
            ariaLabel={`${tr(row.label)} ${'XYZ'[axis]}`}
            onchange={(v) => {
              const next = [...doc.camera[row.field]] as Vec3;
              next[axis] = v;
              layoutUi.setCamera({ [row.field]: next });
            }}
          />
        {/each}
      </div>
    {/each}
    <div class="row">
      <span class="k">{tr('l3d.insp.fov')}</span>
      <Slider
        value={doc.camera.fov}
        min={1}
        max={160}
        step={1}
        disabled={doc.camera.ortho}
        ariaLabel={tr('l3d.insp.fov')}
        oninput={(v) => layoutUi.setCamera({ fov: v }, true)}
        onchange={() => layoutUi.endLive('l3d.insp.camera')}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.roll')}</span>
      <Slider
        value={doc.camera.roll}
        min={-180}
        max={180}
        step={1}
        ariaLabel={tr('l3d.insp.roll')}
        oninput={(v) => layoutUi.setCamera({ roll: v }, true)}
        onchange={() => layoutUi.endLive('l3d.insp.camera')}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.ortho')}</span>
      <Checkbox
        checked={doc.camera.ortho}
        ariaLabel={tr('l3d.insp.ortho')}
        testid="l3d-ortho-check"
        onchange={(v) => layoutUi.setCamera({ ortho: v })}
      />
    </div>
    {#if doc.camera.ortho}
      <div class="row">
        <span class="k">{tr('l3d.insp.orthoHeight')}</span>
        <NumberInput
          value={doc.camera.orthoHeight}
          min={0.05}
          max={2000}
          step={0.1}
          fluid
          ariaLabel={tr('l3d.insp.orthoHeight')}
          onchange={(v) => layoutUi.setCamera({ orthoHeight: v })}
        />
      </div>
    {/if}
  {:else if single && single.kind === 'gen' && doc}
    {@const genId = single.id}
    <h3>{single.name}</h3>
    <p class="meta">{genParams ? tr(genParams.def.labelKey) : ''}</p>
    {#if genParams}
      {#each genParams.def.params as p (p.key)}
        <div class="row">
          <span class="k">{tr(p.labelKey)}</span>
          {#if p.kind === 'select'}
            <Select
              value={String(genParams.values[p.key] ?? p.default)}
              options={(p.options ?? []).map((o) => ({ value: o.value, label: tr(o.labelKey) }))}
              ariaLabel={tr(p.labelKey)}
              onchange={(v) => layoutUi.setGenParam(genId, p.key, v)}
            />
          {:else if p.kind === 'int'}
            <NumberInput
              value={Number(genParams.values[p.key] ?? 0)}
              min={p.min ?? 0}
              max={p.max ?? 100}
              step={1}
              fluid
              ariaLabel={tr(p.labelKey)}
              onchange={(v) => layoutUi.setGenParam(genId, p.key, Math.round(v))}
            />
          {:else}
            <NumberInput
              value={Number(genParams.values[p.key] ?? 0)}
              min={p.min ?? 0}
              max={p.max ?? 10}
              step={p.step ?? 0.01}
              fluid
              ariaLabel={tr(p.labelKey)}
              oninput={(v) => layoutUi.setGenParam(genId, p.key, v, true)}
              onchange={(v) => {
                layoutUi.setGenParam(genId, p.key, v, true);
                layoutUi.endLive('l3d.gen.params');
              }}
              onliveend={() => layoutUi.endLive('l3d.gen.params')}
            />
          {/if}
        </div>
      {/each}
    {/if}
    <button class="act" onclick={() => layoutUi.remove([genId])}>{tr('l3d.gen.remove')}</button>
  {:else if single && doc}
    <h3>{single.name}</h3>
    <TextField
      value={single.name}
      ariaLabel={tr('l3d.insp.name')}
      maxLength={64}
      testid="l3d-name"
      onchange={(v) => layoutUi.rename(single.id, v)}
    />

    <h4>{tr('l3d.insp.transform')}</h4>
    {#each TRANSFORM_ROWS as row (row.field)}
      <div class="vec-line">
        <div class="vec">
          {#each [0, 1, 2] as axis (axis)}
            <NumberInput
              value={single.transform[row.field][axis]}
              min={-1000}
              max={1000}
              step={row.step}
              fluid
              ariaLabel={`${tr(row.label)} ${'XYZ'[axis]}`}
              onchange={(v) => setVec(row.field, axis, v)}
            />
          {/each}
        </div>
        {#if row.field === 'scl'}
          <button
            class="link"
            class:on={scaleLinked}
            aria-pressed={scaleLinked}
            aria-label={tr('l3d.insp.linkScale')}
            title={tr('l3d.insp.linkScale')}
            data-testid="l3d-scale-link"
            onclick={() => (scaleLinked = !scaleLinked)}
          >
            <Icon name={scaleLinked ? 'link' : 'unlink'} size={12} />
          </button>
        {/if}
      </div>
    {/each}

    {#if single.kind === 'group'}
      <h4>{tr('l3d.insp.children')}</h4>
      <p class="meta">{single.children.length}</p>
      <button class="act" onclick={() => layoutUi.ungroup(single.id)}>{tr('l3d.menu.ungroup')}</button>
    {:else if single.kind === 'light'}
      <h4>{tr('l3d.insp.light')}</h4>
      <div class="row">
        <span class="k">{tr('l3d.insp.lightType')}</span>
        <Select
          value={single.light.type}
          options={LIGHT_TYPES.map((t) => ({ value: t, label: tr(LIGHT_LABEL_KEYS[t]) }))}
          ariaLabel={tr('l3d.insp.lightType')}
          onchange={(v) => layoutUi.setLight(single.id, { type: v as LayoutLightType })}
        />
      </div>
      <div class="row">
        <span class="k">{tr('l3d.insp.color')}</span>
        <ColorField
        clipId={layoutUi.clipId ?? undefined}
          value={single.light.color}
          label={tr('l3d.insp.color')}
          onchange={(v) => layoutUi.setLight(single.id, { color: v })}
        />
      </div>
      <div class="row">
        <span class="k">{tr('l3d.insp.lightIntensity')}</span>
        <Slider
          value={single.light.intensity}
          min={0}
          max={40}
          step={0.1}
          ariaLabel={tr('l3d.insp.lightIntensity')}
          oninput={(v) => layoutUi.setLight(single.id, { intensity: v }, true)}
          onchange={() => layoutUi.endLive('l3d.insp.light')}
        />
      </div>
      {#if single.light.type !== 'directional'}
        <div class="row">
          <span class="k">{tr('l3d.insp.lightDistance')}</span>
          <Slider
            value={single.light.distance}
            min={0}
            max={60}
            step={0.5}
            ariaLabel={tr('l3d.insp.lightDistance')}
            oninput={(v) => layoutUi.setLight(single.id, { distance: v }, true)}
            onchange={() => layoutUi.endLive('l3d.insp.light')}
          />
        </div>
        <div class="row">
          <span class="k">{tr('l3d.insp.lightDecay')}</span>
          <Slider
            value={single.light.decay}
            min={0}
            max={4}
            step={0.05}
            ariaLabel={tr('l3d.insp.lightDecay')}
            oninput={(v) => layoutUi.setLight(single.id, { decay: v }, true)}
            onchange={() => layoutUi.endLive('l3d.insp.light')}
          />
        </div>
      {/if}
      {#if single.light.type === 'spot'}
        <div class="row">
          <span class="k">{tr('l3d.insp.lightAngle')}</span>
          <Slider
            value={single.light.angle}
            min={1}
            max={89}
            step={1}
            ariaLabel={tr('l3d.insp.lightAngle')}
            oninput={(v) => layoutUi.setLight(single.id, { angle: v }, true)}
            onchange={() => layoutUi.endLive('l3d.insp.light')}
          />
        </div>
        <div class="row">
          <span class="k">{tr('l3d.insp.lightPenumbra')}</span>
          <Slider
            value={single.light.penumbra}
            min={0}
            max={1}
            step={0.01}
            ariaLabel={tr('l3d.insp.lightPenumbra')}
            oninput={(v) => layoutUi.setLight(single.id, { penumbra: v }, true)}
            onchange={() => layoutUi.endLive('l3d.insp.light')}
          />
        </div>
      {/if}
      {#if single.light.type !== 'point'}
        <p class="meta">{tr('l3d.insp.lightAim')}</p>
      {/if}
    {:else if single.kind !== 'gen'}
      <h4>{tr('l3d.insp.material')}</h4>
      <div class="row">
        <span class="k">{tr('l3d.insp.color')}</span>
        <ColorField
        clipId={layoutUi.clipId ?? undefined}
          value={single.material.color}
          label={tr('l3d.insp.color')}
          onchange={(v) => layoutUi.setMaterial([single.id], { color: v })}
        />
      </div>
      {#each [{ key: 'opacity' as const, label: 'l3d.insp.opacity' as MessageKey }, { key: 'metalness' as const, label: 'l3d.insp.metalness' as MessageKey }, { key: 'roughness' as const, label: 'l3d.insp.roughness' as MessageKey }] as m (m.key)}
        <div class="row">
          <span class="k">{tr(m.label)}</span>
          <Slider
            value={single.material[m.key]}
            min={0}
            max={1}
            step={0.01}
            ariaLabel={tr(m.label)}
            oninput={(v) => layoutUi.setMaterial([single.id], { [m.key]: v }, true)}
            onchange={() => layoutUi.endLive('l3d.insp.material')}
          />
        </div>
      {/each}
      <div class="row">
        <span class="k">{tr('l3d.insp.emissive')}</span>
        <ColorField
        clipId={layoutUi.clipId ?? undefined}
          value={single.material.emissive}
          label={tr('l3d.insp.emissive')}
          onchange={(v) => layoutUi.setMaterial([single.id], { emissive: v })}
        />
      </div>
      <div class="row">
        <span class="k">{tr('l3d.insp.emissiveIntensity')}</span>
        <Slider
          value={single.material.emissiveIntensity}
          min={0}
          max={8}
          step={0.01}
          ariaLabel={tr('l3d.insp.emissiveIntensity')}
          oninput={(v) => layoutUi.setMaterial([single.id], { emissiveIntensity: v }, true)}
          onchange={() => layoutUi.endLive('l3d.insp.material')}
        />
      </div>
    {/if}

    {#if single.kind === 'bool'}
      <h4>{tr('l3d.tool.boolean')}</h4>
      <p class="meta">{tr(BOOL_LABEL[single.op])} · {single.children.length}</p>
      <button class="act" onclick={() => layoutUi.ungroup(single.id)}>{tr('l3d.menu.ungroup')}</button>
    {/if}

    {#if shapeParams}
      <h4>{tr('l3d.insp.shape')}</h4>
      <p class="meta">{tr(shapeParams.def.labelKey)}</p>
      {#each shapeParams.def.params as p (p.key)}
        <div class="row">
          <span class="k">{tr(p.labelKey)}</span>
          {#if p.kind === 'select'}
            <Select
              value={String(shapeParams.values[p.key] ?? p.default)}
              options={(p.options ?? []).map((o) => ({ value: o.value, label: tr(o.labelKey) }))}
              ariaLabel={tr(p.labelKey)}
              onchange={(v) => layoutUi.setShapeParam(single.id, p.key, v)}
            />
          {:else if p.kind === 'int'}
            <NumberInput
              value={Number(shapeParams.values[p.key] ?? 0)}
              min={p.min ?? 0}
              max={p.max ?? 100}
              step={1}
              fluid
              ariaLabel={tr(p.labelKey)}
              onchange={(v) => layoutUi.setShapeParam(single.id, p.key, Math.round(v))}
            />
          {:else}
            <NumberInput
              value={Number(shapeParams.values[p.key] ?? 0)}
              min={p.min ?? 0}
              max={p.max ?? 10}
              step={p.step ?? 0.01}
              fluid
              ariaLabel={tr(p.labelKey)}
              oninput={(v) => layoutUi.setShapeParam(single.id, p.key, v, true)}
              onchange={(v) => {
                layoutUi.setShapeParam(single.id, p.key, v, true);
                layoutUi.endLive('l3d.insp.shape');
              }}
              onliveend={() => layoutUi.endLive('l3d.insp.shape')}
            />
          {/if}
        </div>
      {/each}
      {#if single.kind === 'shape' && (single.shape.type === 'extrude' || single.shape.type === 'text3d')}
        <h4>{tr('l3d.insp.path')}</h4>
        <TextField
          value={single.path ?? ''}
          ariaLabel={tr('l3d.insp.path')}
          multiline
          maxLength={200000}
          placeholder={tr('l3d.insp.pathHint')}
          onchange={(v) => layoutUi.setShapePath(single.id, v)}
        />
      {/if}
    {/if}

    {#if single.kind === 'mesh'}
      <h4>{tr('l3d.mesh.section')}</h4>
      <p class="meta" data-testid="l3d-mesh-stats">
        {tr('l3d.mesh.verts')} {single.pos.length / 3} · {tr('l3d.mesh.faces')} {single.faces.length}
      </p>
      {#if meshSel}
        <p class="meta" data-testid="l3d-mesh-sel">
          {tr('l3d.mesh.selected')}
          {meshSel.mode === 'vertex' ? meshSel.verts.length : meshSel.mode === 'edge' ? meshSel.edges.length : meshSel.faces.length}
        </p>
      {/if}
      <div class="row">
        <span class="k">{tr('l3d.mesh.distance')}</span>
        <NumberInput
          value={extrudeDistance}
          min={-10}
          max={10}
          step={0.02}
          fluid
          ariaLabel={tr('l3d.mesh.distance')}
          onchange={(v) => (extrudeDistance = v)}
        />
      </div>
      <button
        class="act"
        disabled={!meshSel?.faces.length}
        data-testid="l3d-mesh-extrude"
        onclick={() => layoutUi.extrudeMeshFaces(extrudeDistance)}
      >
        {tr('l3d.mesh.extrude')}
      </button>
      <button
        class="act"
        disabled={!meshSel?.faces.length}
        data-testid="l3d-mesh-delete-faces"
        onclick={() => layoutUi.deleteMeshFaces()}
      >
        {tr('l3d.mesh.deleteFaces')}
      </button>
    {/if}

    {#if single.kind === 'shape' || single.kind === 'bool'}
      <button class="act" data-testid="l3d-bake" onclick={() => void layoutUi.bakeSelected(single.id)}>
        {tr('l3d.mesh.bake')}
      </button>
    {/if}

    {#if single.kind === 'shape' && (single.children?.length ?? 0) > 0}
      <h4>{tr('l3d.insp.generators')}</h4>
      <ul class="gens">
        {#each single.children ?? [] as g (g.id)}
          {#if g.kind === 'gen'}
            <li>
              <button class="genlink" onclick={() => layoutUi.setSelection([g.id], 'replace')}>
                <Icon name={GEN_ICON[g.gen.type] ?? 'wand-sparkles'} size={12} />
                <span>{g.name}</span>
              </button>
              <button
                class="genx"
                aria-label={tr('l3d.gen.remove')}
                title={tr('l3d.gen.remove')}
                onclick={() => layoutUi.remove([g.id])}
              >
                ×
              </button>
            </li>
          {/if}
        {/each}
      </ul>
    {/if}
  {:else if selected.length > 1}
    <h3>{tr('l3d.insp.multi')} · {selected.length}</h3>
    <p class="meta">{tr('l3d.insp.syncHint')}</p>
    <div class="row">
      <span class="k">{tr('l3d.insp.color')}</span>
      <ColorField
        clipId={layoutUi.clipId ?? undefined}
        value={materialOf(materialTarget).color}
        label={tr('l3d.insp.color')}
        onchange={(v) => layoutUi.setMaterial(layoutUi.selection, { color: v })}
      />
    </div>
    {#each [{ key: 'opacity' as const, label: 'l3d.insp.opacity' as MessageKey }, { key: 'metalness' as const, label: 'l3d.insp.metalness' as MessageKey }, { key: 'roughness' as const, label: 'l3d.insp.roughness' as MessageKey }] as m (m.key)}
      <div class="row">
        <span class="k">{tr(m.label)}</span>
        <Slider
          value={materialOf(materialTarget)[m.key]}
          min={0}
          max={1}
          step={0.01}
          ariaLabel={tr(m.label)}
          oninput={(v) => layoutUi.setMaterial(layoutUi.selection, { [m.key]: v }, true)}
          onchange={() => layoutUi.endLive('l3d.insp.material')}
        />
      </div>
    {/each}
    <div class="row">
      <span class="k">{tr('l3d.insp.emissive')}</span>
      <ColorField
        clipId={layoutUi.clipId ?? undefined}
        value={materialOf(materialTarget).emissive}
        label={tr('l3d.insp.emissive')}
        onchange={(v) => layoutUi.setMaterial(layoutUi.selection, { emissive: v })}
      />
    </div>
    <div class="row">
      <span class="k">{tr('l3d.insp.emissiveIntensity')}</span>
      <Slider
        value={materialOf(materialTarget).emissiveIntensity}
        min={0}
        max={8}
        step={0.01}
        ariaLabel={tr('l3d.insp.emissiveIntensity')}
        oninput={(v) => layoutUi.setMaterial(layoutUi.selection, { emissiveIntensity: v }, true)}
        onchange={() => layoutUi.endLive('l3d.insp.material')}
      />
    </div>
    <button class="act" onclick={() => layoutUi.group()}>{tr('l3d.menu.group')}</button>
  {:else}
    <h3>{tr('l3d.insp.selection')}</h3>
    <p class="meta">{tr('l3d.panel.empty')}</p>
  {/if}

  <h4>{tr('l3d.insp.stats')}</h4>
  <p class="meta" data-testid="l3d-stats">
    {tr('l3d.insp.statMeshes')} {stats.meshes} · {tr('l3d.insp.statTriangles')} {stats.triangles}
  </p>
  {#if stats.generatorsClipped > 0}
    <p class="meta warn" data-testid="l3d-gen-clipped">{tr('l3d.msg.genClipped')}</p>
  {/if}
</aside>

<style>
  .insp {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px 20px;
    overflow-y: auto;
    min-height: 0;
    background: var(--surface-1);
    border-left: 1px solid var(--border);
    font-size: var(--fs-sm);
  }
  h3 {
    margin: 0 0 4px;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  h4 {
    margin: 10px 0 2px;
    font-size: var(--fs-xs);
    font-weight: 500;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 26px;
  }
  .k {
    flex: 0 0 84px;
    min-width: 84px;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* `:not(.k)` 是必须的：不带它时标签列也会被 `flex: 1 1 auto` 压扁，
     表现是「厚…」「尺…」这种截断（84px 明明放得下）。 */
  .row > :global(*:not(.k)) {
    min-width: 0;
    flex: 1 1 auto;
  }
  .vec-line {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .vec {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    flex: 1 1 auto;
    min-width: 0;
  }
  .link {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    flex: none;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }
  .link.on {
    color: var(--accent);
  }
  .link:hover {
    color: var(--text-primary);
  }
  .meta {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .meta.warn {
    color: var(--warning);
  }
  .gens {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .gens li {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .genlink {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--fs-sm);
    text-align: left;
    cursor: pointer;
  }
  .genlink span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .genlink:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
  .genx {
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }
  .genx:hover {
    color: var(--text-primary);
  }
  .act {
    margin-top: 6px;
    padding: 5px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface-2);
    color: var(--text-primary);
    font-size: var(--fs-xs);
    cursor: pointer;
  }
  .act:hover {
    border-color: var(--accent-border);
  }
</style>
