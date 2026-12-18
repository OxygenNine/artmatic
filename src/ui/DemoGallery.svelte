<script lang="ts">
  /**
   * DemoGallery — Demo 画廊页（Rail 的 layout-dashboard 入口）。
   *
   * 与四个工程视图同级：App 隐藏 `.body` 但**不卸载** Preview（canvas 的 WebGL
   * 上下文不能丢）。页面本身是全局的：零工程时也开着、也能浏览内置演示。
   *
   * 布局参考：顶部右上搜索；「自定义」区第一块是「创建演示工程」瓦片；
   * 「内置」区右上筛选条件；卡片网格。卡片点击 = 新开一个演示 tab。
   */
  import Icon from './Icon.svelte';
  import Modal from './controls/Modal.svelte';
  import Button from './controls/Button.svelte';
  import { appState } from './app-state.svelte';
  import {
    gallery,
    refreshGallery,
    ensureDemoRootForCreate,
    pickDemoRootFromUser,
    grantDemoRootFromUser,
    visibleBuiltins,
    filterCards,
    restoreHiddenBuiltins,
    openGalleryCard,
    createCustomDemo,
  } from './demo-gallery.svelte';
  import type { GalleryCard } from '../demo/custom';
  import { tr } from '../i18n/index.svelte';

  let query = $state('');
  let filterOpen = $state(false);
  let filterWhen = $state('');
  let filterMood = $state('');
  let filterTags = $state<string[]>([]);

  let createOpen = $state(false);
  let createName = $state('');
  let createDescription = $state('');
  let createError = $state<string | null>(null);
  let createSourceTitle = $state<string | null>(null);
  let creating = $state(false);

  const builtins = $derived(visibleBuiltins());
  const allCards = $derived([...gallery.builtins, ...gallery.customs]);
  const whenOptions = $derived([...new Set(allCards.flatMap((c) => c.when))].sort());
  const moodOptions = $derived([...new Set(allCards.flatMap((c) => c.mood))].sort());
  const tagOptions = $derived([...new Set(allCards.flatMap((c) => c.tags))].sort());
  const filter = $derived({ q: query, when: filterWhen, mood: filterMood, tags: filterTags });
  const shownBuiltins = $derived(filterCards(builtins, filter));
  const shownCustoms = $derived(filterCards(gallery.customs, filter));
  const hiddenCount = $derived(gallery.hidden.length);
  const activeFilterCount = $derived(
    (filterWhen ? 1 : 0) + (filterMood ? 1 : 0) + filterTags.length,
  );

  /* 每次打开画廊页重新读索引 / 自定义目录（从外面新建了工程或改了隐藏偏好后回来）。 */
  let wasOpen = false;
  $effect(() => {
    const open = appState.galleryOpen;
    if (open && !wasOpen) {
      wasOpen = true;
      void refreshGallery();
    } else if (!open) {
      wasOpen = false;
    }
  });

  function toggleTag(tag: string): void {
    filterTags = filterTags.includes(tag)
      ? filterTags.filter((x) => x !== tag)
      : [...filterTags, tag];
  }

  function clearFilters(): void {
    filterWhen = '';
    filterMood = '';
    filterTags = [];
  }

  async function openCreate(): Promise<void> {
    createError = null;
    // 首次创建需要目录选择器 —— 在瓦片点击的用户手势里弹，别拖到模态框里。
    const root = await ensureDemoRootForCreate();
    if (!root) return;
    gallery.rootName = root.name;
    gallery.rootLocked = false;
    const p = appState.hasProject ? appState.activeProject : null;
    createName = p ? p.store.project.name || tr('app.demoDefaultName') : tr('app.demoDefaultName');
    createDescription = '';
    createSourceTitle = p?.demo?.kind === 'builtin' ? p.demo.title : null;
    createOpen = true;
  }

  async function submitCreate(): Promise<void> {
    if (creating || !createName.trim()) return;
    creating = true;
    createError = null;
    const r = await createCustomDemo({ title: createName, description: createDescription });
    creating = false;
    if (r.ok) {
      createOpen = false;
    } else {
      createError = r.error;
      if (r.cancelled) createOpen = false;
    }
  }

  async function openCard(card: GalleryCard): Promise<void> {
    await openGalleryCard(card);
  }
</script>

<div class="gallery" data-testid="demo-gallery">
  <div class="g-head">
    <label class="g-search">
      <input
        type="search"
        data-testid="demo-search"
        placeholder={tr('app.demoSearchPlaceholder')}
        aria-label={tr('app.demoSearchLabel')}
        bind:value={query}
      />
      <Icon name="search" size={14} />
    </label>
  </div>

  <div class="g-scroll">
    <!-- ------------------------------------------------ 自定义 -->
    <section class="g-sec" data-testid="demo-custom-section">
      <div class="g-sec-head">
        <h2>{tr('app.demoCustom')}</h2>
        <div class="g-sec-tools">
          {#if gallery.rootName}
            <span class="g-root" title={tr('app.demoRootLabel', { name: gallery.rootName })}>
              {tr('app.demoRootLabel', { name: gallery.rootName })}
            </span>
          {/if}
          {#if gallery.rootLocked}
            <Button
              label={tr('app.demoRootGrant')}
              variant="outline"
              testid="demo-grant-root"
              onclick={() => void grantDemoRootFromUser()}
            />
          {:else}
            <button
              type="button"
              class="g-icon-btn"
              aria-label={tr('app.demoPickRoot')}
              title={tr('app.demoPickRoot')}
              data-testid="demo-pick-root"
              onclick={() => void pickDemoRootFromUser()}
            >
              <Icon name="folder-open" size={14} />
            </button>
          {/if}
        </div>
      </div>

      <div class="g-grid">
        <button
          type="button"
          class="g-card g-create"
          data-testid="demo-create-tile"
          onclick={() => void openCreate()}
        >
          <span class="g-cover g-cover-create">
            <Icon name="plus" size={30} />
          </span>
          <span class="g-title">{tr('app.demoCreate')}</span>
        </button>

        {#each shownCustoms as c (c.id)}
          <button
            type="button"
            class="g-card"
            data-testid={`demo-card-${c.id}`}
            data-kind="custom"
            title={c.description}
            onclick={() => void openCard(c)}
          >
            <span class="g-cover">
              <span class="g-cover-mark"><Icon name="sparkles" size={22} /></span>
            </span>
            <span class="g-title">{c.title}</span>
          </button>
        {/each}
      </div>
    </section>

    <!-- -------------------------------------------------- 内置 -->
    <section class="g-sec" data-testid="demo-builtin-section">
      <div class="g-sec-head">
        <h2>{tr('app.demoBuiltin')}</h2>
        <div class="g-sec-tools">
          {#if hiddenCount > 0}
            <span class="g-root">{tr('app.demoHiddenCount', { n: hiddenCount })}</span>
            <button
              type="button"
              class="g-link-btn"
              data-testid="demo-restore-hidden"
              onclick={() => void restoreHiddenBuiltins()}
            >
              {tr('app.demoRestoreHidden')}
            </button>
          {/if}
          <button
            type="button"
            class="g-filter-toggle"
            class:on={filterOpen || activeFilterCount > 0}
            data-testid="demo-filter-toggle"
            onclick={() => (filterOpen = !filterOpen)}
          >
            <Icon name="sliders-horizontal" size={12} />
            <span>
              {tr('app.demoFilter')}{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </span>
          </button>
        </div>
      </div>

      {#if filterOpen}
        <div class="g-filters" data-testid="demo-filters">
          <label class="g-filter-field">
            <span>{tr('app.demoFilterWhen')}</span>
            <select data-testid="demo-filter-when" bind:value={filterWhen}>
              <option value="">{tr('app.demoFilterAll')}</option>
              {#each whenOptions as value (value)}
                <option value={value}>{value}</option>
              {/each}
            </select>
          </label>
          <label class="g-filter-field">
            <span>{tr('app.demoFilterMood')}</span>
            <select data-testid="demo-filter-mood" bind:value={filterMood}>
              <option value="">{tr('app.demoFilterAll')}</option>
              {#each moodOptions as value (value)}
                <option value={value}>{value}</option>
              {/each}
            </select>
          </label>
          <div class="g-filter-tags">
            <span>{tr('app.demoFilterTags')}</span>
            {#each tagOptions as tag (tag)}
              <button
                type="button"
                class="g-chip"
                class:on={filterTags.includes(tag)}
                data-testid={`demo-filter-tag-${tag}`}
                aria-pressed={filterTags.includes(tag)}
                onclick={() => toggleTag(tag)}
              >
                {tag}
              </button>
            {/each}
          </div>
          {#if activeFilterCount > 0}
            <button
              type="button"
              class="g-link-btn"
              data-testid="demo-filter-clear"
              onclick={clearFilters}
            >
              {tr('app.demoFilterClear')}
            </button>
          {/if}
        </div>
      {/if}

      {#if shownBuiltins.length === 0}
        <p class="g-empty" data-testid="demo-empty">{tr('app.demoEmpty')}</p>
      {:else}
        <div class="g-grid">
          {#each shownBuiltins as c (c.id)}
            <button
              type="button"
              class="g-card"
              data-testid={`demo-card-${c.id}`}
              data-kind="builtin"
              title={c.description}
              onclick={() => void openCard(c)}
            >
              <span class="g-cover">
                <span class="g-cover-mark"><Icon name="clapperboard" size={22} /></span>
              </span>
              <span class="g-title">{c.title}</span>
            </button>
          {/each}
        </div>
      {/if}
    </section>
  </div>
</div>

{#if createOpen}
  <Modal
    title={tr('app.demoCreateTitle')}
    testid="demo-create-modal"
    onclose={() => {
      if (!creating) createOpen = false;
    }}
  >
    <div class="g-form">
      <label class="g-label" for="demo-create-name">{tr('app.demoName')}</label>
      <input
        id="demo-create-name"
        class="g-input"
        data-testid="demo-create-name"
        maxlength="80"
        bind:value={createName}
        disabled={creating}
      />
      <label class="g-label" for="demo-create-desc">{tr('app.demoDescription')}</label>
      <textarea
        id="demo-create-desc"
        class="g-textarea"
        data-testid="demo-create-description"
        rows="3"
        maxlength="400"
        bind:value={createDescription}
        disabled={creating}
      ></textarea>
      {#if createSourceTitle}
        <p class="g-note" data-testid="demo-create-hide-note">
          {tr('app.demoHideOriginalNote', { name: createSourceTitle })}
        </p>
      {:else}
        <p class="g-note">{tr('app.demoCopyFromCurrent')}</p>
      {/if}
      {#if createError}
        <p class="g-error" data-testid="demo-create-error">{createError}</p>
      {/if}
    </div>
    {#snippet footer()}
      <Button
        label={tr('common.cancel')}
        variant="outline"
        testid="demo-create-cancel"
        disabled={creating}
        onclick={() => (createOpen = false)}
      />
      <Button
        label={tr('app.demoCreateConfirm')}
        variant="accent"
        testid="demo-create-confirm"
        disabled={creating || !createName.trim()}
        onclick={() => void submitCreate()}
      />
    {/snippet}
  </Modal>
{/if}

<style>
  .gallery {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    background: var(--bg);
    color: var(--text-primary);
    overflow: hidden;
    grid-column: 1;
    grid-row: 1;
  }
  .g-head {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    padding: 14px 32px 6px;
    flex-shrink: 0;
  }
  .g-search {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: min(290px, 100%);
    height: 32px;
    padding: 0 12px 0 14px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--text-muted);
  }
  .g-search:focus-within {
    border-color: var(--border-focus);
  }
  .g-search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--fs-sm);
  }
  .g-search input::placeholder {
    color: var(--text-muted);
  }
  .g-search input::-webkit-search-cancel-button {
    display: none;
  }

  .g-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 10px 32px 48px;
    scrollbar-width: thin;
  }
  .g-sec {
    margin-bottom: 30px;
  }
  .g-sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-5);
    min-height: 30px;
    margin-bottom: 14px;
  }
  .g-sec-head h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.01em;
    color: var(--text-primary);
  }
  .g-sec-tools {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    min-width: 0;
  }
  .g-root {
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .g-icon-btn {
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    cursor: pointer;
  }
  .g-icon-btn:hover {
    color: var(--text-primary);
    background: var(--surface-hover);
  }
  .g-link-btn {
    padding: 0;
    background: transparent;
    border: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-xs);
    cursor: pointer;
  }
  .g-link-btn:hover {
    text-decoration: underline;
  }
  .g-filter-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
    height: 26px;
    padding: 0 12px;
    background: var(--surface-2);
    color: var(--text-secondary);
    border: 1px solid var(--border);
    border-radius: 999px;
    font: inherit;
    font-size: var(--fs-xs);
    white-space: nowrap;
    cursor: pointer;
  }
  .g-filter-toggle:hover {
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .g-filter-toggle.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-on);
  }

  .g-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 22px 22px;
  }
  @media (max-width: 900px) {
    .g-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @media (max-width: 660px) {
    .g-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  .g-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-3);
    min-width: 0;
    padding: 0;
    background: transparent;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font: inherit;
  }
  .g-cover {
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 16 / 9;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-muted);
    transition:
      border-color var(--motion-duration-hover, 120ms) var(--motion-ease, ease),
      transform var(--motion-duration-hover, 120ms) var(--motion-ease, ease);
  }
  .g-card:hover .g-cover {
    border-color: var(--border-strong);
    transform: translateY(-1px);
  }
  .g-cover-mark {
    opacity: 0.26;
    display: grid;
    place-items: center;
  }
  .g-cover-create {
    background: var(--text-primary);
    border-color: var(--text-primary);
    color: var(--bg);
  }
  .g-card:hover .g-cover-create {
    border-color: var(--text-primary);
    opacity: 0.9;
  }
  .g-title {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-md);
    font-weight: 500;
    color: var(--text-primary);
  }

  .g-filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-4) var(--sp-6);
    margin-bottom: 16px;
    padding: 12px 14px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .g-filter-field {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-3);
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .g-filter-field select {
    height: 26px;
    padding: 0 6px;
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--fs-xs);
  }
  .g-filter-tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-3);
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .g-chip {
    height: 22px;
    padding: 0 8px;
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid var(--border);
    border-radius: 999px;
    font: inherit;
    font-size: var(--fs-xs);
    cursor: pointer;
  }
  .g-chip:hover {
    border-color: var(--border-strong);
    color: var(--text-primary);
  }
  .g-chip.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-on);
  }
  .g-empty {
    margin: 18px 0 6px;
    color: var(--text-muted);
    font-size: var(--fs-sm);
  }

  .g-form {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .g-label {
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .g-input,
  .g-textarea {
    width: 100%;
    padding: 7px 9px;
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--fs-sm);
  }
  .g-textarea {
    resize: vertical;
    min-height: 64px;
  }
  .g-note {
    margin: 2px 0 0;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    line-height: 1.5;
  }
  .g-error {
    margin: 2px 0 0;
    color: var(--danger);
    font-size: var(--fs-xs);
  }
</style>
