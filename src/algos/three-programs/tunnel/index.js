/* 3D 隧道 · 装配 --------------------------------------------------------------
 *
 * 一句话：**拓扑建一次，之后只改 uniform 与一张 48 texel 的数据纹理**。
 *
 * 为什么不是「每节一个 Mesh」：48 节 × 4 类 = 192 个 draw call，而且 seed 一变
 * 就要重建三万个顶点，滑杆拖起来是幻灯片。
 * 为什么不是「合并成一个大 Mesh 后重建」：同上 —— 只是把卡顿从 draw call 换成
 * 顶点上传。
 *
 * ## 坐标
 *
 * 规范空间：轴向 +z，环在 xy 平面，`zc ∈ [0, 48]`。世界空间 = 规范空间乘
 * `cell`（米/单元），再叠加路径偏移。
 *
 * ## 确定性
 *
 * 所有动画从 `t` 闭式算出：相机位置是 `mod(t * speed, L)`，纹理是 seed 的纯
 * 函数。`update` 里没有任何累加。同一 `t` 两次渲染逐像素相同。
 */

function params() {
  return [
    /* ---- 策展 ---- */
    {
      key: 'preset', type: 'select', label: '预设', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '无（用默认）' },
        { value: 'neonNoir', label: '霓虹夜' },
        { value: 'rustCathedral', label: '锈蚀教堂' },
        { value: 'industrial', label: '工业管廊' },
        { value: 'bioLab', label: '生物腔体' },
        { value: 'orbital', label: '轨道站' },
        { value: 'brutalist', label: '粗野主义' },
        { value: 'glassPalace', label: '镜宫' },
        { value: 'voidCult', label: '虚空祭坛' }
      ]
    },
    { key: 'seed', type: 'range', label: '种子', min: 0, max: 99999, step: 1, defaultValue: 0, random: false },

    /* ---- 七个正交维度 ---- */
    {
      key: 'material', type: 'select', label: '壁面材质', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'concrete', label: '混凝土' },
        { value: 'rustMetal', label: '锈蚀金属' },
        { value: 'neon', label: '霓虹' },
        { value: 'mirror', label: '镜面' },
        { value: 'organic', label: '有机' },
        { value: 'glass', label: '玻璃' },
        { value: 'ceramic', label: '陶瓷' }
      ]
    },
    {
      key: 'detail', type: 'select', label: '表面细节', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'none', label: '无' },
        { value: 'brick', label: '砖缝' },
        { value: 'panel', label: '板材' },
        { value: 'cable', label: '线缆' },
        { value: 'glyph', label: '刻符' },
        { value: 'vein', label: '脉络' },
        { value: 'circuit', label: '电路' }
      ]
    },
    {
      key: 'section', type: 'select', label: '截面', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'round', label: '圆' },
        { value: 'polygon', label: '多边形' },
        { value: 'star', label: '星形' },
        { value: 'gear', label: '齿轮' },
        { value: 'wave', label: '波纹' },
        { value: 'cross', label: '十字' },
        { value: 'petal', label: '花瓣' }
      ]
    },
    /* 0 = 跟随截面自己的默认边数；3..12 = 强制。它同时改写二次谐波，
     * 所以多边形会跟着变锐、星形会跟着变瓣数。 */
    { key: 'sides', type: 'range', label: '截面边数', min: 0, max: 12, step: 1, defaultValue: 0 },
    {
      key: 'frame', type: 'select', label: '拱架', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'none', label: '无' },
        { value: 'arch', label: '拱' },
        { value: 'pipeBundle', label: '管束' },
        { value: 'truss', label: '桁架' },
        { value: 'plateRing', label: '板环' },
        { value: 'bone', label: '骨' }
      ]
    },
    /* 管壁覆盖从「四档预设」换成一条**可数**的规律。原来的 select 只给四个
     * 阈值，用户没法说「每 4 个单元开 1 个」，而那才是隧道该有的节奏。 */
    { key: 'openEvery', type: 'range', label: '每 N 单元一组', min: 1, max: 16, step: 1, defaultValue: 4 },
    { key: 'openCount', type: 'range', label: '组内开 M 个', min: 0, max: 16, step: 1, defaultValue: 1 },
    {
      key: 'exterior', type: 'select', label: '外景', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'none', label: '无' },
        { value: 'city', label: '城市' },
        { value: 'monolith', label: '巨碑' },
        { value: 'pipes', label: '管网' },
        { value: 'void', label: '虚空' }
      ]
    },
    {
      key: 'env', type: 'select', label: '环境', defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'neonNight', label: '霓虹夜' },
        { value: 'dusk', label: '黄昏' },
        { value: 'industrialCold', label: '工业冷白' },
        { value: 'bioGlow', label: '生物荧光' },
        { value: 'hardLight', label: '硬光' },
        { value: 'starfield', label: '星空' }
      ]
    },

    /* ---- 结构 ---- */
    { key: 'radius', type: 'range', label: '半径', min: 1.2, max: 4.5, step: 0.01, defaultValue: 2.8, random: { kind: 'range', min: 1.9 } },
    { key: 'cell', type: 'range', label: '单元长度', min: 2, max: 10, step: 0.1, defaultValue: 4, random: { kind: 'range', min: 2.6, max: 8 } },
    { key: 'twist', type: 'range', label: '扭转', min: -1.2, max: 1.2, step: 0.01, defaultValue: 0.05, random: { kind: 'range', min: -0.6, max: 0.6 } },
    { key: 'bend', type: 'range', label: '弯度', min: 0, max: 2.4, step: 0.01, defaultValue: 0.9, random: { kind: 'range', max: 1.5 } },
    { key: 'variety', type: 'range', label: '逐节变异', min: 0, max: 1, step: 0.01, defaultValue: 0.55 },
    /* 构件是种子的唯一落点：数量决定绕轴的 N 重对称，大小决定它们长多粗。
     * 两者都只改 uniform，不重建任何顶点。 */
    { key: 'decorCount', type: 'range', label: '环向构件数', min: 2, max: 12, step: 1, defaultValue: 6 },
    { key: 'decorSize', type: 'range', label: '构件大小', min: 0.2, max: 2.5, step: 0.01, defaultValue: 1, random: { kind: 'range', min: 0.6, max: 1.5 } },
    /* 3 = 三棱柱，12 = 圆柱。中间是连续谱，同一个拓扑吸附出来的。 */
    { key: 'shapeN', type: 'range', label: '构件棱数', min: 3, max: 12, step: 1, defaultValue: 6 },

    /* ---- 表面 ---- */
    { key: 'rough', type: 'range', label: '凹凸', min: 0, max: 1, step: 0.01, defaultValue: 0.25 },
    { key: 'rib', type: 'range', label: '肋', min: 0, max: 1, step: 0.01, defaultValue: 0.7 },
    { key: 'wear', type: 'range', label: '做旧', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
    { key: 'emissive', type: 'range', label: '自发光', min: 0, max: 2, step: 0.01, defaultValue: 1 },
    { key: 'detailScale', type: 'range', label: '纹理尺度', min: 0.5, max: 3, step: 0.01, defaultValue: 1 },

    /* ---- 影调 ---- */
    /* 主色只在**低饱和**区间里抽：h 放宽带出冷暖差异，s 压在 0.22 以下保证
   * 结果始终是「墙面」而不是荧光漆。自由 RGB 随机是灾难配色最大的来源。 */
    { key: 'tint', type: 'color', label: '主色', defaultValue: '#c3c0b8',
      random: { kind: 'hsl', h: [15, 225], s: [0.04, 0.22], l: [0.55, 0.82] } },
        { key: 'glow', type: 'color', label: '辉光色', defaultValue: '#8fb6c8',
      random: { kind: 'hsl', h: [178, 262], s: [0.25, 0.55], l: [0.6, 0.85] } },
    { key: 'exposure', type: 'range', label: '曝光', min: 0.2, max: 2.5, step: 0.01, defaultValue: 1.15, random: { kind: 'range', min: 0.9, max: 1.6 } },
    { key: 'bloom', type: 'range', label: '泛光', min: 0, max: 2, step: 0.01, defaultValue: 0.45, random: { kind: 'range', max: 0.9 } },
    { key: 'vignette', type: 'range', label: '暗角', min: 0, max: 1, step: 0.01, defaultValue: 0.4 },
    { key: 'grain', type: 'range', label: '颗粒', min: 0, max: 0.12, step: 0.001, defaultValue: 0.02 },
    { key: 'fog', type: 'range', label: '雾', min: 0, max: 1, step: 0.01, defaultValue: 0.35 },

    /* ---- 环境与相机 ---- */
    { key: 'envInt', type: 'range', label: '环境强度', min: 0, max: 3, step: 0.01, defaultValue: 1.2 },
    { key: 'speed', type: 'range', label: '速度', min: 0, max: 8, step: 0.01, defaultValue: 2.6 },
    { key: 'fov', type: 'range', label: '视场角', min: 30, max: 110, step: 0.5, defaultValue: 60 },
    { key: 'offset', type: 'range', label: '横向偏移', min: -1, max: 1, step: 0.01, defaultValue: 0 },
    { key: 'roll', type: 'range', label: '倾斜', min: -0.35, max: 0.35, step: 0.005, defaultValue: 0 },

    /* ---- 底与质量 ---- */
    {
      key: 'bgMode', type: 'select', label: '背景', defaultValue: 'solid',
      options: [{ value: 'solid', label: '纯色' }, { value: 'transparent', label: '透明' }]
    },
    {
      key: 'bg', type: 'color', label: '底色', defaultValue: '#070a10', random: false,
      visibleWhen: function (v) { return v.bgMode !== 'transparent'; }
    },
    {
      key: 'aa', type: 'select', label: '超采样', defaultValue: '2x', random: false,
      options: [{ value: 'off', label: '关' }, { value: '2x', label: '2×' }]
    }
  ];
}

/* ------------------------------------------------------------------ 着色器 */

var TUNNEL_VERT_HEAD = [
  'uniform float uCell;',
  'uniform float uRadius;',
  'uniform float uTwistN;',
  'uniform float uBend;',
  'uniform float uRib;',
  'uniform float uRough;',
  'uniform float uSides;',
  'uniform vec4 uPathA;',
  'uniform vec4 uPathB;',
  'uniform sampler2D uCellShape;',
  '',
  /* three 只在 `USE_MAP` 一类宏打开时才声明 `attribute vec2 uv`。这个材质不设
   * `map`（采样全在自己写的注入里做），所以必须自带一个属性名。 */
  'attribute vec2 aTunnelUv;',
  '',
  'varying float vZc;',
  'varying float vAng;',
  'varying vec2 vDetailUv;',
  'varying vec3 vTanV;',
  'varying vec3 vBitV;',
  'varying vec3 vNrmV;',
  '',
  /* 路径：整数倍频正弦。`path(z + 48) = path(z)` 是无限延伸的全部秘密。 */
  'vec2 tPathAt(float zc) {',
  '  float p = zc * 0.13089969389957;',
  '  return vec2(uBend * sin(p * uPathA.x + uPathA.y),',
  '              uBend * 0.72 * sin(p * uPathB.x + uPathB.y));',
  '}',
  '',
  'vec4 tShapeLo(float zc) { return texture2D(uCellShape, vec2(zc * 0.0208333333, 0.25)); }',
  'vec4 tShapeHi(float zc) { return texture2D(uCellShape, vec2(zc * 0.0208333333, 0.75)); }',
  '',
  /* 形变：规范坐标 → 世界坐标。截面、扭转、收腰、路径全在这一处。 */
  'vec3 tDeform(vec3 p) {',
  '  float zc = p.z;',
  '  float ang = atan(p.y, p.x);',
  '  vec4 lo = tShapeLo(zc);',
  '  vec4 hi = tShapeHi(zc);',
  '  float a1 = lo.x * 0.8 - 0.4;',
  '  float k1 = uSides > 0.5 ? uSides : floor(lo.y * 16.0 + 0.5);',
  '  float a2 = lo.z * 0.8 - 0.4;',
  '  float k2 = uSides > 0.5 ? uSides * 2.0 : floor(lo.w * 16.0 + 0.5);',
  '  float a3 = hi.x * 0.8 - 0.4;',
  '  float k3 = floor(hi.y * 16.0 + 0.5);',
  '  float rs = hi.z * 0.28 + 0.86;',
  '  float r = 1.0 + a1 * cos(k1 * ang) + a2 * cos(k2 * ang) + a3 * cos(k3 * ang);',
  /* 肋：单元接缝处收腰。`d` 在接缝处为 0、在单元中央为 0.5。 */
  '  float d = 0.5 - abs(fract(zc) - 0.5);',
  '  float pin = 1.0 - uRib * 0.10 * (1.0 - smoothstep(0.0, 0.09, d));',
  '  float angT = ang + uTwistN * zc;',
  '  vec2 xz = vec2(cos(angT), sin(angT)) * (uRadius * rs * r * pin);',
  '  vec2 off = tPathAt(zc);',
  '  return vec3(off.x + xz.x, off.y + xz.y, zc * uCell);',
  '}',
  '',
  /* 位置 / 法线 / 切线基：一次算完存进全局，`beginnormal_vertex` 与
   * `begin_vertex` 各取所需。拆成两个函数会让形变多算两遍。
   *
   * 法线用**形变的两个邻居点差分**，不用 dFdx：64 段圆周上取几何法线，
   * 镜面材质会露出 64 个平面。多算两次形变是微秒级代价。 */
  'vec3 gPos, gTan, gBit, gNrm;',
  'void tCompute(vec3 p) {',
  '  float ang = atan(p.y, p.x);',
  '  float da = 0.09817477042468;',
  '  gPos = tDeform(p);',
  '  gTan = tDeform(vec3(cos(ang + da), sin(ang + da), p.z)) - gPos;',
  '  gBit = tDeform(vec3(p.x, p.y, p.z + 0.25)) - gPos;',
  '  gNrm = -normalize(cross(gTan, gBit));',
  '}'
].join('\n');

var TUNNEL_FRAG_HEAD = [
  'uniform sampler2D uCellFlag;',
  'uniform sampler2D uDetail;',
  'uniform vec3 uTint;',
  'uniform float uTintSat;',
  'uniform vec3 uGlow;',
  'uniform float uOpenEvery;',
  'uniform float uOpenCount;',
  'uniform float uWear;',
  'uniform float uEmissive;',
  'uniform float uBump;',
  'uniform float uMetal;',
  'uniform float uUTiles;',
  'uniform float uVTiles;',
  'uniform float uRoughLo;',
  'uniform float uRoughHi;',
  '',
  'varying float vZc;',
  'varying float vAng;',
  'varying vec2 vDetailUv;',
  'varying vec3 vTanV;',
  'varying vec3 vBitV;',
  'varying vec3 vNrmV;',
  '',
  /* 一次采样给三个消费方：albedo / roughness / 法线扰动。在 map_fragment 里
   * 赋值，后面几个 chunk 直接用 —— three 的 chunk 顺序保证了这一点。 */
  'vec4 tDet;',
  '',
  'vec4 tFlagAt(float zc) { return texture2D(uCellFlag, vec2(zc * 0.0208333333, 0.5)); }',
  ''
].join('\n');

/* 装饰构件的顶点逻辑：位置、朝向、存在与否全在这里。 */
var DECOR_VERT = [
  'attribute vec2 aDecor;',
  'uniform sampler2D uDecor;',
  'uniform float uDecorCount;',
  'uniform float uEmissive;',
  /* (存在, 环向占比, 轴向半长, 径向半厚) —— 一个 vec4 就是「拱架形态」的全部。
   * 换一种构件只是换四个数，几何与着色器都不动。 */
  'uniform vec4 uFrameHalf;',
  'uniform float uShapeN;',
  'varying float vDecorEmit;',
  '',
  'vec3 gDPos;',
  'vec3 gDNrm;',
  'void tDecor() {',
  '  float slot = aDecor.x;',
  '  float cell = floor(aDecor.y / 3.0);',
  '  vec4 d = texture2D(uDecor, vec2((cell + 0.5) / 48.0, (slot + 0.5) / 12.0));',
  /* 存在与否 + 环向槽数在这里判；缩放 0 让四个面退化成零面积，不产生像素。 */
  '  float cnt = max(1.0, uDecorCount);',
  '  float on = step(0.5, d.r) * step(slot + 0.5, uDecorCount) * uFrameHalf.x;',
  '  float scl = on * mix(0.72, 1.24, d.b);',
  /* 每节可以有自己的棱数：`d.b` 给一个小幅偏移，同一条隧道里就能同时出现
   * 三棱柱和圆柱。12 是拓扑的分辨率上限，往下吸附得到更少的边。 */
  '  float shapeN = clamp(floor(uShapeN + (d.b - 0.5) * 4.0 + 0.5), 3.0, 12.0);',
  '  float ang0 = position.x * 6.2831853;',
  '  float quant = floor(position.x * shapeN + 0.5) / shapeN * 6.2831853;',
  '  vec2 poly = vec2(cos(quant), sin(quant)) / cos(3.14159265 / shapeN);',
  '  float zc = aDecor.y / 3.0 + 0.1666667;',
  '  float base = (slot + 0.5) / cnt * 6.2831853 + uTwistN * zc;',
  '  float a = base + poly.x * uFrameHalf.y * 3.14159265 / cnt * scl / max(0.5, uRadius);',
  '  float z = zc + poly.y * uFrameHalf.z * scl;',
  /* 位置从**壁面**算起，不从「固定半径」算起。壁的截面半径是变的（多边形、
   * 星形、逐节缩放），写死一个半径的结果是构件一半被壁包住、一半露在管外，
   * 从里面一个都看不见。 */
  '  vec3 surf = tDeform(vec3(cos(a), sin(a), z));',
  '  vec2 c = tPathAt(z);',
  '  vec2 rad = normalize(surf.xy - c + vec2(1e-5));',
  /* `position.y` 是 0 或 1：0 = 外端（贴着壁面），1 = 内端。
   * 写成「以中心为原点」的算式会让一半埋在壁外。 */
  /* 深度必须按半径夹：`radius` 随机到 1.2 而 `hr` 是 1.35 时，构件会穿过轴心
   * 顶到对面 —— 画面上是几片巨大的三角挡住整个通道，而不是「往里伸的梁」。 */
  /* 0.5 而不是 0.7：截面调制会把最凹处压到 `0.7×radius`（star），夹到 0.72
   * 时构件正好穿出去，画面上是「一片白墙」而不是梁。 */
  '  float depth = min(uFrameHalf.w, uRadius * 0.5) * scl;',
  '  gDPos = vec3(surf.xy - rad * (0.02 + position.y * depth), surf.z);',
  '  vec3 T = vec3(-rad.y, rad.x, 0.0);',
  '  gDNrm = normalize(T * cos(ang0) + vec3(0.0, 0.0, 1.0) * sin(ang0) + vec3(rad, 0.0) * 0.35);',
  /* 后三分之一的构件是灯具：只有它们在发光，整条隧道才有一层层往里退的节奏。 */
  '  vDecorEmit = step(0.78, d.g) * uEmissive * 2.2;',
  '}'
].join('\n');

var DECOR_FRAG = [
  'varying float vDecorEmit;',
  'uniform vec3 uTint;',
  'uniform float uTintSat;',
  'uniform vec3 uGlow;',
  'uniform float uMetal;',
  'uniform float uRoughHi;'
].join('\n');

/* 后处理：HDR 中间缓冲 → 亮部提取 → 三级模糊 → 合成。
 *
 * 为什么必须有这一层：`exposure` / `bloom` / `vignette` / `grain` 四个参数
 * 在纯 forward 渲染里没有任何落点 —— 之前它们就是四个不起作用的滑杆。
 * 而「高光被夹到 1.0」正是塑料感的来源：真 bloom 需要亮部先以浮点存下来。
 *
 * 全部在片段的 `render(renderer)` 里做，宿主的接管口保证这一帧由我们负责。
 */
var POST_VERT = [
  'varying vec2 vUv;',
  'void main() {',
  '  vUv = uv;',
  '  gl_Position = vec4(position.xy, 0.0, 1.0);',
  '}'
].join('\n');

var POST_BRIGHT = [
  'uniform sampler2D uTex;',
  'uniform float uThr;',
  'varying vec2 vUv;',
  'void main() {',
  '  vec3 c = texture2D(uTex, vUv).rgb;',
  '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  float k = smoothstep(uThr, uThr + 0.55, l);',
  '  gl_FragColor = vec4(c * k, 1.0);',
  '}'
].join('\n');

var POST_BLUR = [
  'uniform sampler2D uTex;',
  'uniform vec2 uDir;',
  'varying vec2 vUv;',
  'void main() {',
  '  vec3 s = texture2D(uTex, vUv).rgb * 0.227027;',
  '  s += texture2D(uTex, vUv + uDir * 1.3846).rgb * 0.316216;',
  '  s += texture2D(uTex, vUv - uDir * 1.3846).rgb * 0.316216;',
  '  s += texture2D(uTex, vUv + uDir * 3.2308).rgb * 0.070270;',
  '  s += texture2D(uTex, vUv - uDir * 3.2308).rgb * 0.070270;',
  '  gl_FragColor = vec4(s, 1.0);',
  '}'
].join('\n');

var POST_COMPOSITE = [
  'uniform sampler2D uScene;',
  'uniform sampler2D uB0;',
  'uniform sampler2D uB1;',
  'uniform sampler2D uB2;',
  'uniform float uExposure;',
  'uniform float uBloom;',
  'uniform float uVignette;',
  'uniform float uGrain;',
  'uniform float uTime;',
  'varying vec2 vUv;',
  '',
  /* ACES 拟合。自己写而不是设 `renderer.toneMapping`：那是渲染器的全局状态，
   * 三台消费方共用同一台，改了会影响同屏其它 three 片段。 */
  'vec3 aces(vec3 x) {',
  '  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);',
  '}',
  /* 无 sin 的 hash：`fract(sin(x)*43758.5)` 在自变量上百之后低位不稳，
   * 颗粒会在帧间跳（根 AGENTS 1.3 记过这一条）。 */
  'float hash21(vec2 p) {',
  '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
  '  p3 += dot(p3, p3.yzx + 33.33);',
  '  return fract((p3.x + p3.y) * p3.z);',
  '}',
  '',
  'void main() {',
  '  vec4 sc = texture2D(uScene, vUv);',
  '  vec3 bloom = texture2D(uB0, vUv).rgb',
  '             + texture2D(uB1, vUv).rgb * 0.62',
  '             + texture2D(uB2, vUv).rgb * 0.38;',
  /* 泛光乘 alpha：透明底时半透明边缘会有一圈从「壁外」溢进来的光。 */
  '  vec3 col = (sc.rgb + bloom * uBloom * sc.a) * uExposure;',
  '  col = aces(col);',
  '  col = pow(col, vec3(1.0 / 2.2));',
  '  vec2 d = vUv - 0.5;',
  '  col *= 1.0 - uVignette * dot(d, d) * 1.7;',
  '  col += (hash21(gl_FragCoord.xy + uTime * 37.0) - 0.5) * uGrain;',
  '  gl_FragColor = vec4(col, sc.a);',
  '}'
].join('\n');

/* ------------------------------------------------------------------ 装配 */

function create(THREE, ctx) {
  var P = ctx.params;
  var L = 48;

  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(
    Number(P.fov) || 60,
    ctx.width / Math.max(1, ctx.height),
    0.05,
    520
  );

  /* ---- uniform：每帧就地改；onBeforeCompile 把这批对象本身塞给 shader ---- */
  var U = {
    uCell: { value: 4 },
    uRadius: { value: 2.8 },
    uTwistN: { value: 0 },
    uBend: { value: 1.8 },
    uRib: { value: 0.7 },
    uRough: { value: 0.25 },
    uPathA: { value: new THREE.Vector4(3, 0, 0, 0) },
    uPathB: { value: new THREE.Vector4(7, 0, 0, 0) },
    uCellShape: { value: null },
    uCellFlag: { value: null },
    uTint: { value: new THREE.Color('#c3c0b8') },
    uGlow: { value: new THREE.Color('#8fb6c8') },
    uSides: { value: 0 },
    uOpenEvery: { value: 1 },
    uOpenCount: { value: 0 },
    uWear: { value: 0.5 },
    uEmissive: { value: 1 },
    uDetail: { value: null },
    uBump: { value: 1 },
    uUTiles: { value: 8 },
    uVTiles: { value: 24 },
    uRoughLo: { value: 0.3 },
    uRoughHi: { value: 0.92 },
    uMetal: { value: 0.15 },
    uTintSat: { value: 1 },
    uDecor: { value: null },
    uDecorCount: { value: 6 },
    uFrameHalf: { value: null },
    uShapeN: { value: 6 },
    uDecorSize: { value: 1 }
  };

  /* 七种壁面材质 = 五个数。加第八种是表里加一行，不碰着色器 —— 与截面
   * 系数表同一条纪律。`env` 是 envMapIntensity 的倍率：镜面没有它就是个黑洞。 */
  /* 拱架形态：四个数就是几何。`on` 为 0 时整套构件消失，`frame:none` 就是它。 */
  var FRAMES = {
    none: { on: 0, hw: 0, hz: 0, hr: 0 },
    arch: { on: 1, hw: 0.36, hz: 0.22, hr: 1.55 },
    pipeBundle: { on: 1, hw: 0.6, hz: 0.07, hr: 1.05 },
    truss: { on: 1, hw: 0.2, hz: 0.26, hr: 1.35 },
    plateRing: { on: 1, hw: 0.95, hz: 0.05, hr: 0.55 },
    bone: { on: 1, hw: 0.45, hz: 0.14, hr: 1.8 }
  };

  var MATERIALS = {
    concrete: { metal: 0.0, lo: 0.58, hi: 0.92, env: 0.85, sat: 0.28 },
    rustMetal: { metal: 0.8, lo: 0.34, hi: 0.74, env: 1.25, sat: 0.5 },
    neon: { metal: 0.2, lo: 0.16, hi: 0.36, env: 1.1, sat: 1.2 },
    mirror: { metal: 1.0, lo: 0.03, hi: 0.15, env: 2.4, sat: 0.7 },
    organic: { metal: 0.05, lo: 0.38, hi: 0.62, env: 1.0, sat: 0.95 },
    glass: { metal: 0.0, lo: 0.05, hi: 0.18, env: 1.8, sat: 0.65 },
    ceramic: { metal: 0.0, lo: 0.12, hi: 0.3, env: 1.2, sat: 0.55 }
  };

  /* ---- 数据纹理：seed 的唯一出口。改 seed = 重写 96 个字节。 ---- */
  function makeTex(data, w, h, linear) {
    var t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    var f = linear ? THREE.LinearFilter : THREE.NearestFilter;
    t.magFilter = f;
    t.minFilter = f;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  /* detail 纹理：512² RGBA8，按需重建。1×1 占位是因为 uniform 不能是 null ——
   * 采样 null 会让整帧黑掉，而这条路径只在 `rebuildDetail` 之前存在一瞬。 */
  var detailTex = makeTex(new Uint8Array([128, 128, 255, 255]), 1, 1, true);
  U.uDetail.value = detailTex;
  var detailKey = '';

  function rebuildDetail() {
    var kind = dna.ids.detail;
    if (kind === detailKey) return;
    detailKey = kind;
    var S = 512;
    var tex = new THREE.DataTexture(buildDetail(kind, S, 20261129), S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    if (detailTex) detailTex.dispose();
    detailTex = tex;
    U.uDetail.value = tex;
  }

  var shapeTex = makeTex(new Uint8Array(48 * 2 * 4), 48, 2, true);
  /* 48 texel × RGBA = 192 字节。写成 48 会让 `texSubImage2D` 报
   * 「ArrayBufferView not big enough」，而且前 48 个 texel 之后的写入静默丢失。 */
  var flagTex = makeTex(new Uint8Array(48 * 4), 48, 1, false);
  U.uCellShape.value = shapeTex;
  U.uCellFlag.value = flagTex;

  function enc(v, lo, hi) {
    var t = (v - lo) / (hi - lo);
    return Math.max(0, Math.min(255, Math.round(t * 255)));
  }

  /* 当前维度解析结果。**每帧重算**，不缓存。
   *
   * 之前它只在 `rebuildCells` 的 key 变化时更新，而 `rebuildDetail` /
   * `rebuildDecor` / `rebuildEnv` / `rebuildExterior` 全读它 —— 于是改
   * 「表面细节」或种子时它们看到的是上一次的 `dna`，一个都不刷新；只有动
   * 「逐节变异」（那个 key 里的另一项）才连带把所有东西更新一遍。六次
   * `indexOf` 的成本可以忽略，别为它引入第二份时序。 */
  var dna = resolveDna(P);
  var dnaKey = '';

  function rebuildCells() {
    var variety = Number(P.variety) || 0;
    /* **不带 `next.dna`。** 截面纹理的抖动必须与种子无关：带上它的话，拖种子
     * 会连带改写每节的截面系数，用户看到的是「隧道本身在变」，而这正是要
     * 避免的那件事。种子只活在 `rebuildDecor` 里。 */
    var key = dna.ids.section + '|' + Math.round(variety * 100);
    if (key === dnaKey) return;
    dnaKey = key;

    var sc = sectionCoeffs(dna.ids.section);
    var shape = shapeTex.image.data;
    var flag = flagTex.image.data;

    for (var i = 0; i < 48; i++) {
      var j1 = (rnd01(20261129, i, 1) - 0.5) * 2 * variety;
      var j2 = (rnd01(20261129, i, 2) - 0.5) * 2 * variety;
      var j3 = (rnd01(20261129, i, 3) - 0.5) * 2 * variety;

      var o = i * 4;
      shape[o] = enc(sc[0] * 0.7 + j1 * 0.08, -0.4, 0.4);
      shape[o + 1] = enc(sc[1], 0, 16);
      shape[o + 2] = enc(sc[2] * 0.7 + j2 * 0.05, -0.4, 0.4);
      shape[o + 3] = enc(sc[3], 0, 16);

      var o2 = 48 * 4 + i * 4;
      shape[o2] = enc(sc[4], -0.4, 0.4);
      shape[o2 + 1] = enc(sc[5], 0, 16);
      shape[o2 + 2] = enc(1 + j3 * 0.11, 0.86, 1.14);
      shape[o2 + 3] = 0;

      flag[i * 4] = Math.floor(rnd01(20261129, i, 7) * 255);
      flag[i * 4 + 1] = Math.floor(rnd01(20261129, i, 8) * 255);
      flag[i * 4 + 2] = Math.floor(rnd01(20261129, i, 9) * 255);
      flag[i * 4 + 3] = Math.floor(rnd01(20261129, i, 10) * 255);
    }
    shapeTex.needsUpdate = true;
    flagTex.needsUpdate = true;
  }

  /* ---- 几何：一份周期 + 一份平移副本，接缝处位置完全重合 ---- */
  var raw = buildShell(145, 64);
  var shellGeo = new THREE.BufferGeometry();
  shellGeo.setAttribute('position', new THREE.BufferAttribute(raw.position, 3));
  shellGeo.setAttribute('normal', new THREE.BufferAttribute(raw.normal, 3));
  shellGeo.setAttribute('aTunnelUv', new THREE.BufferAttribute(raw.uv, 2));
  shellGeo.setIndex(new THREE.BufferAttribute(raw.index, 1));

  /* ---- 装饰构件：种子的唯一落点 ---- */
  var DECOR_CELLS = 48;
  var DECOR_SLOTS = 12;
  /* 每个 cell 放三个构件位：只放一个的话，近处三四十米全被管壁填满、
   * 远处又挤成一团，中间没有层次。 */
  var DECOR_PER_CELL = 3;
  var decorRaw = buildDecor(DECOR_CELLS * DECOR_PER_CELL, DECOR_SLOTS);
  var decorGeo = new THREE.BufferGeometry();
  decorGeo.setAttribute('position', new THREE.BufferAttribute(decorRaw.position, 3));
  decorGeo.setAttribute('normal', new THREE.BufferAttribute(decorRaw.normal, 3));
  decorGeo.setAttribute('aDecor', new THREE.BufferAttribute(decorRaw.tag, 2));
  decorGeo.setIndex(new THREE.BufferAttribute(decorRaw.index, 1));

  var decorTex = makeTex(new Uint8Array(DECOR_CELLS * DECOR_SLOTS * 4), DECOR_CELLS, DECOR_SLOTS, false);
  U.uDecor.value = decorTex;
  var decorKey = '';

  function rebuildDecor() {
    /* 种子 + 变异强度是仅有的两个输入。改半径 / 截面 / 扭转**不进这个 key**，
     * 所以那些滑杆永远不重建装饰 —— 它们是骨架，构件挂在上面跟着走。 */
    var key = dna.dna + '|' + Math.round((Number(P.variety) || 0) * 100) + '|' + Math.round((Number(P.seed) || 0));
    if (key === decorKey) return;
    decorKey = key;

    var variety = Number(P.variety) || 0;
    var slotCount = Math.max(2, Math.round(Number(P.decorCount) || 6));
    var data = decorTex.image.data;
    for (var c = 0; c < DECOR_CELLS; c++) {
      for (var sl = 0; sl < DECOR_SLOTS; sl++) {
        var o = (c * DECOR_SLOTS + sl) * 4;
        var h = rnd01(dna.dna, c * 31 + sl * 7, 11);
        /* 只有前 slotCount 个槽参与；其余写 0（着色器里也会被 count 挡一次）。 */
        var on = sl < slotCount && h < 0.35 + variety * 0.62 ? 255 : 0;
        data[o] = on;
        data[o + 1] = Math.floor(rnd01(dna.dna, c * 31 + sl * 7, 13) * 255);
        data[o + 2] = Math.floor(rnd01(dna.dna, c * 31 + sl * 7, 17) * 255);
        data[o + 3] = Math.floor(rnd01(dna.dna, c * 31 + sl * 7, 19) * 255);
      }
    }
    decorTex.needsUpdate = true;
  }

  /* ---- 材质 ---- */
  var mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.6,
    metalness: 0.2,
    side: THREE.DoubleSide
  });

  mat.onBeforeCompile = function (shader) {
    for (var k in U) shader.uniforms[k] = U[k];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + TUNNEL_VERT_HEAD)
      .replace(
        '#include <beginnormal_vertex>',
        [
          'tCompute(position);',
          'vZc = position.z;',
          'vAng = atan(position.y, position.x);',
          'vDetailUv = aTunnelUv;',
          'vTanV = normalize(normalMatrix * gTan);',
          'vBitV = normalize(normalMatrix * gBit);',
          'vNrmV = normalize(normalMatrix * gNrm);',
          /* 整个 chunk 被换掉，`objectNormal` 的声明也在这里 —— 写成赋值会
           * 「变量未声明」编译失败，而且 three 只把错误打在 console 上。 */
          'vec3 objectNormal = gNrm;'
        ].join('\n')
      )
      .replace('#include <begin_vertex>', 'vec3 transformed = gPos;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + TUNNEL_FRAG_HEAD)
      .replace(
        '#include <clipping_planes_fragment>',
        [
          '#include <clipping_planes_fragment>',
          'vec4 tFlag = tFlagAt(vZc);',
          'float tEdge = min(fract(vZc), 1.0 - fract(vZc));',
          /* 「每 N 个单元开 M 个」是可数的规律，不是概率阈值：用户要的是节奏，
           * 不是「大概开了三成」。保留 4% 的边让切口有厚度。 */
          'float tCellIdx = floor(vZc);',
          'float tGroup = max(1.0, uOpenEvery);',
          'float tSlot = tCellIdx - floor(tCellIdx / tGroup) * tGroup;',
          'if (uOpenCount > 0.5 && tSlot < uOpenCount && tEdge > 0.04) discard;'
        ].join('\n')
      )
      .replace(
        '#include <map_fragment>',
        [
          'tDet = texture2D(uDetail, vec2(vDetailUv.x * uUTiles, vDetailUv.y * uVTiles));',
          'float tH = tDet.r;',
          'float tWear = uWear * mix(1.0, tFlag.a, 0.6);',
          /* 饱和度由材质给：混凝土配荧光洋红是"塑料"最直接的一种，而用户设的
           * 主色不该被材质悄悄顶掉 —— 去饱和保住色相，只压浓度。 */
          'float tLum = dot(uTint, vec3(0.2126, 0.7152, 0.0722));',
          'vec3 tCol = mix(vec3(tLum), uTint, uTintSat);',
          'vec3 tBase = tCol * (0.42 + 0.86 * tH) * (1.0 - 0.38 * tWear);',
          'diffuseColor.rgb *= tBase;'
        ].join('\n')
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(uRoughLo, uRoughHi, 1.0 - tH) + 0.12 * tWear;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = uMetal;')
      .replace(
        '#include <normal_fragment_begin>',
        [
          '#include <normal_fragment_begin>',
          'vec3 tMapN = tDet.gba * 2.0 - 1.0;',
          'vec3 tNn = normalize(vNrmV);',
          'vec3 tTt = normalize(vTanV - tNn * dot(tNn, vTanV));',
          'vec3 tBt = normalize(cross(tNn, tTt));',
          'normal = normalize(tNn + (tTt * tMapN.x + tBt * tMapN.y) * uBump);'
        ].join('\n')
      )
      .replace(
        '#include <emissivemap_fragment>',
        [
          /* 每节接缝一圈亮带。**纵深感的第一个来源**：没有它，管壁是一个没有*/
          /* 距离线索的连续曲面，观众读不出「往前走了多远」。 */
          'float tBand = 1.0 - smoothstep(0.0, 0.05, abs(fract(vZc + 0.5) - 0.5));',
          'float tGlowMask = smoothstep(0.78, 0.99, tH) * 0.55 + tBand * 0.8;',
          'totalEmissiveRadiance += uGlow * tGlowMask * uEmissive;'
        ].join('\n')
      );
  };
  mat.customProgramCacheKey = function () { return 'tunnel-wall'; };

  /* 装饰用第二个材质：它的顶点逻辑完全不同（从 aDecor 查槽位、绕轴均布），
   * 片段逻辑则简化为纯色 + 自发光。共用一个材质会把两套顶点管线混在一份
   * shader 里，而 `customProgramCacheKey` 一旦相同就会互相串程序。 */
  var matDecor = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.55,
    metalness: 0.2,
    side: THREE.DoubleSide
  });
  matDecor.onBeforeCompile = function (shader) {
    for (var k in U) shader.uniforms[k] = U[k];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + TUNNEL_VERT_HEAD + '\n' + DECOR_VERT)
      .replace('#include <beginnormal_vertex>', 'tDecor();\nvec3 objectNormal = gDNrm;')
      .replace('#include <begin_vertex>', 'vec3 transformed = gDPos;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + DECOR_FRAG)
      .replace(
        '#include <map_fragment>',
        [
          'float tLum2 = dot(uTint, vec3(0.2126, 0.7152, 0.0722));',
          'diffuseColor.rgb *= mix(vec3(tLum2), uTint, uTintSat) * 0.62;'
        ].join('\n')
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = uRoughHi * 0.8;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = uMetal * 0.7;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += uGlow * vDecorEmit;');
  };
  matDecor.customProgramCacheKey = function () { return 'tunnel-decor'; };

  var mesh = new THREE.Mesh(shellGeo, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);

  var mesh2 = new THREE.Mesh(shellGeo, mat);
  mesh2.frustumCulled = false;
  scene.add(mesh2);

  /* ---- 外景：洞口外面那层。没有它，`discard` 出来的破口就是纯黑，--------
   * 而「破口外面什么都没有」和「破口没生效」在画面上分不出来。 */
  var outerGeo = new THREE.CylinderGeometry(1, 1, 1, 40, 1, true);
  var outerMat = new THREE.MeshBasicMaterial({
    /* 白色：`color` 与 `map` 是相乘的，写一个暗色等于把整张图再压一遍。 */
    color: 0xffffff,
    side: THREE.BackSide,
    fog: false
  });
  var outerMesh = new THREE.Mesh(outerGeo, outerMat);
  outerMesh.rotation.x = Math.PI / 2;
  outerMesh.frustumCulled = false;
  scene.add(outerMesh);

  var EXTERIORS = {
    none: { on: 0, base: '#000000', ink: 'rgba(0,0,0,0)', mode: 0 },
    city: { on: 1, base: '#16243a', ink: 'rgba(255,206,140,0.75)', mode: 1 },
    monolith: { on: 1, base: '#20242e', ink: 'rgba(150,172,200,0.55)', mode: 2 },
    pipes: { on: 1, base: '#18232c', ink: 'rgba(140,215,235,0.5)', mode: 3 },
    void: { on: 1, base: '#000000', ink: 'rgba(90,120,255,0.12)', mode: 4 }
  };

  var outerTex = null;
  var outerKey = '';

  function buildOuterTex(kind) {
    var e = EXTERIORS[kind] || EXTERIORS.none;
    var w = 256;
    var h = 128;
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var g = cv.getContext('2d');
    g.fillStyle = e.base;
    g.fillRect(0, 0, w, h);
    g.fillStyle = e.ink;
    var i;
    if (e.mode === 1) {
      /* 城市：竖条窗格，高度随机。 */
      for (i = 0; i < 90; i++) {
        var bx = rnd01(7, i, 1) * w;
        var bh = (0.15 + rnd01(7, i, 2) * 0.6) * h;
        var bw = 2 + rnd01(7, i, 3) * 5;
        g.fillRect(bx, h - bh, bw, bh);
        g.fillStyle = 'rgba(255,220,160,0.18)';
        for (var row = 0; row < 6; row++) {
          g.fillRect(bx + 1, h - bh + row * (bh / 6) + 2, bw - 2, 1);
        }
        g.fillStyle = e.ink;
      }
    } else if (e.mode === 2) {
      /* 巨碑：几条极高的竖条。 */
      for (i = 0; i < 14; i++) {
        var mx = (i / 14) * w + rnd01(9, i, 1) * 8;
        g.fillRect(mx, 0, 3 + rnd01(9, i, 2) * 10, h);
      }
    } else if (e.mode === 3) {
      /* 管网：横向长管。 */
      for (i = 0; i < 26; i++) {
        var py = rnd01(11, i, 1) * h;
        g.fillRect(0, py, w, 1 + rnd01(11, i, 2) * 3);
      }
    } else if (e.mode === 4) {
      /* 虚空：几点极淡的星。 */
      for (i = 0; i < 60; i++) {
        g.fillRect(rnd01(13, i, 1) * w, rnd01(13, i, 2) * h, 1, 1);
      }
    }
    var t = new THREE.CanvasTexture(cv);
    t.wrapS = THREE.RepeatWrapping;
    /* v 方向必须重复。圆柱的 v 是 0..1 一整条，而它被缩放到 192 m 长 ——
     * 不重复的结果就是「一张图拉成一条竖带」，也就是「被拉长的色块」。 */
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(6, 18);
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  function rebuildExterior() {
    var kind = dna.ids.exterior;
    if (kind === outerKey) return;
    outerKey = kind;
    var e = EXTERIORS[kind] || EXTERIORS.none;
    outerMesh.visible = e.on > 0;
    if (outerTex) outerTex.dispose();
    outerTex = buildOuterTex(kind);
    outerMat.map = outerTex;
    outerMat.needsUpdate = true;
  }

  var decorMesh = new THREE.Mesh(decorGeo, matDecor);
  decorMesh.frustumCulled = false;
  scene.add(decorMesh);
  var decorMesh2 = new THREE.Mesh(decorGeo, matDecor);
  decorMesh2.frustumCulled = false;
  scene.add(decorMesh2);

  /* ---- 灯光：一盏主光 + 一盏补光。环境项全部来自 envMap。 ---- */
  var keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
  keyLight.position.set(-0.35, 0.9, 0.5);
  scene.add(keyLight);
  var fill = new THREE.DirectionalLight(0x88aaff, 1.15);
  fill.position.set(0.7, -0.35, -0.45);
  scene.add(fill);
  scene.fog = new THREE.FogExp2(0x070a10, 0.002);

  /* ---- 环境贴图：程序化等距柱状。仓库里没有任何 .hdr，这是唯一的环境源。
   * 没有它，metalness=1 就是一个黑洞 —— 这是「塑料感」最大的单一来源。 ---- */
  /* 六套环境探针。IBL 是 PBR 的生命线：没有它，metalness=1 就是一个黑洞。
   * 每套是「渐变 + 两块柔光箱」，颜色决定整条隧道的冷暖。 */
  var ENVS = {
    neonNight: { top: '#3d4d78', mid: '#141d33', bot: '#0a0d16', a: 'rgba(255,120,210,0.55)', b: 'rgba(70,200,255,0.5)' },
    dusk: { top: '#6b4030', mid: '#2e1f1a', bot: '#14100e', a: 'rgba(255,178,96,0.62)', b: 'rgba(255,96,64,0.32)' },
    industrialCold: { top: '#4a5560', mid: '#20262c', bot: '#101418', a: 'rgba(206,232,255,0.55)', b: 'rgba(150,180,200,0.3)' },
    bioGlow: { top: '#1a3a2e', mid: '#0c1d18', bot: '#06100c', a: 'rgba(120,255,180,0.55)', b: 'rgba(60,200,140,0.3)' },
    hardLight: { top: '#2a2a2a', mid: '#101010', bot: '#050505', a: 'rgba(255,255,255,0.88)', b: 'rgba(255,255,255,0.5)' },
    starfield: { top: '#05060a', mid: '#020306', bot: '#000000', a: 'rgba(180,200,255,0.3)', b: 'rgba(255,255,255,0.22)' }
  };

  function buildEnv(kind) {
    var e = ENVS[kind] || ENVS.neonNight;
    var w = 128;
    var h = 64;
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var g = cv.getContext('2d');
    var grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, e.top);
    grd.addColorStop(0.45, e.mid);
    grd.addColorStop(0.5, e.bot);
    grd.addColorStop(1, e.mid);
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
    g.fillStyle = e.a;
    g.beginPath();
    g.ellipse(w * 0.22, h * 0.3, w * 0.09, h * 0.16, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = e.b;
    g.beginPath();
    g.ellipse(w * 0.7, h * 0.34, w * 0.07, h * 0.13, 0, 0, Math.PI * 2);
    g.fill();
    if (kind === 'starfield') {
      g.fillStyle = 'rgba(255,255,255,0.75)';
      for (var i = 0; i < 90; i++) {
        var x = rnd01(20261129, i, 1) * w;
        var y = rnd01(20261129, i, 2) * h * 0.9;
        g.fillRect(x, y, 1, 1);
      }
    }
    var t = new THREE.CanvasTexture(cv);
    t.mapping = THREE.EquirectangularReflectionMapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  var envTex = buildEnv('neonNight');
  var envKey = '';
  scene.environment = envTex;
  /* 必须同时挂到材质上：`scene.environment` 不会刷新 envMapIntensity。 */
  mat.envMap = envTex;
  mat.envMapIntensity = 1.2;
  matDecor.envMap = envTex;
  matDecor.envMapIntensity = 1.0;

  function rebuildEnv() {
    if (dna.ids.env === envKey) return;
    envKey = dna.ids.env;
    var next = buildEnv(dna.ids.env);
    scene.environment = next;
    mat.envMap = next;
    matDecor.envMap = next;
    if (envTex) envTex.dispose();
    envTex = next;
  }

  /* ---- 后处理资源 ---- */
  var POST = {
    uExposure: { value: 1 },
    uBloom: { value: 0.45 },
    uVignette: { value: 0.4 },
    uGrain: { value: 0.02 },
    uTime: { value: 0 },
    uThr: { value: 1.05 }
  };

  var quadScene = new THREE.Scene();
  var quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  var quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
  quadMesh.frustumCulled = false;
  quadScene.add(quadMesh);

  function postMat(frag, uniforms) {
    return new THREE.ShaderMaterial({
      vertexShader: POST_VERT,
      fragmentShader: frag,
      uniforms: uniforms,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending
    });
  }

  var matBright = postMat(POST_BRIGHT, { uTex: { value: null }, uThr: POST.uThr });
  var matBlur = postMat(POST_BLUR, { uTex: { value: null }, uDir: { value: new THREE.Vector2() } });
  var matComp = postMat(POST_COMPOSITE, {
    uScene: { value: null },
    uB0: { value: null },
    uB1: { value: null },
    uB2: { value: null },
    uExposure: POST.uExposure,
    uBloom: POST.uBloom,
    uVignette: POST.uVignette,
    uGrain: POST.uGrain,
    uTime: POST.uTime
  });

  var rtScene = null;
  var rtBright = null;
  var rtTmp = null;
  var rtB = [];

  function rtOpts(depth) {
    return {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: depth,
      stencilBuffer: false
    };
  }

  function disposePost() {
    if (rtScene) rtScene.dispose();
    if (rtBright) rtBright.dispose();
    if (rtTmp) rtTmp.dispose();
    for (var i = 0; i < rtB.length; i++) rtB[i].dispose();
    rtScene = rtBright = rtTmp = null;
    rtB = [];
  }

  function buildPost(w, h) {
    disposePost();
    var aa = String(P.aa) === '2x' ? 2 : 1;
    var sw = Math.max(2, Math.round(w) * aa);
    var sh = Math.max(2, Math.round(h) * aa);
    rtScene = new THREE.WebGLRenderTarget(sw, sh, rtOpts(true));
    rtBright = new THREE.WebGLRenderTarget(Math.max(2, sw >> 1), Math.max(2, sh >> 1), rtOpts(false));
    rtTmp = new THREE.WebGLRenderTarget(Math.max(2, sw >> 1), Math.max(2, sh >> 1), rtOpts(false));
    rtB = [];
    for (var i = 0; i < 3; i++) {
      var div = 1 << (i + 1);
      rtB.push(new THREE.WebGLRenderTarget(Math.max(2, Math.round(sw / div)), Math.max(2, Math.round(sh / div)), rtOpts(false)));
    }
  }

  buildPost(Math.max(2, ctx.width), Math.max(2, ctx.height));

  /* ---- 每帧 ---- */
  var tmpPos = new THREE.Vector3();
  var tmpLook = new THREE.Vector3();

  function sync() {
    var cell = Number(P.cell) || 4;
    var radius = Number(P.radius) || 2.2;
    var bend = Number(P.bend) || 0;
    var pc = pathCoeffs(dna.seed);
    var Lm = 48 * cell;

    U.uCell.value = cell;
    U.uRadius.value = radius;
    U.uBend.value = pathAmp(bend, cell, radius);
    U.uRib.value = Number(P.rib) || 0;
    U.uRough.value = Number(P.rough) || 0;
    U.uPathA.value.set(pc.k1, pc.ph1, 0, 0);
    U.uPathB.value.set(pc.k2, pc.ph2, 0, 0);
    /* 扭转量化成整圈：`twist` 是 rad/m，一整圈必须落在周期末尾。 */
    U.uTwistN.value = (Math.round(((Number(P.twist) || 0) * Lm) / 6.28318530718) * 6.28318530718) / 48;
    U.uWear.value = Number(P.wear) || 0;
    U.uEmissive.value = Number(P.emissive) || 0;
    U.uSides.value = Number(P.sides) || 0;
    U.uOpenEvery.value = Math.max(1, Math.round(Number(P.openEvery) || 1));
    U.uOpenCount.value = Math.max(0, Math.round(Number(P.openCount) || 0));
    U.uTint.value.set(String(P.tint || '#c3c0b8'));
    U.uGlow.value.set(String(P.glow || '#8fb6c8'));
    U.uBump.value = 0.4 + (Number(P.rough) || 0) * 2.4;

    /* uv 的重复次数必须是**整数**：环向 0..1 与轴向 0..1 各自首尾相接，
     * 非整数会在接缝处露一条贴图错位的硬线。 */
    /* 纹理块的世界尺寸。2.2 m 在默认半径（2.8 m，周长 ~17.6 m）下把板缝压到
     * 「每 27 cm 一条」，读起来是百叶窗而不是墙面；6 m 给出接近真实的板宽。 */
    var tile = 6.0 / Math.max(0.2, Number(P.detailScale) || 1);
    U.uUTiles.value = Math.max(1, Math.round((6.28318530718 * radius) / tile));
    U.uVTiles.value = Math.max(1, Math.round((48 * cell) / tile));

    var m = MATERIALS[dna.ids.material] || MATERIALS.concrete;
    U.uMetal.value = m.metal;
    U.uTintSat.value = m.sat;
    U.uRoughLo.value = m.lo;
    U.uRoughHi.value = m.hi;
    U.uDecorCount.value = Math.max(2, Math.round(Number(P.decorCount) || 6));
    var f = FRAMES[dna.ids.frame] || FRAMES.arch;
    U.uFrameHalf.value = new THREE.Vector4(f.on, f.hw, f.hz, f.hr);
    U.uShapeN.value = Math.max(3, Math.min(12, Math.round(Number(P.shapeN) || 6)));
    U.uDecorSize.value = Number(P.decorSize) || 1;
    POST.uExposure.value = Number(P.exposure) || 1;
    POST.uBloom.value = Number(P.bloom) || 0;
    POST.uVignette.value = Number(P.vignette) || 0;
    POST.uGrain.value = Number(P.grain) || 0;
    mat.envMapIntensity = m.env * (Number(P.envInt) || 0);
    matDecor.envMapIntensity = m.env * 0.8 * (Number(P.envInt) || 0);
    scene.fog.density = 0.002 + (Number(P.fog) || 0) * 0.02;
  }

  function placeCamera(t) {
    var cell = Number(P.cell) || 4;
    var radius = Number(P.radius) || 2.2;
    var bend = Number(P.bend) || 0;
    var speed = Number(P.speed) || 0;
    var Lm = 48 * cell;
    var pc = pathCoeffs(dna.seed);
    var amp = pathAmp(bend, cell, radius);

    /* 闭式：`mod` 保证回绕那一帧与起点一致，没有任何累加。 */
    var s = (((t * speed) % Lm) + Lm) % Lm;
    var zc = s / cell;
    var p0 = pathAtJS(pc, amp, zc);

    /*
     * 朝向取路径的**切线**，不是「前方 24 米处那个点」。
     *
     * 后者在弯道上会让视线斜穿管壁：镜头贴着一边的壁面，画面读起来是「一块
     * 巨大的曲面」而不是「一条通道」。取切线之后，弯道体现在壁面自身在视野里
     * 的弯曲上 —— 那才是第一人称在管子里飞的样子。
     */
    var eps = 0.6;
    var p1 = pathAtJS(pc, amp, zc + eps);
    var dz = eps * cell;
    var dx = p1.x - p0.x;
    var dy = p1.y - p0.y;
    var inv = 1 / Math.max(1e-6, Math.sqrt(dx * dx + dy * dy + dz * dz));
    var look = Math.max(24, cell * 6);

    var off = (Number(P.offset) || 0) * radius * 0.55;
    var roll = Number(P.roll) || 0;

    tmpPos.set(p0.x + off, p0.y, s);
    tmpLook.set(p0.x + off + dx * inv * look, p0.y + dy * inv * look, s + dz * inv * look);

    camera.position.copy(tmpPos);
    camera.up.set(Math.sin(roll), Math.cos(roll), 0);
    camera.lookAt(tmpLook);

    /*
     * `fov` 是**垂直**视场角，而管道只在水平方向被"撑满"。
     *
     * 宽画幅（2.35:1、超宽舞台）下 48° 垂直会被换算成将近 100° 水平 ——
     * 在半径 2.8 m 的管子里，画面左右两侧直接看穿到管外，渲出来是「中间一个
     * 环、四周纯黑」。所以给**水平**视场一个上限，超了就把垂直 fov 收窄。
     */
    var vFov = (Number(P.fov) || 60) * Math.PI / 180;
    var maxHFov = 1.48;
    var hFov = 2 * Math.atan(Math.tan(vFov * 0.5) * camera.aspect);
    if (hFov > maxHFov) vFov = 2 * Math.atan(Math.tan(maxHFov * 0.5) / Math.max(0.2, camera.aspect));
    camera.fov = vFov * 180 / Math.PI;
    camera.updateProjectionMatrix();

    /* 第二份副本接在周期末尾，保证视距内永远有东西。 */
    mesh2.position.set(0, 0, Lm);
    decorMesh2.position.set(0, 0, Lm);
    outerMesh.scale.set(radius * 6, Lm, radius * 6);
    outerMesh.position.set(0, 0, Lm * 0.5);
  }

  rebuildCells();
  rebuildDetail();
  rebuildDecor();
  rebuildEnv();
  rebuildExterior();
  sync();
  placeCamera(0);

  return {
    scene: scene,
    camera: camera,

    update: function (t, frame) {
      /* 先解维度，再跑各个 rebuild —— 顺序反了它们就读到上一帧的 dna。 */
      dna = resolveDna(P);
      rebuildCells();
      rebuildDetail();
      rebuildDecor();
      rebuildEnv();
      rebuildExterior();
      sync();
      placeCamera(t);
      POST.uTime.value = t;
    },

    /* 自渲染接管口：整帧由这里负责。
     *
     * 顺序固定 —— 场景进 HDR 缓冲 → 亮部提取 → 三级模糊 → 合成到画布。
     * `renderer.setClearColor` 会改全局状态，但每个片段每帧都会重设一次，
     * 而且宿主已经替我们还原了 renderTarget / autoClear。 */
    render: function (renderer) {
      if (!rtScene) return;
      var transparent = String(P.bgMode || 'solid') === 'transparent';
      renderer.setClearColor(new THREE.Color(String(P.bg || '#070a10')), transparent ? 0 : 1);

      renderer.setRenderTarget(rtScene);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      quadMesh.material = matBright;
      matBright.uniforms.uTex.value = rtScene.texture;
      renderer.setRenderTarget(rtBright);
      renderer.render(quadScene, quadCam);

      /* 每级先横后纵，用 rtTmp 做 ping-pong；级与级之间降采样，
       * 得到「小半径 + 大范围」叠在一起的光晕。 */
      var src = rtBright;
      for (var i = 0; i < 3; i++) {
        var dst = rtB[i];
        var sx = 1 / Math.max(2, dst.width);
        var sy = 1 / Math.max(2, dst.height);
        matBlur.uniforms.uTex.value = src.texture;
        matBlur.uniforms.uDir.value.set(sx * 1.5, 0);
        quadMesh.material = matBlur;
        renderer.setRenderTarget(rtTmp);
        renderer.render(quadScene, quadCam);

        matBlur.uniforms.uTex.value = rtTmp.texture;
        matBlur.uniforms.uDir.value.set(0, sy * 1.5);
        renderer.setRenderTarget(dst);
        renderer.render(quadScene, quadCam);
        src = dst;
      }

      quadMesh.material = matComp;
      matComp.uniforms.uScene.value = rtScene.texture;
      matComp.uniforms.uB0.value = rtB[0].texture;
      matComp.uniforms.uB1.value = rtB[1].texture;
      matComp.uniforms.uB2.value = rtB[2].texture;
      renderer.setRenderTarget(null);
      renderer.render(quadScene, quadCam);
    },

    resize: function (w, h) {
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      buildPost(w, h);
    },

    dispose: function () {
      shellGeo.dispose();
      decorGeo.dispose();
      mat.dispose();
      matDecor.dispose();
      decorTex.dispose();
      shapeTex.dispose();
      flagTex.dispose();
      detailTex.dispose();
      envTex.dispose();
      if (outerTex) outerTex.dispose();
      outerGeo.dispose();
      outerMat.dispose();
      disposePost();
      matBright.dispose();
      matBlur.dispose();
      matComp.dispose();
      quadMesh.geometry.dispose();
    }
  };
}
