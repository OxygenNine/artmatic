<script lang="ts">
  /**
   * AnimPresetCard — 动画预设卡（方向族 = 一张卡 + hover 的二级浮窗）。
   *
   * 为什么收成族：`slide-in-left/right/up/down` 四张卡并排时，「滑入」这个意图要
   * 占掉整条动画条的三分之一；而用户挑的时候想的是「滑入」，不是「从哪边」。
   * 现在卡片是族，hover 才展开四个方向。
   *
   * 两处入口（常驻条 / 添加动画弹层）共用这一个组件：卡片的 hover 逻辑与浮窗
   * 定位只写一遍。浮窗必须 `position: fixed` —— 常驻条的 track 是 `overflow-x:
   * auto`，弹层是 `position: fixed`，absolute 浮层都会被裁掉。
   */
  import AnimPresetIcon from './AnimPresetIcon.svelte';
  import { computePopoverPosition } from '../controls/popover';
  import { animDirLabel, type AnimFamily } from '../typography/anim-catalog';
  import { presetLabel, type AnimPreset } from '../../typography/animation';
  import { tr } from '../../i18n/index.svelte';

  interface Props {
    family: AnimFamily;
    /** `strip` = 常驻条里那张窄卡；`grid` = 添加动画弹层里的方格卡。 */
    tone: 'strip' | 'grid';
    iconSize?: number;
    disabled?: boolean;
    /** 卡片（代表变体）的 testid；方向按钮是 `${testid}-dir-${id}`。 */
    testid: string;
    active?: boolean;
    onselect: (id: AnimPreset) => void;
  }
  const {
    family,
    tone,
    iconSize = tone === 'strip' ? 28 : 30,
    disabled = false,
    testid,
    active = false,
    onselect,
  }: Props = $props();

  const primary = $derived(family.variants[0]!.id);
  const multi = $derived(family.variants.length > 1);
  const label = $derived(tr(family.labelKey));

  let wrapEl = $state<HTMLSpanElement | undefined>(undefined);
  let flyEl = $state<HTMLDivElement | undefined>(undefined);
  let open = $state(false);
  const pos = $state({ x: -1, y: -1 });
  const positioned = $derived(pos.x >= 0 && pos.y >= 0);

  /*
   * 开 / 关都延迟 160ms：
   *  - 开：指针扫过整条卡片时不至于每个都弹一下；
   *  - 关：从卡片移进浮窗要跨过中间那条缝，立刻关会让浮窗「点不到」。
   */
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  function enter(): void {
    if (!multi || disabled) return;
    clear();
    timer = setTimeout(() => (open = true), 160);
  }
  function leave(): void {
    if (!multi) return;
    clear();
    timer = setTimeout(() => (open = false), 160);
  }

  $effect(() => {
    if (!open) return;
    const anchor = wrapEl?.getBoundingClientRect();
    if (!anchor || !flyEl) return;
    const p = computePopoverPosition(
      anchor,
      { width: flyEl.offsetWidth, height: flyEl.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    if (pos.x !== p.x || pos.y !== p.y) {
      pos.x = p.x;
      pos.y = p.y;
    }
  });

  function pick(id: AnimPreset): void {
    clear();
    open = false;
    onselect(id);
  }
</script>

<div class="wrap" role="group" aria-label={label} bind:this={wrapEl} onpointerenter={enter} onpointerleave={leave}>
  <button
    type="button"
    class="card"
    class:strip={tone === 'strip'}
    class:grid={tone === 'grid'}
    class:on={active}
    {disabled}
    title={label}
    aria-haspopup={multi ? 'menu' : undefined}
    aria-expanded={multi ? open : undefined}
    data-testid={`${testid}-card-${primary}`}
    onclick={() => pick(primary)}
  >
    <AnimPresetIcon id={primary} size={iconSize} />
    <span class="nm">{label}</span>
    {#if multi}
      <span class="more" aria-hidden="true">
        <svg viewBox="0 0 8 8"><path d="M2 3l2 2 2-2" /></svg>
      </span>
    {/if}
  </button>

  {#if open && multi}
    <div
      class="fly"
      bind:this={flyEl}
      role="menu"
      aria-label={label}
      style:left={`${pos.x}px`}
      style:top={`${pos.y}px`}
      style:visibility={positioned ? undefined : 'hidden'}
    >
      {#each family.variants as v (v.id)}
        <button
          type="button"
          class="dir"
          role="menuitem"
          data-testid={`${testid}-dir-${v.id}`}
          title={v.dir ? `${label} · ${tr(animDirLabel(v.dir))}` : presetLabel(v.id)}
          onclick={() => pick(v.id)}
        >
          <AnimPresetIcon id={v.id} size={18} />
          <span>{v.dir ? tr(animDirLabel(v.dir)) : presetLabel(v.id)}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
    display: flex;
    flex: none;
  }
  .card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    flex: none;
    padding: 2px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    cursor: pointer;
    color: var(--text-secondary);
  }
  .card.strip {
    width: var(--strip-card-w, 58px);
    color: var(--ribbon-btn-fg);
  }
  .card.grid {
    width: 56px;
    height: 56px;
  }
  .card:hover:not(:disabled) {
    background: var(--ribbon-btn-bg-hover);
    border-color: var(--border);
    color: var(--accent);
  }
  .card.strip:hover:not(:disabled) {
    color: var(--ribbon-btn-fg-hover);
  }
  .card.on {
    background: var(--ribbon-btn-bg-active);
    border-color: var(--accent-border);
    color: var(--accent);
  }
  .card.strip.on {
    color: var(--ribbon-btn-fg-active);
  }
  .card:disabled {
    color: var(--ribbon-btn-fg-disabled);
    cursor: default;
  }
  .nm {
    max-width: 100%;
    font-size: var(--fs-xs);
    line-height: 1.1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* 「这里还有一层」：右下角一个小勾，与图库的 chevron 同一个语言。 */
  .more {
    position: absolute;
    right: 3px;
    bottom: 2px;
    display: inline-flex;
    opacity: 0.65;
  }
  .more svg {
    width: 8px;
    height: 8px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .fly {
    position: fixed;
    z-index: var(--z-menu);
    display: flex;
    gap: 1px;
    padding: 2px;
    background: var(--menu-bg);
    border: 1px solid var(--menu-border);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-pop, 0 6px 20px rgb(0 0 0 / 0.25));
  }
  .dir {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    width: 46px;
    padding: 3px 2px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    line-height: 1.1;
    cursor: pointer;
  }
  .dir:hover {
    background: var(--surface-hover);
    border-color: var(--border);
    color: var(--accent);
  }
</style>
