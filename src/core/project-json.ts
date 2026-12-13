/**
 * project-json.ts — 工程数据的 JSON 编解码（**落盘 / 快照 / 草稿 / 打包 / CLI 的唯一出口**）。
 *
 * 为什么不能直接 `JSON.stringify`：`AnimTiming.iterations` 用 `Infinity` 表示循环，
 * 而 JSON 没有 Infinity —— `JSON.stringify(Infinity)` 是 `null`。null 进了
 * `animation` 简写会变成 `animation-iteration-count: 0`，整条动画不生效；
 * 而它只在**快照往返**里出现，所以表现是「撤销一次，元素就不动了」。
 *
 * 约定：工程 JSON 里写 `"infinite"`（与 CSS 关键字、agent 读回形状同名），
 * 读回还原成 Infinity。旧工程 / 旧快照里已经变成 null 的 iterations 也在这里
 * 修回 Infinity —— 有限次数序列化出来就是数字，null 只可能来自 Infinity。
 *
 * ⚠️ 绕过这里的一次裸 `JSON.parse` 就能把循环重新变成 null。
 * 新增读写工程的路径时先问一句：它是不是也该走这两个函数？
 */

/** 工程 JSON 里的「无限循环」写法。 */
export const PROJECT_ITERATIONS_INFINITE = 'infinite';

/**
 * 这个对象是不是一个动画条目（用来区分**算法参数里的同名 `iterations`**：
 * `newton` / `mandelbrot` 等也有这个键，但它们是普通数字，不是循环次数）。
 */
function isAnimationTiming(node: unknown): node is Record<string, unknown> {
  const kind = (node as { kind?: unknown } | null | undefined)?.kind;
  return kind === 'tracks' || kind === 'preset' || kind === 'custom';
}

/** 工程 → JSON 文本。`space` 与 `JSON.stringify` 同义。 */
export function stringifyProject(value: unknown, space?: number): string {
  return JSON.stringify(
    value,
    function (this: unknown, key: string, v: unknown): unknown {
      if (key !== 'iterations' || !isAnimationTiming(this)) return v;
      // null 是旧快照 / 旧工程把 Infinity 丢掉的痕迹，按原意写回循环。
      if (v === Infinity || v === null) return PROJECT_ITERATIONS_INFINITE;
      return v;
    },
    space,
  );
}

/**
 * 先 `JSON.parse`，再走一趟**解析后**的修复。
 *
 * 为什么修复不放在 reviver 里：reviver 处理 `iterations` 时，同一个动画对象的
 * `kind` 可能还没轮到（键序里 `iterations` 在 `kind` 之前），拿不到上下文就只能
 * 按键名盲改 —— 那样会误伤算法参数里的 `iterations`。解析完整棵树再按 `kind`
 * 找动画条目，判定才可靠。
 */
export function parseProject(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  reviveAnimationIterations(parsed);
  return parsed;
}

function reviveAnimationIterations(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) reviveAnimationIterations(item);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (isAnimationTiming(rec)) {
    // `null`：旧数据；`'infinite'`：新数据（也接受手写 JSON）。
    if (rec.iterations === null || rec.iterations === PROJECT_ITERATIONS_INFINITE) {
      rec.iterations = Infinity;
    }
  }
  for (const v of Object.values(rec)) reviveAnimationIterations(v);
}
