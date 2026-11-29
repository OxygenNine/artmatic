/* 3D 隧道 · 维度表与解析 ------------------------------------------------------
 *
 * 这里的表是「搭配」的全部来源：加一种材质 = 表里加一行，不碰着色器、不碰
 * 任何映射分支。旧版 `tunnel3d.ts` 把风格写成四段手写加权，所以它只能有四种。
 *
 * ## 种子**不参与**这里的任何决策
 *
 * 早期版本让 `preset:auto` 由 seed 选一组预设，结果是「拖一下种子，整套搭配
 * 连同截面材质一起换掉」—— 用户改过的单项被顶掉，而几何本身几乎没变。
 *
 * 现在：`auto` = 用 `DEFAULT_DIMS` 这一套固定默认；预设只有**显式选中**才生效；
 * seed 只喂给装饰层（见 index.js 的 `rebuildDecor`）。**基础参数与建筑方向
 * 永远由用户决定**，随机只发生在「骨架建完之后挂上去的构件」上。
 *
 * 这个文件不许出现 `export`：它被 `?raw` 读进来拼进 three 片段，
 * 在 `new Function` 里执行。单测用同一份源码求值，不存在两份实现。
 */

function hash32(a, b, c) {
  var h = (a | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (b | 0), 0x85ebca6b);
  h = Math.imul(h ^ (c | 0), 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return h >>> 0;
}

function rnd01(a, b, c) {
  return hash32(a, b, c) / 4294967296;
}

/* 每个维度一组候选值。顺序即着色器里的分支号 —— **改名等于让老工程静默
 * 退回第一项**，所以这些字符串是工程 JSON 协议的一部分。 */
var DIM_KEYS = ['material', 'detail', 'section', 'frame', 'exterior', 'env'];

var DIM_VALUES = {
  material: ['concrete', 'rustMetal', 'neon', 'mirror', 'organic', 'glass', 'ceramic'],
  detail: ['none', 'brick', 'panel', 'cable', 'glyph', 'vein', 'circuit'],
  section: ['round', 'polygon', 'star', 'gear', 'wave', 'cross', 'petal'],
  frame: ['none', 'arch', 'pipeBundle', 'truss', 'plateRing', 'bone'],
  exterior: ['none', 'city', 'monolith', 'pipes', 'void'],
  env: ['neonNight', 'dusk', 'industrialCold', 'bioGlow', 'hardLight', 'starfield']
};

/* `auto` 落到这里。挑的都是「不惊艳但稳」的一档：一个默认打开就能用的隧道，
 * 而不是一个需要先抽卡才能看的东西。 */
var DEFAULT_DIMS = {
  material: 'concrete',
  detail: 'panel',
  section: 'polygon',
  frame: 'arch',
  exterior: 'city',
  env: 'industrialCold'
};

/* 策展组合：只有用户**显式选中**才生效。它是一次钉住六个维度的快捷方式，
 * 不是「随机结果」。 */
var PRESETS = [
  { id: 'neonNoir', material: 'neon', detail: 'glyph', section: 'polygon', frame: 'arch', exterior: 'city', env: 'neonNight' },
  { id: 'rustCathedral', material: 'rustMetal', detail: 'brick', section: 'star', frame: 'truss', exterior: 'monolith', env: 'dusk' },
  { id: 'industrial', material: 'concrete', detail: 'panel', section: 'round', frame: 'pipeBundle', exterior: 'pipes', env: 'industrialCold' },
  { id: 'bioLab', material: 'organic', detail: 'vein', section: 'petal', frame: 'bone', exterior: 'none', env: 'bioGlow' },
  { id: 'orbital', material: 'glass', detail: 'none', section: 'round', frame: 'plateRing', exterior: 'void', env: 'starfield' },
  { id: 'brutalist', material: 'concrete', detail: 'panel', section: 'cross', frame: 'none', exterior: 'monolith', env: 'hardLight' },
  { id: 'glassPalace', material: 'mirror', detail: 'panel', section: 'gear', frame: 'arch', exterior: 'city', env: 'neonNight' },
  { id: 'voidCult', material: 'ceramic', detail: 'circuit', section: 'wave', frame: 'truss', exterior: 'void', env: 'hardLight' }
];

/* 三段解析：显式维度 > 显式预设 > 默认值。**没有 seed 这一级。** */
function resolveDna(params) {
  var seed = Math.round(Number(params.seed) || 0) | 0;
  var want = String(params.preset || 'auto');
  var base = null;
  for (var i = 0; i < PRESETS.length; i++) {
    if (PRESETS[i].id === want) {
      base = PRESETS[i];
      break;
    }
  }

  var ids = {};
  var idx = {};
  for (var d = 0; d < DIM_KEYS.length; d++) {
    var key = DIM_KEYS[d];
    var vals = DIM_VALUES[key];
    var at = vals.indexOf(String(params[key] || 'auto'));
    if (at < 0 && base) at = vals.indexOf(base[key]);
    if (at < 0) at = vals.indexOf(DEFAULT_DIMS[key]);
    if (at < 0) at = 0;
    ids[key] = vals[at];
    idx[key] = at;
  }
  return { seed: seed, dna: hash32(seed, 3, 9), preset: base ? base.id : 'auto', ids: ids, idx: idx };
}
