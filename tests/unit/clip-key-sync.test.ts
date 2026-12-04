/**
 * clip-key-sync.test.ts — 「同步关键帧」的守卫。
 *
 * 三件事会静默出错，而且都只在「复制之后再拖」这条路上显形：
 *  1. 只该动锚定到拍的曲线 —— 相对片段起点的那一类已经在正确位置，
 *     再平移一次就是把相位拖歪（画面看起来「曲线整体错开半秒」）；
 *  2. 连按两次不该叠加（基准要跟着更新）；
 *  3. 复制品不能带着上一轮的基准（否则一粘出来就显示按钮、按下去还错位）。
 */

import { describe, expect, it } from 'vitest';
import { anchoredCurveCount, canSyncKeyframes, syncClipKeyframes } from '../../src/core/clip-key-sync';
import { serializeClips, parseClipboard } from '../../src/core/clipboard';
import { beatAtTime, timeAtBeat, type BeatGrid } from '../../src/core/time';
import type { AnyClip } from '../../src/core/schema';

const GRID: BeatGrid = { bpm: 120, offset: 0, beatsPerBar: 4 };

function clip(over: Partial<AnyClip> = {}): AnyClip {
  return {
    id: 'c1',
    kind: 'source',
    start: 0,
    end: 10,
    label: '',
    fadeSec: 0,
    curves: {},
    ...over,
  } as AnyClip;
}

/** 锚定到拍的曲线：t 相对 anchor 那一拍（绝对时间 = anchor 时刻 + t）。 */
function absTimes(c: AnyClip, key: string): number[] {
  const cv = c.curves[key]!;
  const origin = cv.beatAnchor ? timeAtBeat(cv.beatAnchor.beat, GRID) : c.start;
  return cv.keys.map((k) => k.t + origin);
}

describe('syncClipKeyframes', () => {
  it('复制品拖到 20s：3s / 5s 的锚定关键帧平移到 23s / 25s', () => {
    const c = clip({
      start: 20,
      end: 30,
      keySyncAt: 0,
      curves: {
        opacity: { keys: [{ t: 3, v: 0, interp: 'linear' }, { t: 5, v: 1, interp: 'linear' }], beatAnchor: { beat: 0 } },
      },
    });
    expect(canSyncKeyframes(c)).toBe(true);
    expect(anchoredCurveCount(c)).toBe(1);

    const r = syncClipKeyframes(c, GRID);
    expect(r).toEqual({ shifted: 1, delta: 20 });
    expect(absTimes(c, 'opacity')).toEqual([23, 25]);
    expect(c.keySyncAt).toBe(20);
  });

  it('相对片段起点的曲线不动（再平移就错了）', () => {
    const c = clip({
      start: 20,
      end: 30,
      keySyncAt: 0,
      curves: {
        'transform.x': { keys: [{ t: 3, v: 0, interp: 'linear' }] },
        opacity: { keys: [{ t: 3, v: 1, interp: 'linear' }], beatAnchor: { beat: 0 } },
      },
    });
    syncClipKeyframes(c, GRID);
    // 相对曲线：t 仍相对片段起点 → 绝对 23s（跟着片段走了，本来就对）。
    expect(absTimes(c, 'transform.x')).toEqual([23]);
    // 锚定曲线：锚点也移到了 20s → 绝对 23s。
    expect(absTimes(c, 'opacity')).toEqual([23]);
    expect(c.curves['transform.x']!.beatAnchor).toBeUndefined();
  });

  it('连按两次不叠加', () => {
    const c = clip({
      start: 20,
      end: 30,
      keySyncAt: 0,
      curves: { opacity: { keys: [{ t: 3, v: 1, interp: 'linear' }], beatAnchor: { beat: 0 } } },
    });
    syncClipKeyframes(c, GRID);
    const once = absTimes(c, 'opacity');
    expect(syncClipKeyframes(c, GRID)).toEqual({ shifted: 0, delta: 0 });
    expect(absTimes(c, 'opacity')).toEqual(once);
  });

  it('再拖一段后同步：只补最后那段', () => {
    const c = clip({
      start: 20,
      end: 30,
      keySyncAt: 0,
      curves: { opacity: { keys: [{ t: 3, v: 1, interp: 'linear' }], beatAnchor: { beat: 0 } } },
    });
    syncClipKeyframes(c, GRID);
    c.start = 26;
    c.end = 36;
    const r = syncClipKeyframes(c, GRID);
    expect(r.delta).toBe(6);
    expect(absTimes(c, 'opacity')).toEqual([29]);
  });

  it('没有锚定曲线 / 没有基准时是 0，且不写键', () => {
    const plain = clip({ start: 20, curves: { opacity: { keys: [{ t: 1, v: 1, interp: 'linear' }] } } });
    expect(canSyncKeyframes(plain)).toBe(false);
    expect(syncClipKeyframes(plain, GRID)).toEqual({ shifted: 0, delta: 0 });

    const noMark = clip({ start: 20, curves: { opacity: { keys: [{ t: 1, v: 1, interp: 'linear' }], beatAnchor: { beat: 0 } } } });
    expect(syncClipKeyframes(noMark, GRID)).toEqual({ shifted: 0, delta: 0 });
    expect('keySyncAt' in noMark).toBe(false);
  });
});

describe('剪贴板：复制品带来源起点', () => {
  it('序列化记下绝对起点，并剥掉上一轮的同步基准', () => {
    const src = clip({
      id: 'a',
      start: 3,
      end: 9,
      keySyncAt: 1,
      curves: { opacity: { keys: [{ t: 1, v: 1, interp: 'linear' }] } },
    });
    const text = serializeClips([{ trackId: 't1', clip: src }], 'demo');
    const payload = parseClipboard(text)!;
    expect(payload.clips[0]!.originStart).toBe(3);
    // 载荷里的 start 是相对第一段的（这里只有一段 → 0），但基准是绝对起点。
    expect(payload.clips[0]!.clip.start).toBe(0);
  });

  it('解析出的 originStart 参与粘贴（见 app-state 的 keySyncAt 赋值）', () => {
    const src = clip({ id: 'a', start: 7, end: 12 });
    const payload = parseClipboard(serializeClips([{ trackId: 't1', clip: src }], 'demo'))!;
    expect(payload.clips[0]!.originStart).toBe(7);
  });
});
