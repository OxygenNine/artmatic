/**
 * marquee.ts — 框选：在时间轴空白处拖出矩形，选中与它相交的片段。
 *
 * 【与 drag.ts 的差别：没有撤销事务】
 * 框选**不改文档**，改的是选中态（`appState` 上的 UI 状态，不进 store）。
 * 所以这里没有 beginTx / settle 那一套 —— 松手也没有策略要结算。
 *
 * 【监听器挂在 window 上，不用 setPointerCapture】
 * 与 drag.ts 同款理由：拖动期间片段会在 `{#each}` 块里重建，指针捕获随之失效。
 * 挂在 window 上就不依赖任何元素存活。
 *
 * 【命中判定走 DOM 矩形，且与框选框**同一套换算**】
 * `getBoundingClientRect` 已经包含滚动位置、横向缩放（pxPerBeat）与行高
 * （ROW_HEIGHT）三件事。自己从 `t` 反算像素是**第四份**会漂移的真源。
 *
 * ⚠️ 但两边必须换算到**同一个坐标系**：框选框是画在 `.rows` 里的绝对定位元素
 * （内容坐标），所以片段的视口矩形也要过 `toLocal` 才去求交。原来一边用内容
 * 坐标、一边用视口坐标，只要拖动期间时间轴滚动过（边缘自动滚、或者按住拖动时
 * 用滚轮 / 触控板滚了一下），两者就差一个 `scrollLeft` —— 表现是「框住的那批
 * 片段全掉，换成了屏幕上同一块位置里的另外一批」，而且框本身看着还在原地。
 *
 * 【框的起点固定在**内容坐标**】
 * 按下那一刻算出的起点，整次手势不再重算。每帧重算的话，内容一滚动起点就跟着
 * 漂走 —— 已经框住的片段于是「离开视野就丢选中」。
 *
 * 【拖到滚动容器边缘自动滚】
 * 否则框只能覆盖当前可见的那一屏，跨视野多选没有入口。
 *
 * 【点空白 = 取消选择，拖动空白 = 框选】
 * 两者用 4px 阈值区分（与侧栏拖曳排序同值）：以内算单击。单击的「取消选择」
 * 在 pointerdown 就生效（按下去就要有响应，等松手才清是另一种手感），
 * 框选只是把同一件事继续做下去 —— 差别只在有没有画出那个框。
 */
import { statusHint } from '../ui/status-hint.svelte';
import { marqueeHint } from '../ui/hints';

export interface MarqueeBox {
  /** 相对容器的局部坐标（时间轴的内容坐标）。 */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 容器局部坐标下的矩形（左 / 上 / 右 / 下）。 */
interface LocalRect {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface MarqueeOptions {
  /** 起点（client 坐标）。 */
  start: { x: number; y: number };
  /** 按下瞬间的选中集。加选的底、Esc / pointercancel 的恢复点。 */
  selection: readonly string[];
  /** client 坐标 → 框选框所在容器的局部坐标（内容坐标）。 */
  toLocal: (clientX: number, clientY: number) => { x: number; y: number };
  /** 选中集变化。调用方通常直接写 `appState.setClipSelection`。 */
  onSelect: (ids: string[]) => void;
  /** 框选框几何变化（null = 结束）。 */
  onBox: (box: MarqueeBox | null) => void;
  /**
   * 时间轴的滚动容器：指针贴着它的边缘时自动滚。
   *
   * 省略 = 不自动滚（框只能覆盖当前可见区）。用取元素的函数而不是元素本身：
   * 调用方在 `pointerdown` 里拿得到它，但那时是为了起手势，不是为了存引用。
   */
  scrollEl?: () => HTMLElement | null;
}

/** 起手到判定为「拖动」的距离（px）：以内都算单击。 */
const DRAG_THRESHOLD = 4;

/** 边缘自动滚动的触发带宽度（px）与每帧最大步长（px）。 */
const EDGE_ZONE = 28;
const MAX_STEP = 24;

/** 矩形求交（相切也算相交 —— 框住半像素不算命中会让人困惑）。 */
function intersects(a: LocalRect, b: LocalRect): boolean {
  return a.r >= b.l && a.l <= b.r && a.b >= b.t && a.t <= b.b;
}

/**
 * 与框选矩形（**容器局部坐标**）相交的片段 id，按 DOM 顺序（轨道序 → 轨道内序）。
 *
 * 片段的视口矩形也过同一份 `toLocal`，别直接和视口坐标的框去比（见文件头）。
 * 两次换算都在同一帧内完成，所以滚动 / 缩放都不会引入偏差。
 */
function hitsIn(box: LocalRect, toLocal: MarqueeOptions['toLocal']): string[] {
  const out: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('[data-clip-id]')) {
    const r = el.getBoundingClientRect();
    /*
     * 不可见的片段（切到排版 / 调色页时时间轴只是 `display:none`）外框是 0×0，
     * 换算之后会落在视口左上角那一块 —— 拿它求交就是个幽灵命中。
     */
    if (r.width === 0 && r.height === 0) continue;
    const a = toLocal(r.left, r.top);
    const b = toLocal(r.right, r.bottom);
    const local: LocalRect = {
      l: Math.min(a.x, b.x),
      t: Math.min(a.y, b.y),
      r: Math.max(a.x, b.x),
      b: Math.max(a.y, b.y),
    };
    const id = el.dataset.clipId;
    if (id && intersects(local, box)) out.push(id);
  }
  return out;
}

export function startMarquee(e: PointerEvent, opts: MarqueeOptions): void {
  e.preventDefault();
  const pointerId = e.pointerId;
  const startClient = { x: opts.start.x, y: opts.start.y };
  /**
   * 框的起点，**内容坐标**，整次手势固定（见文件头）。
   * 它同时是「框选框」与「命中判定」的锚，两者因此不会各漂各的。
   */
  const anchor = opts.toLocal(startClient.x, startClient.y);
  /** Shift / Ctrl / Cmd = 在已有选择上**加**选，而不是替换。 */
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  const orig = [...opts.selection];
  const base = additive ? orig : [];
  const scroller = opts.scrollEl?.() ?? null;
  let moved = false;
  /** 指针最后的位置（client）：边缘自动滚要靠它判断方向。 */
  let last = { ...startClient };
  /** 自动滚的 rAF 句柄（0 = 没在跑）。 */
  let raf = 0;

  const boxOf = (): LocalRect => {
    const cur = opts.toLocal(last.x, last.y);
    return {
      l: Math.min(anchor.x, cur.x),
      t: Math.min(anchor.y, cur.y),
      r: Math.max(anchor.x, cur.x),
      b: Math.max(anchor.y, cur.y),
    };
  };

  /** 重算框与命中。滚动之后也要走它 —— 指针没动，但它下面的内容动了。 */
  const apply = (): void => {
    const box = boxOf();
    opts.onBox({ x: box.l, y: box.t, w: box.r - box.l, h: box.b - box.t });
    const ids = [...new Set([...base, ...hitsIn(box, opts.toLocal)])];
    opts.onSelect(ids);
    /*
     * 底栏报「框里已经有多少个」：框选唯一看不清的就是「松手会选中几个」
     * （框住的和碰到的不是一回事）。松手后这一层清掉，底栏接着报选中集。
     */
    statusHint.setGesture(marqueeHint(ids.length));
  };

  // 按下即应用一次 base：无修饰键时这就是「点空白取消选择」，
  // 有修饰键时它与当前值相同（调用方判重直接跳过）。
  opts.onSelect(base);

  /** 指针贴着容器的某一侧时，按穿透深度给一步位移（越靠边越快）。 */
  function stepToward(pos: number, near: number, far: number): number {
    if (pos < near + EDGE_ZONE) {
      return -Math.min(MAX_STEP, Math.max(3, (near + EDGE_ZONE - pos) * 0.6));
    }
    if (pos > far - EDGE_ZONE) {
      return Math.min(MAX_STEP, Math.max(3, (pos - (far - EDGE_ZONE)) * 0.6));
    }
    return 0;
  }

  /**
   * 边缘自动滚：每帧滚一点，然后**重算框与命中**。
   *
   * 指针停在边缘不动，内容却在往反方向走 —— 换算成内容坐标之后，框的终点随之前移，
   * 于是「继续往外拖」这件事真的能框到视野外的片段，而且已经框住的一个都不会掉。
   */
  const autoScrollTick = (): void => {
    raf = 0;
    if (!scroller) return;
    const r = scroller.getBoundingClientRect();
    const dx = stepToward(last.x, r.left, r.right);
    const dy = stepToward(last.y, r.top, r.bottom);
    if (!dx && !dy) return;
    const l0 = scroller.scrollLeft;
    const t0 = scroller.scrollTop;
    if (dx) scroller.scrollLeft = l0 + dx;
    if (dy) scroller.scrollTop = t0 + dy;
    const scrolled = scroller.scrollLeft !== l0 || scroller.scrollTop !== t0;
    if (moved) apply();
    // 到底了就不再排下一帧（再排也是空转）；指针一动会重新进来。
    if (scrolled) raf = requestAnimationFrame(autoScrollTick);
  };

  const onMove = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    last = { x: ev.clientX, y: ev.clientY };
    if (!moved) {
      if (Math.hypot(last.x - startClient.x, last.y - startClient.y) < DRAG_THRESHOLD) return;
      moved = true;
    }
    apply();
    if (scroller && !raf) raf = requestAnimationFrame(autoScrollTick);
  };

  const cleanup = (): void => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    opts.onBox(null);
    statusHint.clearGesture();
  };

  /*
   * 松手不需要再结算什么：选择在每次 pointermove 里已经写到最新，
   * 而「点空白取消选择」在按下时就生效了（见开头注释）。
   */
  const onUp = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
  };

  const onCancel = (): void => {
    cleanup();
    opts.onSelect(orig);
  };

  /** Esc 中止这次框选，恢复到按下的那一刻（与片段拖拽的 Esc 同一约定）。 */
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    cleanup();
    opts.onSelect(orig);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey);
}
