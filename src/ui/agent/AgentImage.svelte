<script lang="ts">
  /**
   * AgentImage — base64 图片的惰性 objectURL 视图。
   *
   * 不再把 `data:image/png;base64,...`（单张 1–3 MB）直接塞进 DOM：
   *  - 挂载时解成 Blob + objectURL，销毁 / 换图时 revoke（不永久钉着字节）；
   *  - `loading="lazy" decoding="async"` 让滚动区外的历史图片不抢主线程；
   *  - 显示尺寸交给调用方的 CSS 封顶，解码尺寸不必等于显示尺寸。
   */
  interface Props {
    base64: string;
    mimeType: string;
    alt?: string;
  }
  let { base64, mimeType, alt = '' }: Props = $props();

  let url = $state('');

  function decode(b64: string): Uint8Array<ArrayBuffer> {
    const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
    const bin = atob(clean);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  $effect(() => {
    if (!base64) return;
    let next = '';
    try {
      next = URL.createObjectURL(new Blob([decode(base64)], { type: mimeType || 'image/png' }));
    } catch {
      next = '';
    }
    url = next;
    return () => {
      if (next) URL.revokeObjectURL(next);
    };
  });
</script>

{#if url}
  <img src={url} {alt} loading="lazy" decoding="async" />
{/if}
