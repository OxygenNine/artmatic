<script lang="ts">
  /**
   * CropLayer — 图片元素的**拖拽裁剪**手势层。
   *
   * 进入裁剪模式后它盖在元素框上（含 `frame.rot` 旋转，与图片画出来的范围
   * 一致）：在图片上拖出一个矩形，松开即把图片**缩到裁剪区域** ——
   * 新 frame = 拖出的框，新 crop = 框对应的源图矩形（纯几何在
   * `typography/image-geometry.ts::cropImageToBox`）。
   *
   * 坐标全在**元素局部 px** 里算（`docToLocal` 反转旋转与平移），再把预览框
   * 乘 zoom 画在同一层里：旋转过的图片上拖动也只走这一套换算，不会出现
   * 「预览框与指针错开」。
   */
  import { docToLocal } from '../../typography/geometry';
  import type { ImageElement } from '../../typography/document';
  import type { LocalCropBox } from '../../typography/image-geometry';

  interface Props {
    el: ImageElement;
    /** 元素在屏幕上的框（`screenFrame`，已含镜头视差与旋转），文档坐标。 */
    rect: { x: number; y: number; w: number; h: number; rot: number };
    zoom: number;
    /**
     * client 坐标 → 元素**基础**文档坐标（`toDocOf(el.id)`：已反转镜头视差）。
     * 与 `el.frame` 同一个空间，`docToLocal(el.frame, …)` 才能得到局部 px。
     */
    toDoc: (e: PointerEvent) => { x: number; y: number };
    /** 确认裁剪（元素局部 px 矩形）。 */
    onapply: (box: LocalCropBox) => void;
  }
  const { el, rect, zoom, toDoc, onapply }: Props = $props();

  let box = $state<LocalCropBox | null>(null);
  let detach: (() => void) | null = null;

  const rotCss = $derived(rect.rot ? `rotate(${(rect.rot * 180) / Math.PI}deg)` : undefined);

  /** 预览框的屏幕位置（层内坐标 = 局部 px ÷ 基础框尺寸 × 屏幕框尺寸 × zoom）。 */
  const preview = $derived.by(() => {
    if (!box) return null;
    const x0 = Math.min(box.x0, box.x1);
    const x1 = Math.max(box.x0, box.x1);
    const y0 = Math.min(box.y0, box.y1);
    const y1 = Math.max(box.y0, box.y1);
    const kx = (rect.w / Math.max(1, el.frame.w)) * zoom;
    const ky = (rect.h / Math.max(1, el.frame.h)) * zoom;
    return {
      left: `${x0 * kx}px`,
      top: `${y0 * ky}px`,
      width: `${(x1 - x0) * kx}px`,
      height: `${(y1 - y0) * ky}px`,
    };
  });

  function clampLocal(p: { x: number; y: number }): { x: number; y: number } {
    return {
      x: Math.min(el.frame.w, Math.max(0, p.x)),
      y: Math.min(el.frame.h, Math.max(0, p.y)),
    };
  }

  function localAt(e: PointerEvent): { x: number; y: number } {
    return clampLocal(docToLocal(el.frame, toDoc(e)));
  }

  function cleanup(): void {
    detach?.();
    detach = null;
  }

  function down(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();
    const start = localAt(e);
    box = { x0: start.x, y0: start.y, x1: start.x, y1: start.y };

    const move = (ev: PointerEvent): void => {
      if (!box) return;
      const p = localAt(ev);
      box = { ...box, x1: p.x, y1: p.y };
    };
    const up = (): void => {
      const done = box;
      cleanup();
      box = null;
      if (!done) return;
      const w = Math.abs(done.x1 - done.x0);
      const h = Math.abs(done.y1 - done.y0);
      // 屏幕 px 至少 6px：手抖一下不该把图片裁成一条线。
      if (w * zoom < 6 || h * zoom < 6) return;
      onapply({
        x0: Math.min(done.x0, done.x1),
        y0: Math.min(done.y0, done.y1),
        x1: Math.max(done.x0, done.x1),
        y1: Math.max(done.y0, done.y1),
      });
    };
    const cancel = (): void => {
      cleanup();
      box = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
    detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }

  $effect(() => () => cleanup());
</script>

<!-- 外层只负责定位到元素在屏幕上的框（含镜头视差）。 -->
<div
  class="crop-hit"
  style:left={`${rect.x * zoom}px`}
  style:top={`${rect.y * zoom}px`}
  style:width={`${rect.w * zoom}px`}
  style:height={`${rect.h * zoom}px`}
  style:transform={rotCss}
  role="presentation"
  data-testid="typo-crop-layer"
  onpointerdown={down}
>
  {#if preview}
    <i class="crop-box" style:left={preview.left} style:top={preview.top} style:width={preview.width} style:height={preview.height}></i>
  {/if}
</div>

<style>
  .crop-hit {
    position: absolute;
    transform-origin: 50% 50%;
    pointer-events: auto;
    cursor: crosshair;
    outline: 1px solid var(--accent);
    overflow: hidden;
  }
  .crop-box {
    position: absolute;
    border: 1px dashed var(--accent);
    box-shadow: 0 0 0 9999px color-mix(in srgb, #000 42%, transparent);
    pointer-events: none;
  }
</style>
