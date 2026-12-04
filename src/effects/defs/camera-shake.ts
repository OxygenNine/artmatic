import type { ParamDef } from '../types';

/**
 * 镜头摇晃：模拟手持 / 车载机位那种**连续**的漂移与轻转。
 *
 * 与 `shake`（整帧抖动）的区别是**平滑**：那边按 tick 量化、逐帧重抽一个值，
 * 所以画面是一跳一跳的；这里的位移与角度都是一维噪声，格点之间做平滑插值，
 * 是「镜头在晃」而不是「画面在跳」。
 *
 * 幅度用**占帧高的百分比**而不是像素：像素幅度会让预览（480p）与导出（1080p）
 * 的晃动量差一倍多，而参数只有一个值。角度天然与分辨率无关。
 */
export const id = 'camera-shake';
export const nameKey = 'fx.cameraShake';
export const params: ParamDef[] = [
  { key: 'panX', labelKey: 'fx.cameraShake.panX', type: 'range', min: 0, max: 8, step: 0.05, defaultValue: 0.6 },
  { key: 'panY', labelKey: 'fx.cameraShake.panY', type: 'range', min: 0, max: 8, step: 0.05, defaultValue: 0.4 },
  { key: 'freq', labelKey: 'fx.cameraShake.freq', type: 'range', min: 0.05, max: 6, step: 0.05, defaultValue: 1.1 },
  { key: 'rot', labelKey: 'fx.cameraShake.rot', type: 'range', min: 0, max: 8, step: 0.05, defaultValue: 0.5 },
  { key: 'rotFreq', labelKey: 'fx.cameraShake.rotFreq', type: 'range', min: 0.05, max: 6, step: 0.05, defaultValue: 0.8 },
];
