/**
 * commands.ts — 事务式撤销栈。
 *
 * 移植 angel-echo-splitter store.js 的快照模式（同作者内部移植）：
 * commit 前后各拍一次 JSON 快照，undo/redo 就是快照对换。
 * 工程是纯 JSON（典型 < 100KB），快照的代价远低于维护反向补丁的
 * 正确性风险——命令栈是「错了用户立刻发现」的部件，宁笨勿巧。
 *
 * 拖拽用手势事务：beginTx() 拍一次快照 → pointermove 期间随便改 →
 * endTx() 把整段拖拽 coalesce 成一条撤销记录。
 */

import { getLimits, mbToBytes } from './capacity';

/**
 * 一份快照在堆里的**上界**估算。
 *
 * V8 对含非 Latin-1 字符的字符串按每字符 2 字节存（工程里有中文名就会落进这一支），
 * 所以 `length × 2` 是上界；纯 ASCII 的工程会被高估一倍 —— 方向是安全的：
 * 宁可少留几步，也不要只留一步就撑破预算。
 */
export function snapshotBytes(json: string): number {
  return json.length * 2;
}

/**
 * 字节预算撑破时**至少留几步**。
 *
 * 一条都撤不了比「只能撤两步」糟得多：后者用户看得出规律，前者看起来像撤销坏了。
 */
const MIN_KEPT_STEPS = 2;

export class CommandStack {
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** 事务起点快照栈：支持 savepoint 嵌套（如 Agent 外层事务内嵌套插件事务）。 */
  private txStack: string[] = [];
  /** 与 `txStack` 等长：标记对应层是否开启批处理（跳过逐笔快照与中间通知）。 */
  private txBatchStack: boolean[] = [];
  /* 两个栈的估算字节数，入栈 / 出栈时增量维护 —— 每次裁栈都全量重算会让
   * 大工程的每次 commit 多扫一遍所有快照。 */
  private undoBytes = 0;
  private redoBytes = 0;

  constructor(
    private readonly snapshot: () => string,
    private readonly restore: (json: string) => void,
    private readonly onChange: (label: string) => void,
  ) {}

  /**
 * 单次改动：fn 直接改状态，有变化才入栈。返回是否真的改了。
 *
 * @remarks
 *
 * ## 事务内不入栈
 *
 * `beginTx` 打开时，快照由**整段事务**统一提交（`endTx`）。这里若照旧逐次入栈，
 * 一次「包在事务里的多步操作」会留下 N 条中间记录：撤销一次回到事务起点（看着
 * 对），但再撤一次就落到某个中间态 —— 而那个状态用户从没见过。
 *
 * 现有的手势路径（`timeline/drag.ts`、`QuadHandles`、排版编辑器）在事务里都用
 * `touch()` 直改、不经过 `commit`，所以这条分支只影响「显式用事务包多笔 commit」
 * 的调用方（agent 的一轮对话正是这一类）。
 *
 * `onChange` 仍然每次调用：它只负责通知界面重绘（`ProjectStore` 的 version++），
 * 与「是否入栈」是两件事。事务里也必须让界面跟着动。
 */
  commit(label: string, fn: () => void): boolean {
    if (this.inBatchTx) {
      fn();
      return true;
    }
    const before = this.snapshot();
    fn();
    if (this.snapshot() === before) return false;
    if (this.txStack.length === 0) this.pushUndo(before);
    this.onChange(label);
    return true;
  }

  /** 手势或复合事务开始（支持 savepoint 嵌套）。`batch: true` 时跳过逐笔快照与中间通知，在最外层 `endTx` 统一结算。 */
  beginTx(opts?: { batch?: boolean }): string {
    const snap = this.snapshot();
    this.txStack.push(snap);
    this.txBatchStack.push(opts?.batch === true);
    return snap;
  }

  /**
   * 结束当前事务：
   * - 最外层：若终态相对起点有变化则合并为一条撤销记录并通知变更；
   * - 嵌套层（savepoint）：仅弹出起点而不入栈（撤销记录归外层事务），仍返回是否有变化。
   */
  endTx(label: string): boolean {
    const before = this.txStack.pop();
    this.txBatchStack.pop();
    if (before === undefined) return false;
    if (this.snapshot() === before) return false;
    if (this.txStack.length === 0) {
      this.pushUndo(before);
      this.onChange(label);
    }
    return true;
  }

  /** 中止当前事务（或嵌套 savepoint）：回滚到本层 `beginTx` 的起点快照。 */
  cancelTx(): void {
    const before = this.txStack.pop();
    this.txBatchStack.pop();
    if (before !== undefined) this.restore(before);
  }

  get inTx(): boolean {
    return this.txStack.length > 0;
  }

  get inBatchTx(): boolean {
    return this.txBatchStack.some(Boolean);
  }

  /**
   * 清空两个栈。**载入另一份工程时必须调**：
   * 「撤销回上一个打开过的工程」是没人想要的行为，而且栈里躺的是
   * 上一份工程的快照，撤销会把两份工程的片段混在一起 ——
   * 那种损坏很难归因，因为每一步看起来都合法。
   */
  reset(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.undoBytes = 0;
    this.redoBytes = 0;
    this.txStack.length = 0;
    this.txBatchStack.length = 0;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const before = this.undoStack.pop();
    if (before === undefined) return false;
    this.undoBytes -= snapshotBytes(before);
    const cur = this.snapshot();
    this.redoStack.push(cur);
    this.redoBytes += snapshotBytes(cur);
    this.restore(before);
    this.trim();
    this.onChange('undo');
    return true;
  }

  redo(): boolean {
    const after = this.redoStack.pop();
    if (after === undefined) return false;
    this.redoBytes -= snapshotBytes(after);
    const cur = this.snapshot();
    this.undoStack.push(cur);
    this.undoBytes += snapshotBytes(cur);
    this.restore(after);
    this.trim();
    this.onChange('redo');
    return true;
  }

  /**
   * 入栈并把两个栈夹回上限。
   *
   * 上限**每次入栈时读**（`limits.undoSteps` / `limits.undoBudgetMB`，按可用内存
   * 派生）而不是构造时抄一份：每条记录是一份**整工程快照**，所以「能存几步」是
   * 内存量的函数，而工程大小会随编辑增长 —— 构造时定死的话，一个排版多、
   * 曲线密的工程会悄悄把内存吃掉（80 步 × 5 MB = 400 MB），而用户只看到「还能撤」。
   *
   * 两条判据是**并列**的：步数管「最多几步」，字节管「最坏占多少堆」。小工程
   * 撞的是步数，大工程撞的是字节 —— 后者才是那个会真的把内存吃掉的路径。
   */
  private pushUndo(before: string): void {
    this.undoStack.push(before);
    this.undoBytes += snapshotBytes(before);
    this.redoStack.length = 0;
    this.redoBytes = 0;
    this.trim();
  }

  /**
   * 从最老的一端丢到两条上限都满足为止（保底 `MIN_KEPT_STEPS` 条）。
   *
   * redo 那一侧同样要裁：`undo()` 会把「当前状态」压进 redo，反复撤销 + 重做
   * 在大工程里一样能攒出几百 MB。丢的也是**最远程**的那几步重做
   * （`redoStack[0]` 是下一步之后最深的那个状态），近处的那几步保留 ——
   * 「刚撤掉的这一步能重做」比「撤到底之后能一路重做回去」重要。
   */
  private trim(): void {
    const { undoSteps, undoBudgetMB } = getLimits();
    const budget = mbToBytes(undoBudgetMB);
    while (this.undoStack.length > undoSteps) {
      this.undoBytes -= snapshotBytes(this.undoStack.shift()!);
    }
    while (this.undoBytes > budget && this.undoStack.length > MIN_KEPT_STEPS) {
      this.undoBytes -= snapshotBytes(this.undoStack.shift()!);
    }
    while (this.redoBytes > budget && this.redoStack.length > MIN_KEPT_STEPS) {
      this.redoBytes -= snapshotBytes(this.redoStack.shift()!);
    }
  }

  /**
   * 诊断读数：当前栈深、生效的步数上限与**估算占用**。
   *
   * `bytes` 是估算值（见 `snapshotBytes`），不是 `performance.memory` 的读数 ——
   * 后者只统计整个 JS 堆，无法归因到撤销栈。
   */
  depth(): { undo: number; redo: number; max: number; bytes: number; budgetBytes: number } {
    return {
      undo: this.undoStack.length,
      redo: this.redoStack.length,
      max: getLimits().undoSteps,
      bytes: this.undoBytes + this.redoBytes,
      budgetBytes: mbToBytes(getLimits().undoBudgetMB),
    };
  }
}
