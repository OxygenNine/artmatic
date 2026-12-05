/**
 * aliases.ts — 中文用户对「特效 / 生成器 / 转场」的**口语说法**（≠ 界面显示名）。
 *
 * 显示名（「辉光」「彩条」）已经在 `media.ts` 的 `fx.*` / `algo.*` 里，别名表
 * 会自动把它们也算进去；这里只补**显示名之外**最常被说的那些词
 * （「马赛克」→ `pixelate`、「老电视」→ `vhs`、「生命游戏」→ `game-of-life`）。
 *
 * 为什么放在语言表这一侧：别名是**语言相关**的用户词汇，不是 def 的属性 ——
 * 中文用户说「黑洞」，英文用户说的是 `black hole`，同一张表不能同时服务两边。
 * 现在只有一门语言，所以 `agent/def-aliases.ts` 直接取这一份；加第二门语言时
 * 它应当随 `MessageKey` 一起进入 `Catalog`（别名表按 locale 各一份）。
 *
 * 键必须是**真实存在的 def id**：`tests/unit/agent-def-aliases.test.ts` 会逐个
 * 断言。运行期对不存在的键静默跳过（插件被卸载之后它的同义词自然失效）。
 */

export const DEF_SYNONYMS = {
  effect: {
    glow: ['发光', '光晕'],
    blur: ['模糊'],
    sharpen: ['锐化'],
    edges: ['边缘检测', '描边'],
    emboss: ['浮雕'],
    mirror: ['镜像', '对称'],
    flip: ['翻转'],
    swirl: ['旋涡', '漩涡'],
    ripple: ['水波', '波纹'],
    fisheye: ['鱼眼'],
    kaleido: ['万花筒'],
    halftone: ['半色调', '网点'],
    thermal: ['热成像'],
    ascii: ['字符画', 'ascii art'],
    feedback: ['反馈'],
    echo: ['残影'],
    ghosting: ['拖影'],
    godray: ['体积光', '耶稣光'],
    'lens-flare': ['镜头光斑'],
    'sobel-neon': ['霓虹'],
    'channel-split': ['通道分离', '色差'],
    'pixel-sort': ['像素排序'],
    pixelate: ['马赛克'],
    melt: ['融化'],
    polar: ['极坐标'],
    tunnel: ['隧道', '虫洞'],
    vhs: ['老电视', '录像带', '磁带'],
    vignette: ['暗角'],
    grain: ['噪点', '颗粒'],
    scanlines: ['扫描线'],
    posterize: ['色阶'],
    stutter: ['抽帧', '卡顿'],
    'soviet-quality': ['苏式画质'],
  },
  generator: {
    mandelbrot: ['曼德勃罗', '分形'],
    mandelbulb: ['曼德尔球', '分形三维'],
    kleinian: ['极限圆'],
    apollonian: ['阿波罗垫'],
    buddhabrot: ['佛分形'],
    newton: ['牛顿分形'],
    'reaction-diffusion': ['反应扩散'],
    'game-of-life': ['康威生命游戏', '细胞自动机'],
    'brians-brain': ['布莱恩大脑'],
    'langtons-ant': ['兰顿蚂蚁'],
    wireworld: ['线世界'],
    sandpile: ['沙堆'],
    smoke: ['烟雾'],
    'noise-field': ['流场', '噪声场'],
    streamlines: ['流线'],
    particles: ['粒子'],
    gradient: ['渐变'],
    bars: ['彩条', '测试卡'],
    grid: ['网格'],
    horizon: ['地平线'],
    'tunnel-3d': ['3d 隧道'],
    polyhedron: ['多面体'],
    menger: ['门格海绵'],
    lsystem: ['l 系统', '分形树'],
    lyapunov: ['李雅普诺夫'],
    bifurcation: ['分岔图'],
    'chaos-game': ['混沌游戏'],
    'cyclic-ca': ['循环元胞自动机'],
    dla: ['扩散限制凝聚'],
    snowflake: ['雪花'],
    'volumetric-cloud': ['体积云'],
    'scene-3d': ['3d 场景'],
    letterbox: ['黑边', '信箱'],
    'qr-code': ['二维码'],
    'extrude-material': ['挤出'],
    'black-hole': ['黑洞'],
  },
  /** 转场的显示名已经在 `transitions.ts` 里，暂无额外口语说法。 */
  transition: {},
} as const;
