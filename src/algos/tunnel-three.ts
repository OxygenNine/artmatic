/**
 * tunnel-three.ts — 3D 隧道（three 版，`kind:'three'`）。
 *
 * 代码是 `three-programs/tunnel/` 下四份文件按依赖顺序拼起来的原始文本：
 *
 *     dna.js      纯：hash / 七维预设表 / 三段解析
 *     section.js  纯：截面谐波系数表、路径系数、周期量化
 *     pattern.js  纯：可平铺的表面图案 → 高度场 + 法线
 *     geometry.js 纯：规范化管的顶点与索引
 *     index.js    装配：params / create / update / render
 *
 * 为什么不写成一个大文件：前三份是**可以单测的纯函数**（单测读同一份 `?raw`
 * 求值，不存在两份实现漂移），`index.js` 是唯一依赖 THREE 的部分。混在一起之后
 * 想测「截面系数表里每个形状的 r(θ) 是否恒正」就得先把整个场景建起来。
 *
 * ## 与原版不是同一件东西
 *
 * 原版是「单 SDF + 120 步步进 + 一套手写颜色加权」，四种风格写成四段 if。这一版
 * 是「真三角网格 + PBR + 程序化环境光 + HDR 后处理」，七个维度各自独立、由种子
 * 驱动。**不追求画面一致**：形体语言相同（都是一条穿行的管状空间），材质语言
 * 全部重来。
 *
 * 原版原地归档（`archived: true`），老工程照常渲染。
 */

import type { GeneratorDef } from './types';
import { defineThreeGenerator } from './three-generator';
import DNA from './three-programs/tunnel/dna.js?raw';
import SECTION from './three-programs/tunnel/section.js?raw';
import PATTERN from './three-programs/tunnel/pattern.js?raw';
import GEOMETRY from './three-programs/tunnel/geometry.js?raw';
import INDEX from './three-programs/tunnel/index.js?raw';

export const tunnelThreeDef: GeneratorDef = defineThreeGenerator({
  id: 'tunnel-3d-three',
  nameKey: 'algo.tunnel3d',
  code: [DNA, SECTION, PATTERN, GEOMETRY, INDEX].join('\n\n'),
});
