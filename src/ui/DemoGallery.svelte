<script lang="ts">
  /**
   * DemoGallery — Demo 画廊页（Rail 的 layout-dashboard 入口）。
   *
   * 与四个工程视图同级：App 隐藏 `.body` 但**不卸载** Preview（canvas 的 WebGL
   * 上下文不能丢）。页面本身是全局的：零工程时也开着、也能浏览内置演示。
   *
   * 布局参考：顶部右上搜索 + 列表/缩略图切换；「自定义」区第一块是「创建演示工程」瓦片；
   * 「内置」区右上筛选条件；卡片网格 / 紧凑列表。
   */
  import Icon from './Icon.svelte';
  import Modal from './controls/Modal.svelte';
  import Button from './controls/Button.svelte';
  import IconButton from './controls/IconButton.svelte';
  import Select from './controls/Select.svelte';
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
    updateCustomDemo,
    setGalleryView,
  } from './demo-gallery.svelte';
  import { demoSlugStem, type GalleryCard } from '../demo/custom';
  import { vocabTerm } from '../demo/vocab';
  import { tr } from '../i18n/index.svelte';

  let query = $state('');
  let filterOpen = $state(false);
  let filterWhen = $state('');
  let filterMood = $state('');
  let filterPalette = $state('');
  let filterTags = $state<string[]>([]);

  let createOpen = $state(false);
  let createName = $state('');
  let createFolder = $state('');
  let folderTouched = $state(false);
  let createDescription = $state('');
  let createError = $state<string | null>(null);
  let creating = $state(false);

  let editTarget = $state<GalleryCard | null>(null);
  let editDescription = $state('');
  let editError = $state<string | null>(null);
  let editing = $state(false);

  const builtins = $derived(visibleBuiltins());
  const allCards = $derived([...gallery.builtins, ...gallery.customs]);
  const whenOptions = $derived([...new Set(allCards.flatMap((c) => c.when))].sort());
  const moodOptions = $derived([...new Set(allCards.flatMap((c) => c.mood))].sort());
  const paletteOptions = $derived(
    [...new Set(allCards.map((c) => c.palette).filter((p): p is 'mono' | 'color' => Boolean(p)))].sort(),
  );
  const tagOptions = $derived([...new Set(allCards.flatMap((c) => c.tags))].sort());
  const filter = $derived({
    q: query,
    when: filterWhen,
    mood: filterMood,
    palette: filterPalette,
    tags: filterTags,
  });
  const shownBuiltins = $derived(filterCards(builtins, filter));
  const shownCustoms = $derived(filterCards(gallery.customs, filter));
  const hiddenCount = $derived(gallery.hidden.length);
  const activeFilterCount = $derived(
    (filterWhen ? 1 : 0) + (filterMood ? 1 : 0) + (filterPalette ? 1 : 0) + filterTags.length,
  );
  const listView = $derived(gallery.view === 'list');

  function facetLabel(kind: 'when' | 'mood' | 'palette', value: string): string {
    const term = vocabTerm(kind, value);
    return term ? tr(term.labelKey) : value;
  }

  const whenSelectOptions = $derived([
    { value: '', label: tr('app.demoFilterAll') },
    ...whenOptions.map((v) => ({ value: v, label: facetLabel('when', v) })),
  ]);
  const moodSelectOptions = $derived([
    { value: '', label: tr('app.demoFilterAll') },
    ...moodOptions.map((v) => ({ value: v, label: facetLabel('mood', v) })),
  ]);
  const paletteSelectOptions = $derived([
    { value: '', label: tr('app.demoFilterAll') },
    ...paletteOptions.map((v) => ({ value: v, label: facetLabel('palette', v) })),
  ]);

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
    filterPalette = '';
    filterTags = [];
  }

  async function openCreate(): Promise<void> {
    createError = null;
    // 首次创建需要目录选择器 —— 在瓦片点击的用户手势里弹，别拖到模态框里。
    const root = await ensureDemoRootForCreate();
    if (!root) return;
    gallery.rootName = root.name;
    gallery.rootLocked = false;
    createName = tr('app.demoDefaultName');
    createFolder = demoSlugStem(createName);
    folderTouched = false;
    createDescription = '';
    createOpen = true;
  }

  function onNameInput(value: string): void {
    createName = value;
    if (!folderTouched) createFolder = demoSlugStem(value);
  }

  function onFolderInput(value: string): void {
    createFolder = value;
    folderTouched = true;
  }

  async function submitCreate(): Promise<void> {
    if (creating || !createName.trim()) return;
    creating = true;
    createError = null;
    const folder = createFolder.trim();
    const r = await createCustomDemo({
      title: createName,
      description: createDescription,
      ...(folder ? { folderName: folder } : {}),
    });
    creating = false;
    if (r.ok) {
      createOpen = false;
    } else {
      createError = r.error;
      if (r.cancelled) createOpen = false;
    }
  }

  function openEdit(card: GalleryCard): void {
    editError = null;
    editDescription = card.description;
    editTarget = card;
  }

  async function submitEdit(): Promise<void> {
    const target = editTarget;
    if (editing || !target) return;
    editing = true;
    editError = null;
    const r = await updateCustomDemo(target.id, { description: editDescription });
    editing = false;
    if (r.ok) editTarget = null;
    else editError = r.error;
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
    <IconButton
      icon={listView ? 'layout-grid' : 'list'}
      label={listView ? tr('app.demoViewThumbs') : tr('app.demoViewList')}
      size="sm"
      testid="demo-view-toggle"
      onclick={() => setGalleryView(listView ? 'thumbs' : 'list')}
    />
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

      <div class={listView ? 'g-list' : 'g-grid'}>
        <div class="g-card-wrap">
          <button
            type="button"
            class="g-card g-create"
            data-testid="demo-create-tile"
            onclick={() => void openCreate()}
          >
            {#if !listView}
              <span class="g-cover g-cover-create">
                <Icon name="plus" size={30} />
              </span>
            {:else}
              <Icon name="plus" size={14} />
            {/if}
            <span class="g-title">{tr('app.demoCreate')}</span>
          </button>
        </div>

        {#each shownCustoms as c (c.id)}
          <div class="g-card-wrap" data-kind="custom">
            <button
              type="button"
              class="g-card"
              data-testid={`demo-card-${c.id}`}
              data-kind="custom"
              title={c.description}
              onclick={() => void openCard(c)}
            >
              {#if !listView}
                <span class="g-cover">
                  <span class="g-cover-mark"><Icon name="sparkles" size={22} /></span>
                </span>
              {/if}
              <span class="g-title">{c.title}</span>
            </button>
            <button
              type="button"
              class="g-card-edit"
              aria-label={tr('app.demoEditCard', { name: c.title })}
              title={tr('app.demoEditCard', { name: c.title })}
              data-testid={`demo-edit-${c.id}`}
              onclick={(e) => {
                e.stopPropagation();
                openEdit(c);
              }}
            >
              <Icon name="pencil" size={12} />
            </button>
          </div>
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
          <div class="g-filter-field">
            <span>{tr('app.demoFilterWhen')}</span>
            <Select
              value={filterWhen}
              options={whenSelectOptions}
              onchange={(v) => (filterWhen = v)}
              ariaLabel={tr('app.demoFilterWhen')}
              testid="demo-filter-when"
              optionTestidPrefix="demo-filter-when-opt"
              minWidth={120}
            />
          </div>
          <div class="g-filter-field">
            <span>{tr('app.demoFilterMood')}</span>
            <Select
              value={filterMood}
              options={moodSelectOptions}
              onchange={(v) => (filterMood = v)}
              ariaLabel={tr('app.demoFilterMood')}
              testid="demo-filter-mood"
              optionTestidPrefix="demo-filter-mood-opt"
              minWidth={120}
            />
          </div>
          <div class="g-filter-field">
            <span>{tr('app.demoFilterPalette')}</span>
            <Select
              value={filterPalette}
              options={paletteSelectOptions}
              onchange={(v) => (filterPalette = v)}
              ariaLabel={tr('app.demoFilterPalette')}
              testid="demo-filter-palette"
              optionTestidPrefix="demo-filter-palette-opt"
              minWidth={96}
            />
          </div>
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
        <div class={listView ? 'g-list' : 'g-grid'}>
          {#each shownBuiltins as c (c.id)}
            <div class="g-card-wrap" data-kind="builtin">
              <button
                type="button"
                class="g-card"
                data-testid={`demo-card-${c.id}`}
                data-kind="builtin"
                title={c.description}
                onclick={() => void openCard(c)}
              >
                {#if !listView}
                  <span class="g-cover">
                    <span class="g-cover-mark"><Icon name="clapperboard" size={22} /></span>
                  </span>
                {/if}
                <span class="g-title">{c.title}</span>
              </button>
            </div>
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
        value={createName}
        oninput={(e) => onNameInput(e.currentTarget.value)}
        disabled={creating}
      />
      <label class="g-label" for="demo-create-folder">{tr('app.demoFolderName')}</label>
      <div class="g-folder-row">
        {#if gallery.rootName}
          <span class="g-folder-prefix">{gallery.rootName} /</span>
        {/if}
        <input
          id="demo-create-folder"
          class="g-input"
          data-testid="demo-create-folder"
          maxlength="80"
          value={createFolder}
          oninput={(e) => onFolderInput(e.currentTarget.value)}
          disabled={creating}
        />
      </div>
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
      <p class="g-note">{tr('app.demoCopyFromCurrent')}</p>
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

{#if editTarget}
  <Modal
    title={tr('app.demoEditTitle')}
    testid="demo-edit-modal"
    onclose={() => {
      if (!editing) editTarget = null;
    }}
  >
    <div class="g-form">
      <label class="g-label" for="demo-edit-desc">{tr('app.demoDescription')}</label>
      <textarea
        id="demo-edit-desc"
        class="g-textarea"
        data-testid="demo-edit-description"
        rows="4"
        maxlength="400"
        bind:value={editDescription}
        disabled={editing}
      ></textarea>
      {#if editError}
        <p class="g-error" data-testid="demo-edit-error">{editError}</p>
      {/if}
    </div>
    {#snippet footer()}
      <Button
        label={tr('common.cancel')}
        variant="outline"
        testid="demo-edit-cancel"
        disabled={editing}
        onclick={() => (editTarget = null)}
      />
      <Button
        label={tr('app.demoEditSave')}
        variant="accent"
        testid="demo-edit-confirm"
        disabled={editing}
        onclick={() => void submitEdit()}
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
    background: var(--surface-0);
    color: var(--text-primary);
    overflow: hidden;
    grid-column: 1;
    grid-row: 1;
  }
  .g-head {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: var(--sp-4);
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

  .g-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 8px 10px;
  }

  .g-card-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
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
  /* 全局 button:hover 会加底色；画廊卡片始终透明，只靠封面边框 / 文字表达 hover。 */
  .g-card,
  .g-card:hover:not(:disabled) {
    background: transparent;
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
  .g-card-wrap:hover .g-cover {
    border-color: var(--border-strong);
    transform: translateY(-1px);
  }
  .g-cover-mark {
    opacity: 0.26;
    display: grid;
    place-items: center;
  }
  /* 与空状态首页的「创建工程」卡片（.new-card）同一套表面色与 hover。 */
  .g-cover-create {
    background: var(--surface-3);
    border-color: var(--border);
    color: var(--text-secondary);
    transition:
      color var(--motion-duration-hover, 120ms) var(--motion-ease, ease),
      border-color var(--motion-duration-hover, 120ms) var(--motion-ease, ease),
      background-color var(--motion-duration-hover, 120ms) var(--motion-ease, ease),
      transform var(--motion-duration-hover, 120ms) var(--motion-ease, ease);
  }
  .g-card-wrap:hover .g-cover-create {
    background: var(--surface-hover);
    border-color: var(--accent);
    color: var(--text-primary);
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

  .g-card-edit {
    position: absolute;
    top: 6px;
    right: 6px;
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    opacity: 0;
    cursor: pointer;
    transition:
      opacity var(--motion-duration-hover, 120ms) var(--motion-ease, ease),
      color var(--motion-duration-hover, 120ms) var(--motion-ease, ease);
  }
  .g-card-wrap:hover .g-card-edit,
  .g-card-wrap:focus-within .g-card-edit {
    opacity: 1;
  }
  .g-card-edit:hover {
    color: var(--text-primary);
    background: transparent;
  }

  /* 列表模式：紧凑多列、无缩略图；卡片本体依旧透明，边框画在行容器上。 */
  .g-list .g-card-wrap {
    flex-direction: row;
    align-items: center;
    height: 34px;
    padding: 0 4px 0 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: transparent;
  }
  .g-list .g-card-wrap:hover {
    border-color: var(--border-strong);
  }
  .g-list .g-card-wrap > .g-card {
    flex: 1;
    flex-direction: row;
    align-items: center;
    gap: var(--sp-2);
    height: 100%;
    padding: 0 4px 0 10px;
    color: var(--text-secondary);
  }
  .g-list .g-card-wrap > .g-card:hover {
    color: var(--text-primary);
  }
  .g-list .g-title {
    font-size: var(--fs-sm);
    font-weight: 500;
    color: inherit;
  }
  .g-list .g-card-edit {
    position: static;
    flex-shrink: 0;
    border-color: transparent;
  }
  .g-list .g-card-wrap:hover .g-card-edit,
  .g-list .g-card-wrap:focus-within .g-card-edit {
    opacity: 1;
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
  .g-folder-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }
  .g-folder-prefix {
    flex-shrink: 0;
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-muted);
    font-size: var(--fs-xs);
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
