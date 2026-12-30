import { describe, expect, it } from 'vitest';
import { CommandStack } from '../../src/core/commands';
import { ProjectStore } from '../../src/core/project-store';
import { createBlankProject } from '../../src/core/demo-project';

describe('CommandStack savepoint nesting', () => {
  it('内层 savepoint 取消只回滚到内层起点，不破坏外层事务', () => {
    let state = { count: 0, note: 'init' };
    const stack = new CommandStack(
      () => JSON.stringify(state),
      (json) => {
        state = JSON.parse(json) as typeof state;
      },
      () => {},
    );

    stack.beginTx();
    stack.commit('outer-1', () => {
      state.count = 1;
    });

    // 内层失败回滚
    stack.beginTx();
    stack.commit('inner-fail', () => {
      state.count = 99;
      state.note = 'broken';
    });
    stack.cancelTx();

    expect(state).toEqual({ count: 1, note: 'init' });
    expect(stack.inTx).toBe(true);
    expect(stack.depth().undo).toBe(0);

    // 内层成功合并进外层，仍不单独入栈
    stack.beginTx();
    stack.commit('inner-ok', () => {
      state.count = 2;
    });
    expect(stack.endTx('inner')).toBe(true);
    expect(stack.depth().undo).toBe(0);

    // 外层结束只产生一条 undo 记录
    expect(stack.endTx('outer')).toBe(true);
    expect(stack.depth().undo).toBe(1);
    expect(state).toEqual({ count: 2, note: 'init' });

    expect(stack.undo()).toBe(true);
    expect(state).toEqual({ count: 0, note: 'init' });
  });

  it('ProjectStore 嵌套事务回滚精确恢复 docVersion', () => {
    const store = new ProjectStore(createBlankProject());
    const v0 = store.docVersion;

    store.beginTx();
    store.commit('outer', (p) => {
      p.name = 'Outer';
    });
    const v1 = store.docVersion;
    expect(v1).toBeGreaterThan(v0);

    store.beginTx();
    store.commit('inner', (p) => {
      p.name = 'Inner Broken';
    });
    expect(store.project.name).toBe('Inner Broken');
    store.cancelTx();

    expect(store.project.name).toBe('Outer');
    expect(store.docVersion).toBe(v1);
    expect(store.inTx).toBe(true);

    expect(store.endTx('outer')).toBe(true);
    expect(store.project.name).toBe('Outer');
    expect(store.undo()).toBe(true);
    expect(store.project.name).not.toBe('Outer');
  });

  it('batch 事务跳过逐笔快照与中间通知，仅在 endTx 统一结算并支持回滚', () => {
    let state = { n: 0 };
    let snapshots = 0;
    let notifies = 0;
    const stack = new CommandStack(
      () => {
        snapshots++;
        return JSON.stringify(state);
      },
      (json) => {
        state = JSON.parse(json) as typeof state;
      },
      () => {
        notifies++;
      },
    );

    stack.beginTx({ batch: true });
    for (let i = 1; i <= 50; i++) {
      stack.commit(`step-${i}`, () => {
        state.n = i;
      });
    }
    expect(snapshots).toBe(1);
    expect(notifies).toBe(0);
    expect(stack.endTx('bulk')).toBe(true);
    expect(snapshots).toBe(2);
    expect(notifies).toBe(1);
    expect(stack.depth().undo).toBe(1);
    expect(stack.undo()).toBe(true);
    expect(state.n).toBe(0);
  });
});
