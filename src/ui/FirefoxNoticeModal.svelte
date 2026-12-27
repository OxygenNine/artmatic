<script module lang="ts">
  export const FIREFOX_NOTICE_STORAGE_KEY = 'artmatic.firefoxNoticeDismissed';
</script>

<script lang="ts">
  import Modal from './controls/Modal.svelte';
  import Button from './controls/Button.svelte';
  import Checkbox from './controls/Checkbox.svelte';
  import { tr } from '../i18n/index.svelte';

  interface Props {
    onclose: () => void;
  }
  const { onclose }: Props = $props();

  let dismiss = $state(false);

  function finish(): void {
    if (dismiss) {
      try {
        localStorage.setItem(FIREFOX_NOTICE_STORAGE_KEY, '1');
      } catch {
        /* 隐私模式或禁用存储时忽略 */
      }
    }
    onclose();
  }
</script>

<Modal title={tr('app.firefoxNotice.title')} testid="modal-firefox-notice" onclose={finish}>
  <p class="ff-body">{tr('app.firefoxNotice.body')}</p>
  <p class="ff-hint">{tr('app.firefoxNotice.hint')}</p>

  {#snippet footer()}
    <div class="ff-footer">
      <Checkbox
        checked={dismiss}
        label={tr('app.firefoxNotice.dismiss')}
        testid="firefox-notice-dismiss"
        onchange={(v) => (dismiss = v)}
      />
      <Button
        label={tr('app.firefoxNotice.continue')}
        variant="accent"
        testid="firefox-notice-ok"
        onclick={finish}
      />
    </div>
  {/snippet}
</Modal>

<style>
  .ff-body {
    margin: 0 0 8px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--text-primary);
  }
  .ff-hint {
    margin: 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-muted);
  }
  .ff-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    gap: 12px;
  }
</style>
