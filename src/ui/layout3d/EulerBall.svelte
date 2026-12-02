<script lang="ts">
  /**
   * EulerBall — 相机角度球（设计图见 `.workbuddy/user-ui-design/euler_controller.png`）。
   *
   * 三样东西住在同一个 SVG 里，因为它们必须共用一套投影：
   *  - **球面**：拖动 = 绕目标点转相机；点六个方向的顶点 = 对齐到该轴。
   *  - **滚转环**：球外的一整圈环，手柄跟着 `roll` 走；拖环或拖手柄都改滚转。
   *  - **FOV 弧**：球外下方的一段弧，手柄跟着 `fov` 走；正交时变灰（此时 FOV
   *    不参与投影，改它没有意义）。
   *
   * 不 import three：投影只需要相机的位置 / 目标 / 滚转，手算 3×3 比拉一整套
   * 三维库进来便宜，而且这段逻辑可以脱离 WebGL 读（面板里没有渲染器时也要能画）。
   *
   * ## 手柄必须能拖
   *
   * 手柄是**实心圆**，默认会吃掉 pointerdown（SVG 里 fill 区域命中）。第一版没给
   * 它挂事件，于是「只能看到手柄、拖不动」—— 球面与弧本身是能拖的，反而让人以为
   * 是手柄坏了。所以手柄与环的命中区共用同一组 handler。
   */
  import type { LayoutCameraSettings } from '../../layout3d/document';
  import { tr } from '../../i18n/index.svelte';
  import { layoutUi } from './layout-state.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    camera: LayoutCameraSettings;
    onCamera: (patch: Partial<LayoutCameraSettings>, live: boolean) => void;
    /** 只读（导出预览里用）。 */
    readonly?: boolean;
  }
  const { camera, onCamera, readonly = false }: Props = $props();

  const R = 58;
  const C = 88;
  /* 滚转环与 FOV 弧之间留 12px：两个命中区各 10px 宽，再近就会互相抢拖动。 */
  const ROLL_R = 70;
  const FOV_R = 82;

  /*
   * 角度一律用**屏幕角度**（度，从 +X 顺时针，y 向下）：0° 在右、90° 在下、
   * 180° 在左、270° 在上。之前这里混用了两套约定（画手柄用 y 向上的数学角、
   * 拖拽用 `Math.atan2(clientY, clientX)` 的屏幕角），结果是**手柄跟着指针反向跑**。
   */
  /** FOV 弧：左端 = 最小 FOV，右端 = 最大 FOV，弧在球的下方（下凸）。 */
  const FOV_LEFT = 135;
  const FOV_RIGHT = 45;
  const FOV_SPAN = FOV_LEFT - FOV_RIGHT;

  interface Vec {
    x: number;
    y: number;
    z: number;
  }

  function norm(v: Vec): Vec {
    const n = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / n, y: v.y / n, z: v.z / n };
  }
  function cross(a: Vec, b: Vec): Vec {
    return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
  }
  function dot(a: Vec, b: Vec): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  }

  /** 相机基：右 / 上 / 视线（世界坐标）。滚转把右与上绕视线转。 */
  const basis = $derived.by(() => {
    const f = norm({
      x: camera.target[0] - camera.pos[0],
      y: camera.target[1] - camera.pos[1],
      z: camera.target[2] - camera.pos[2],
    });
    let r = norm(cross(f, { x: 0, y: 1, z: 0 }));
    if (Math.hypot(r.x, r.y, r.z) < 1e-6) r = { x: 1, y: 0, z: 0 };
    let u = cross(r, f);
    const roll = (camera.roll * Math.PI) / 180;
    const c = Math.cos(roll);
    const s = Math.sin(roll);
    const r2 = { x: r.x * c + u.x * s, y: r.y * c + u.y * s, z: r.z * c + u.z * s };
    const u2 = { x: u.x * c - r.x * s, y: u.y * c - r.y * s, z: u.z * c - r.z * s };
    r = r2;
    u = u2;
    return { r, u, f };
  });

  const AXES: { axis: Vec; name: string; color: string }[] = [
    { axis: { x: 1, y: 0, z: 0 }, name: '+X', color: '#3b82f6' },
    { axis: { x: -1, y: 0, z: 0 }, name: '-X', color: '#3b82f6' },
    { axis: { x: 0, y: 1, z: 0 }, name: '+Y', color: '#22c55e' },
    { axis: { x: 0, y: -1, z: 0 }, name: '-Y', color: '#22c55e' },
    { axis: { x: 0, y: 0, z: 1 }, name: '+Z', color: '#ef4444' },
    { axis: { x: 0, y: 0, z: -1 }, name: '-Z', color: '#ef4444' },
  ];

  interface Proj {
    name: string;
    color: string;
    axis: Vec;
    x: number;
    y: number;
    depth: number;
  }

  const dots = $derived(
    AXES.map(({ axis, name, color }): Proj => {
      const b = basis;
      return {
        name,
        color,
        axis,
        x: C + dot(axis, b.r) * R,
        y: C - dot(axis, b.u) * R,
        depth: dot(axis, b.f),
      };
    }),
  );

  const arms = $derived(
    dots
      .filter((d) => d.name.startsWith('+'))
      .map((d) => {
        const b = basis;
        return {
          name: d.name,
          color: d.color,
          x2: C + dot(d.axis, b.r) * R,
          y2: C - dot(d.axis, b.u) * R,
          behind: dot(d.axis, b.f) > 0.05,
        };
      }),
  );

  /* --------------------------------------------------------------- 手柄位置 */

  const pol = (r: number, deg: number): { x: number; y: number } => ({
    x: C + Math.cos((deg * Math.PI) / 180) * r,
    y: C + Math.sin((deg * Math.PI) / 180) * r,
  });

  /** 从 `from` 到 `to` 的弧（自动选短的那一边，sweep 跟着方向走）。 */
  function arcPath(r: number, from: number, to: number): string {
    let delta = to - from;
    while (delta <= -180) delta += 360;
    while (delta > 180) delta -= 360;
    const a0 = pol(r, from);
    const a1 = pol(r, to);
    return `M ${a0.x} ${a0.y} A ${r} ${r} 0 ${Math.abs(delta) > 180 ? 1 : 0} ${delta >= 0 ? 1 : 0} ${a1.x} ${a1.y}`;
  }

  /** 滚转手柄：0° 在正上方（270°），正滚转 = 屏幕上逆时针。 */
  const rollAngle = $derived(270 - camera.roll);
  const rollHandle = $derived(pol(ROLL_R, rollAngle));

  /** 已转过的区间（0 → 当前），用主题色画成进度环。 */
  const rollProgress = $derived(arcPath(ROLL_R, 270, rollAngle));

  /** FOV 手柄：1..160 映射到弧的左端 → 右端。 */
  const fovAngle = $derived(
    FOV_LEFT - ((Math.max(1, Math.min(160, camera.fov)) - 1) / 159) * FOV_SPAN,
  );
  const fovHandle = $derived(pol(FOV_R, fovAngle));
  const fovArc = $derived(arcPath(FOV_R, FOV_LEFT, FOV_RIGHT));

  /* --------------------------------------------------------------- 拖动 */

  let mode = $state<'orbit' | 'roll' | 'fov' | null>(null);
  let start = { x: 0, y: 0, roll: 0, fov: 0, theta: 0, phi: 0, dist: 1, angle: 0 };
  let hover = $state<string | null>(null);

  /** 指针相对球心的角度（度）。环的拖动全靠它，所以从一开始就按屏幕坐标算。 */
  function angleOf(ev: PointerEvent): number {
    const svg = (ev.currentTarget as SVGElement).ownerSVGElement;
    const r = (svg ?? (ev.currentTarget as SVGElement)).getBoundingClientRect();
    const cx = r.left + (C / 176) * r.width;
    const cy = r.top + (C / 176) * r.height;
    return (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI;
  }

  function begin(ev: PointerEvent, m: 'orbit' | 'roll' | 'fov'): void {
    if (readonly) return;
    ev.preventDefault();
    ev.stopPropagation();
    (ev.currentTarget as Element).setPointerCapture?.(ev.pointerId);
    mode = m;
    const dx = camera.pos[0] - camera.target[0];
    const dy = camera.pos[1] - camera.target[1];
    const dz = camera.pos[2] - camera.target[2];
    const dist = Math.max(1e-3, Math.hypot(dx, dy, dz));
    start = {
      x: ev.clientX,
      y: ev.clientY,
      roll: camera.roll,
      fov: camera.fov,
      theta: Math.atan2(dx, dz),
      phi: Math.acos(Math.max(-1, Math.min(1, dy / dist))),
      dist,
      angle: angleOf(ev),
    };
    layoutUi.beginGesture();
  }

  function move(ev: PointerEvent): void {
    if (!mode) return;
    if (mode === 'orbit') {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      const theta = start.theta - dx * 0.01;
      const phi = Math.max(0.03, Math.min(Math.PI - 0.03, start.phi - dy * 0.01));
      onCamera({
        pos: [
          camera.target[0] + start.dist * Math.sin(phi) * Math.sin(theta),
          camera.target[1] + start.dist * Math.cos(phi),
          camera.target[2] + start.dist * Math.sin(phi) * Math.cos(theta),
        ],
      }, true);
      return;
    }
    // `angleOf` 与 `pol` 同为屏幕角度（顺时针为正），所以 delta > 0 = 指针顺时针走
    let delta = angleOf(ev) - start.angle;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    if (mode === 'roll') {
      /*
       * 顺时针拖 = 画面顺时针转：`camera.rotateZ(roll)` 在视线朝 -Z 时正角度是
       * 逆时针，所以顺时针要**减** roll；而手柄角度 = 270 - roll 正好顺时针跟着走。
       */
      let roll = start.roll - delta;
      while (roll > 180) roll -= 360;
      while (roll < -180) roll += 360;
      onCamera({ roll }, true);
    } else {
      // 沿弧向右拖（屏幕角度减小）= FOV 变大
      const fov = Math.max(1, Math.min(160, start.fov - (delta * 159) / FOV_SPAN));
      onCamera({ fov }, true);
    }
  }

  function end(ev: PointerEvent): void {
    if (!mode) return;
    (ev.currentTarget as Element).releasePointerCapture?.(ev.pointerId);
    mode = null;
    layoutUi.endGesture('l3d.insp.camera');
  }

  function snap(axis: Vec): void {
    if (readonly) return;
    const dist = Math.max(1e-3, Math.hypot(
      camera.pos[0] - camera.target[0],
      camera.pos[1] - camera.target[1],
      camera.pos[2] - camera.target[2],
    ));
    onCamera({
      pos: [
        camera.target[0] + axis.x * dist,
        camera.target[1] + axis.y * dist,
        camera.target[2] + axis.z * dist,
      ],
    }, false);
  }

  function toggleOrtho(): void {
    onCamera({ ortho: !camera.ortho }, false);
  }

  function reset(): void {
    onCamera({ roll: 0, fov: 70 }, false);
  }
</script>

<div class="ball-wrap">
  <svg
    class="ball"
    class:readonly
    viewBox="0 0 176 176"
    role="group"
    aria-label="Euler"
    data-testid="l3d-euler-ball"
  >
    <!-- 球面（拖 = 转相机）。半透明：底下的画面要能透出来 -->
    <circle
      class="sphere"
      cx={C}
      cy={C}
      r={R}
      role="button"
      tabindex="-1"
      aria-label={tr('l3d.ball.title')}
      onpointerdown={(e) => begin(e, 'orbit')}
      onpointermove={move}
      onpointerup={end}
      onpointercancel={end}
    />

    {#each arms as arm (arm.name)}
      <line
        class="arm"
        class:behind={arm.behind}
        x1={C}
        y1={C}
        x2={arm.x2}
        y2={arm.y2}
        stroke={arm.color}
      />
    {/each}

    {#each dots as d (d.name)}
      <circle
        class="dot"
        class:back={d.depth > 0.05}
        class:hot={hover === d.name}
        cx={d.x}
        cy={d.y}
        r={5}
        fill={d.color}
        role="button"
        tabindex="-1"
        aria-label={d.name}
        data-testid={`l3d-axis-${d.name}`}
        onpointerenter={() => (hover = d.name)}
        onpointerleave={() => (hover = null)}
        onpointerdown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onclick={() => snap(d.axis)}
        onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && snap(d.axis)}
      />
    {/each}

    <!-- 滚转环：整圈，手柄跟着 roll 走 -->
    <circle class="ring" cx={C} cy={C} r={ROLL_R} />
    <!-- 已转过的区间：主题色填充（0° → 当前），一眼看得出滚了多少 -->
    <path class="ring-progress" d={rollProgress} />
    <circle
      class="ring-hit"
      cx={C}
      cy={C}
      r={ROLL_R}
      tabindex="-1"
      role="slider"
      aria-label={tr('l3d.ball.roll')}
      aria-valuenow={Math.round(camera.roll)}
      onpointerdown={(e) => begin(e, 'roll')}
      onpointermove={move}
      onpointerup={end}
      onpointercancel={end}
    />
    <circle class="tick" cx={C} cy={C - ROLL_R} r={2} />
    <circle
      class="handle"
      class:grab={mode === 'roll'}
      cx={rollHandle.x}
      cy={rollHandle.y}
      r={5}
      tabindex="-1"
      role="slider"
      aria-label={tr('l3d.ball.roll')}
      aria-valuenow={Math.round(camera.roll)}
      data-testid="l3d-roll-handle"
      onpointerdown={(e) => begin(e, 'roll')}
      onpointermove={move}
      onpointerup={end}
      onpointercancel={end}
    />

    <!-- FOV 弧：手柄跟着 fov 走 -->
    <path class="ring" class:dim={camera.ortho} d={fovArc} />
    <path
      class="ring-hit"
      class:off={camera.ortho}
      d={fovArc}
      tabindex="-1"
      role="slider"
      aria-label={tr('l3d.ball.fov')}
      aria-valuenow={Math.round(camera.fov)}
      onpointerdown={(e) => !camera.ortho && begin(e, 'fov')}
      onpointermove={move}
      onpointerup={end}
      onpointercancel={end}
    />
    <circle
      class="handle small"
      class:dim={camera.ortho}
      class:grab={mode === 'fov'}
      cx={fovHandle.x}
      cy={fovHandle.y}
      r={4}
      tabindex="-1"
      role="slider"
      aria-label={tr('l3d.ball.fov')}
      aria-valuenow={Math.round(camera.fov)}
      data-testid="l3d-fov-handle"
      onpointerdown={(e) => !camera.ortho && begin(e, 'fov')}
      onpointermove={move}
      onpointerup={end}
      onpointercancel={end}
    />
  </svg>

  <!--
    正交开关 / 归位：**只留图标**（设计图里那两个按钮没有底色圆盘）。
    SVG 里塞 Lucide 要 `<foreignObject>`（缩放下字体会糊），所以是两个
    绝对定位的按钮 —— 顺带拿到 hover / 焦点环。
  -->
  <button
    class="chip-btn"
    class:on={camera.ortho}
    aria-label={tr('l3d.ball.ortho')}
    aria-pressed={camera.ortho}
    title={tr('l3d.ball.ortho')}
    data-testid="l3d-ortho"
    onclick={toggleOrtho}
  >
    <Icon name="box" size={15} />
  </button>
  <button
    class="chip-btn right"
    aria-label={tr('l3d.ball.reset')}
    title={tr('l3d.ball.reset')}
    data-testid="l3d-reset"
    onclick={reset}
  >
    <Icon name="rotate-cw" size={15} />
  </button>

  <div class="readout">
    {tr('l3d.ball.roll')} {Math.round(camera.roll)}° · FOV {camera.ortho ? '—' : `${Math.round(camera.fov)}°`}
  </div>
</div>

<style>
  .ball-wrap {
    position: relative;
    width: 176px;
    height: 176px;
  }
  .ball {
    width: 176px;
    height: 176px;
    display: block;
    touch-action: none;
    user-select: none;
  }
  .sphere {
    /* 半透明：球下面就是画面本身，遮住它等于在最该看画面的位置挡一块板 */
    fill: var(--surface-0);
    fill-opacity: 0.35;
    stroke: var(--border);
    stroke-opacity: 0.8;
    stroke-width: 1;
    cursor: grab;
  }
  .sphere:active {
    cursor: grabbing;
  }
  .arm {
    stroke-width: 2;
    stroke-linecap: round;
    opacity: 0.95;
    pointer-events: none;
  }
  .arm.behind {
    opacity: 0.35;
    stroke-dasharray: 3 3;
  }
  .dot {
    stroke: var(--surface-0);
    stroke-width: 1.5;
    cursor: pointer;
  }
  .dot.back {
    opacity: 0.45;
  }
  .dot.hot {
    r: 6.5;
  }
  .ring {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 1.5;
    stroke-linecap: round;
    pointer-events: none;
  }
  .ring.dim {
    opacity: 0.3;
  }
  .ring-progress {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2.5;
    stroke-linecap: round;
    pointer-events: none;
  }
  .ring-hit {
    fill: none;
    stroke: transparent;
    stroke-width: 14;
    cursor: ew-resize;
  }
  .ring-hit.off {
    cursor: not-allowed;
  }
  .handle {
    fill: var(--accent);
    stroke: var(--surface-0);
    stroke-width: 1.5;
    cursor: grab;
  }
  .handle.small {
    fill: var(--text-secondary);
  }
  .handle.dim {
    opacity: 0.3;
  }
  .handle.grab {
    cursor: grabbing;
  }
  .tick {
    fill: var(--border-strong);
    pointer-events: none;
  }
  .chip-btn {
    position: absolute;
    left: 2px;
    top: 138px;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .chip-btn.right {
    left: auto;
    right: 2px;
  }
  .chip-btn:hover {
    color: var(--text-primary);
  }
  .chip-btn.on {
    color: var(--accent);
  }
  .readout {
    position: absolute;
    left: 0;
    right: 0;
    bottom: -12px;
    text-align: center;
    color: var(--text-muted);
    font-size: 9px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
</style>
