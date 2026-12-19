/**
 * three-state.svelte.ts — 操控页的会话级 UI 状态。
 *
 * 只存「当前选中的控件 id」：不属于工程内容，不进撤销栈，也不落盘。
 * 离开页面或切换片段时由 `ThreeEditor` 清空。
 */

class ThreePageState {
  selectedControl = $state<string | null>(null);

  select(id: string | null): void {
    if (this.selectedControl !== id) this.selectedControl = id;
  }

  reset(): void {
    this.selectedControl = null;
  }
}

export const threePage = new ThreePageState();
