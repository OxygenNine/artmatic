/**
 * waveform.ts（lab）— 试炼场的**合成波形**。
 *
 * 与 `spectrum.ts` 是一对：频谱给柱 / 环 / 包络，波形给示波器样式。试炼场没有
 * 工程音频，所以这里按同一个拍网格合成一段「低频基音 + 两个泛音」的样本，
 * 振幅跟着底鼓走 —— 目视验收时能看出它随拍子起伏，而不是一条静止的正弦。
 *
 * 相位按**绝对时间**写：样本偏移换算成 `t + (i - half) / sr`，所以同一个 `t`
 * 永远得到同一段波形（硬约束 1.1），拖动播放头也不会跳。
 */

import { beatAtTime } from '../src/core/time';
import { LAB_BEAT_GRID } from './build-project';

/** 合成的等效采样率：只用于把样本下标换算成秒，与真实素材无关。 */
const SR = 44100;
const TAU = Math.PI * 2;

export function createLabWaveform(): { waveAt(t: number, out: Uint8Array): boolean } {
  return {
    waveAt(t, out) {
      const beat = beatAtTime(t, LAB_BEAT_GRID);
      const within = beat - Math.floor(beat);
      const kick = Math.exp(-within * 9);
      const bass = Math.floor(beat / 2);
      const freq = 55 + 18 * Math.sin(bass * 1.7);
      const amp = 0.3 + 0.62 * kick;
      const half = out.length >> 1;
      for (let i = 0; i < out.length; i += 1) {
        const tt = t + (i - half) / SR;
        const s =
          Math.sin(TAU * freq * tt) * 0.6 +
          Math.sin(TAU * freq * 2.02 * tt + 1.1) * 0.24 +
          Math.sin(TAU * freq * 3.07 * tt + 2.3) * 0.1;
        out[i] = Math.round(Math.max(0, Math.min(1, s * amp * 0.5 + 0.5)) * 255);
      }
      return true;
    },
  };
}
