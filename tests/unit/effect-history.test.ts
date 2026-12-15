import { describe, expect, it } from 'vitest';
import { getEffect } from '../../src/effects/registry';
import {
  sheetWarmupFrames,
  shaderNeedsHistory,
  warmupTimesFor,
} from '../../src/effects/history';

describe('特效跨帧历史判据', () => {
  it('反馈 / pre-pass 历史 / 有状态特效需要预热', () => {
    for (const id of ['flow-contours', 'petri', 'echo', 'feedback', 'fast-mosh', 'box-tracker']) {
      const shader = getEffect(id)!.shader;
      expect(shaderNeedsHistory(shader), `${id} 应当预热`).toBe(true);
    }
  });

  it('普通单帧特效不预热', () => {
    for (const id of ['blur', 'bleach', 'glow', 'sharpen']) {
      const shader = getEffect(id)!.shader;
      expect(shaderNeedsHistory(shader), `${id} 不该预热`).toBe(false);
    }
  });
});

describe('预热帧计划', () => {
  it('按 0.4s 约合帧数，夹在 4..12 帧', () => {
    expect(sheetWarmupFrames(30)).toBe(12);
    expect(sheetWarmupFrames(24)).toBe(10);
    expect(sheetWarmupFrames(12)).toBe(5);
    expect(sheetWarmupFrames(60)).toBe(12);
    expect(sheetWarmupFrames(1)).toBe(4);
    expect(sheetWarmupFrames(Number.NaN)).toBe(12);
  });

  it('从目标帧往前推帧格，不含目标帧本身，归零后重复第 0 帧', () => {
    expect(warmupTimesFor(1, 30, 3)).toEqual([27 / 30, 28 / 30, 29 / 30]);
    expect(warmupTimesFor(0, 30, 3)).toEqual([0, 0, 0]);
    expect(warmupTimesFor(1 / 30, 30, 2)).toEqual([0, 0]);
  });
});
