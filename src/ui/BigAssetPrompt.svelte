<script lang="ts">
  /**
   * BigAssetPrompt — 单条图片 / 音频超过 `capacity.inlineAssetMB` 时问一句。
   *
   * 为什么需要它：这两类素材**没有**流式解码可用（`decodeAudioData` /
   * `createImageBitmap` 吃的就是整块 buffer），所以「整份进内存」是固有代价。
   * 代价本身不是问题，**静默**才是：一个 300 MB 的 WAV 拖进来，界面上只多了一行
   * 素材，用户无从知道刚才发生了什么、也没法让它别复制一份进工程。
   *
   * 两个按钮都不阻塞任何事：素材已经登记、片段也已经建好，这里问的只是
   * 「工程里那份副本要不要换成引用」—— 取消的代价为零，所以默认收起来是对的。
   */
  import ConfirmDialog from './ConfirmDialog.svelte';
  import { appState } from './app-state.svelte';
  import { relinkAsset } from './project-actions';
  import { formatBytes } from '../core/format';
  import { tr } from '../i18n/index.svelte';

  const ask = $derived(appState.pendingBigAssets[0] ?? null);

  /**
   * 出队。**先出队再动手**：重新链接会弹系统文件选择器，那期间键盘与点击
   * 仍然可能落回这里 —— 留着的话同一个问题会被问第二次。
   */
  function done(): void {
    appState.pendingBigAssets = appState.pendingBigAssets.slice(1);
  }

  async function link(): Promise<void> {
    const a = ask;
    done();
    // 只接受内容相同的文件（指纹比对在 relinkAsset 里），选错会报一句 mismatch。
    if (a) await relinkAsset(a.assetId);
  }
</script>

{#if ask}
  <ConfirmDialog
    title={tr('pool.bigAssetTitle', { name: ask.name })}
    message={tr('pool.bigAssetBody', { size: formatBytes(ask.bytes) })}
    confirmLabel={tr('pool.bigAssetLink')}
    cancelLabel={tr('pool.bigAssetKeep')}
    testid="asset-big-prompt"
    onconfirm={link}
    oncancel={done}
  />
{/if}
