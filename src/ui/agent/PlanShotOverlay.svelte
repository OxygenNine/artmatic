<script lang="ts">
  /**
   * PlanShotOverlay — 预览画面上的当前镜头说明卡（`plan.md` 的 `## Shots`）。
   *
   * 计划的结构化分镜声明了时间段与内容，所以播放头落在哪一镜是**机械可判**的：
   * 只显示 `activePlanShot(shots, playT)`，播放 / 拖动时自动切换。卡上的编辑直接
   * 改的就是 `plan.md`（`updatePlanShot` → `appState.writeAgentMemo`），不另存一份
   * 镜头状态 —— 否则模型下一次重写计划后两份必然漂。
   *
   * 开关在预览工具条（`appState.shotNotes`）。它是 DOM 层、不进 GL，所以不会
   * 进导出画面（与批注层同一条纪律）。
   */
  import { onMount } from 'svelte';
  import { appState } from '../app-state.svelte';
  import {
    PLAN_SHOT_FIELDS,
    activePlanShot,
    formatShotRange,
    planShots,
    updatePlanShot,
    type PlanShot,
    type PlanShotField,
  } from '../../agent/memo';
  import { tr, type MessageKey } from '../../i18n/index.svelte';
  import IconButton from '../controls/IconButton.svelte';
  import Button from '../controls/Button.svelte';

  const FIELD_LABELS: Record<PlanShotField, MessageKey> = {
    hero: 'agent.plan.shot.hero',
    support: 'agent.plan.shot.support',
    motion: 'agent.plan.shot.motion',
    text: 'agent.plan.shot.text',
    handoff: 'agent.plan.shot.handoff',
    intent: 'agent.plan.shot.intent',
  };

  interface Draft {
    index: number;
    start: string;
    end: string;
    title: string;
    fields: Record<PlanShotField, string>;
  }

  let draft = $state<Draft | null>(null);
  let error = $state('');
  let busy = $state(false);

  const shots = $derived(planShots(appState.agentPlan?.text ?? ''));
  const active = $derived(activePlanShot(shots, appState.playT));
  const shown = $derived(appState.shotNotes ? active : null);

  function rangeText(shot: PlanShot): string {
    return shot.start !== null && shot.end !== null ? formatShotRange(shot.start, shot.end) : '';
  }

  function beginEdit(shot: PlanShot): void {
    if (shot.start === null || shot.end === null) return;
    error = '';
    draft = {
      index: shot.index,
      start: String(shot.start),
      end: String(shot.end),
      title: shot.title,
      fields: { ...shot.fields },
    };
  }

  function cancelEdit(): void {
    draft = null;
    error = '';
  }

  function patchDraft(patch: Partial<Pick<Draft, 'start' | 'end' | 'title'>>): void {
    if (!draft) return;
    draft = { ...draft, ...patch };
  }

  function setField(field: PlanShotField, value: string): void {
    if (!draft) return;
    draft = { ...draft, fields: { ...draft.fields, [field]: value } };
  }

  async function saveEdit(): Promise<void> {
    const d = draft;
    if (!d || busy) return;
    const start = Number(d.start);
    const end = Number(d.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      error = tr('agent.plan.shot.invalidTime');
      return;
    }
    const text = appState.agentPlan?.text ?? '';
    const next = updatePlanShot(text, d.index, {
      start,
      end,
      title: d.title,
      fields: { ...d.fields },
    });
    if (next === text) {
      error = tr('agent.plan.shot.saveFailed');
      return;
    }
    busy = true;
    error = '';
    const r = await appState.writeAgentMemo('plan', next);
    busy = false;
    if (!r.ok) {
      error = tr('agent.plan.tooLong', { limit: r.limit ?? 0 });
      return;
    }
    draft = null;
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || draft === null) return;
      e.preventDefault();
      e.stopPropagation();
      cancelEdit();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
</script>

{#if draft}
  <form
    class="plan-shot-editor"
    data-testid="plan-shot-editor"
    onsubmit={(e) => {
      e.preventDefault();
      void saveEdit();
    }}
    onpointerdown={(e) => e.stopPropagation()}
    oncontextmenu={(e) => e.stopPropagation()}
  >
    <div class="plan-shot-head">
      <span class="plan-shot-name">{tr('agent.plan.shot.edit')}</span>
      <span class="plan-shot-grow"></span>
      <Button
        label={tr('agent.plan.cancel')}
        variant="ghost"
        size="sm"
        testid="plan-shot-cancel"
        onclick={cancelEdit}
      />
      <Button
        label={tr('agent.plan.save')}
        variant="accent"
        size="sm"
        testid="plan-shot-save"
        disabled={busy}
        onclick={() => void saveEdit()}
      />
    </div>

    <div class="plan-shot-ed-row">
      <label class="plan-shot-ed-field">
        <span>{tr('agent.plan.shot.start')}</span>
        <input
          type="number"
          min="0"
          step="0.01"
          value={draft.start}
          data-testid="plan-shot-start"
          oninput={(e) => patchDraft({ start: e.currentTarget.value })}
        />
      </label>
      <label class="plan-shot-ed-field">
        <span>{tr('agent.plan.shot.end')}</span>
        <input
          type="number"
          min="0"
          step="0.01"
          value={draft.end}
          data-testid="plan-shot-end"
          oninput={(e) => patchDraft({ end: e.currentTarget.value })}
        />
      </label>
    </div>

    <label class="plan-shot-ed-field">
      <span>{tr('agent.plan.shot.name')}</span>
      <input
        type="text"
        value={draft.title}
        data-testid="plan-shot-title-input"
        oninput={(e) => patchDraft({ title: e.currentTarget.value })}
      />
    </label>

    {#each PLAN_SHOT_FIELDS as field (field)}
      <label class="plan-shot-ed-field">
        <span>{tr(FIELD_LABELS[field])}</span>
        <textarea
          rows="2"
          value={draft.fields[field]}
          data-testid={`plan-shot-field-${field}`}
          oninput={(e) => setField(field, e.currentTarget.value)}
          onkeydown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void saveEdit();
            }
          }}
        ></textarea>
      </label>
    {/each}

    {#if error}
      <div class="plan-shot-error" data-testid="plan-shot-error">{error}</div>
    {/if}
  </form>
{:else if shown}
  <div
    class="plan-shot-card"
    data-testid="plan-shot-card"
    role="presentation"
    onpointerdown={(e) => e.stopPropagation()}
    oncontextmenu={(e) => e.stopPropagation()}
  >
    <div class="plan-shot-head">
      <span class="plan-shot-range" data-testid="plan-shot-range">{rangeText(shown)}</span>
      {#if shown.title}
        <span class="plan-shot-name" data-testid="plan-shot-title">{shown.title}</span>
      {/if}
      <span class="plan-shot-grow"></span>
      <IconButton
        icon="pencil"
        label={tr('agent.plan.shot.edit')}
        tipText={tr('agent.plan.shot.editTip')}
        size="sm"
        testid="plan-shot-edit"
        onclick={() => beginEdit(shown)}
      />
    </div>
    <dl class="plan-shot-fields">
      {#each PLAN_SHOT_FIELDS as field (field)}
        {#if shown.fields[field]}
          <div class="plan-shot-row">
            <dt>{tr(FIELD_LABELS[field])}</dt>
            <dd data-testid={`plan-shot-value-${field}`}>{shown.fields[field]}</dd>
          </div>
        {/if}
      {/each}
    </dl>
  </div>
{/if}

<style>
  /*
   * 两张卡都叠在 `.pv-stage` 左上角（与批注 / 四角手柄同一坐标系）。
   * 不写 z-index：issue-layer 自己用 4，工具栏在 stage 之后绘制；这里保持
   * 在文档顺序里，不另造层叠上下文。
   */
  .plan-shot-card,
  .plan-shot-editor {
    position: absolute;
    left: var(--sp-2);
    top: var(--sp-2);
    box-sizing: border-box;
    max-width: min(320px, calc(100% - var(--sp-4)));
    padding: var(--sp-2) var(--sp-3);
    background: color-mix(in srgb, var(--surface-2) 88%, transparent);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: var(--fs-xs);
    line-height: 1.45;
    transition: opacity var(--motion-duration-enter, 120ms) var(--motion-ease, ease-out);
  }
  .plan-shot-card:hover,
  .plan-shot-card:focus-within,
  .plan-shot-editor:focus-within {
    background: var(--surface-2);
  }
  .plan-shot-editor {
    width: min(340px, calc(100% - var(--sp-4)));
    max-height: calc(100% - var(--sp-4));
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    box-shadow: var(--shadow-float);
  }
  .plan-shot-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }
  .plan-shot-range {
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 10px;
    white-space: nowrap;
  }
  .plan-shot-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }
  .plan-shot-grow {
    flex: 1;
  }
  .plan-shot-fields {
    margin: var(--sp-1) 0 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .plan-shot-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: var(--sp-2);
    align-items: baseline;
  }
  .plan-shot-row dt {
    color: var(--text-muted);
    white-space: nowrap;
  }
  .plan-shot-row dd {
    margin: 0;
    min-width: 0;
    word-break: break-word;
  }
  .plan-shot-ed-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--sp-2);
  }
  .plan-shot-ed-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    color: var(--text-secondary);
  }
  .plan-shot-ed-field input,
  .plan-shot-ed-field textarea {
    box-sizing: border-box;
    width: 100%;
    padding: 3px 6px;
    border: 1px solid var(--border-control);
    border-radius: var(--radius-sm);
    background: var(--surface-0);
    color: var(--text-primary);
    font-family: inherit;
    font-size: var(--fs-xs);
    line-height: 1.4;
  }
  .plan-shot-ed-field textarea {
    resize: vertical;
    min-height: 38px;
    max-height: 120px;
  }
  .plan-shot-ed-field input:focus,
  .plan-shot-ed-field textarea:focus {
    outline: none;
    border-color: var(--border-focus);
  }
  .plan-shot-error {
    color: var(--danger);
  }
  @media (prefers-reduced-motion: reduce) {
    .plan-shot-card,
    .plan-shot-editor {
      transition: none;
    }
  }
</style>
