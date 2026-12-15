/**
 * effects.ts — 特效**目录**的文案：一句话说明 + 画面意图名与说明。
 *
 * 前缀：`fx.desc.*`（每个特效一句，与 `media.ts` 里的 `fx.<id>` 显示名配对）、
 * `fx.agentDesc.*`（Agent 能力清单与拼图候选用，与界面短 gloss 分开的详细版）、
 * `fx.intent.*` / `fx.intentDesc.*`（画面意图，选择器与 Agent 共用）。
 *
 * 说明的写法约定：**「它做了什么」而不是「它很好」**，一句，句尾带句号。
 * 七十多条要成批读下来，句式统一才读得动 —— 这也是把目录集中在一个文件
 * （`effects/catalog.ts`）的理由之一。
 *
 * `fx.agentDesc.*` 是给模型读的，除了「做了什么」还必须写清：输入条件
 * （什么素材上看不出/需要运动或暗底等）和参数离开默认值后的质变
 * （反向、模式切换、颜色可任意、归零是否恒等）。UI 文案保持短 gloss 不动 ——
 * 两套读者不同，合起来只会让其中一边变成没人读的长句。
 */

export const effects = {
  /* ------------------------------------------------------ 画面意图（唯一分组） */
  'fx.intent.grade': '调色',
  'fx.intent.distort': '扭曲',
  'fx.intent.degrade': '画面劣化',
  'fx.intent.channelSplit': '通道分离',
  'fx.intent.colorGlitch': '颜色故障',
  'fx.intent.tear': '画面撕裂',
  'fx.intent.jitter': '画面抽动',
  'fx.intent.fragment': '碎片故障',
  'fx.intent.blur': '模糊',
  'fx.intent.trail': '残影与频闪',
  'fx.intent.geometry': '几何重构',
  'fx.intent.texture': '叠加质感',
  'fx.intent.stylize': '图形风格',
  'fx.intent.other': '其它',
  'fx.intentDesc.grade': '改变整体色彩、明暗与色调，不改变构图。',
  'fx.intentDesc.distort': '弯折、液化或位移像素，让形状和位置发生形变。',
  'fx.intentDesc.degrade': '降低清晰度或分辨率、压缩色阶，模拟老旧信号与磁带质感。',
  'fx.intentDesc.channelSplit': '把 RGB 通道错开，形成彩边与重影。',
  'fx.intentDesc.colorGlitch': '颜色翻转、错位或频闪，形状大体还在。',
  'fx.intentDesc.tear': '画面被横向切开、跳行或整块错位。',
  'fx.intentDesc.jitter': '整帧或局部抖动、摇晃、随拍脉冲。',
  'fx.intentDesc.fragment': '画面碎成块、排序错乱或局部腐坏。',
  'fx.intentDesc.blur': '均匀柔化或沿方向拉糊，不产生跨帧残影。',
  'fx.intentDesc.trail': '把之前帧留在画面上，或随时间反复闪断。',
  'fx.intentDesc.geometry': '镜像、翻转、重复、贴到几何体或改变空间映射。',
  'fx.intentDesc.texture': '在画面上加光、颗粒、暗角、扫描线等覆盖层。',
  'fx.intentDesc.stylize': '把画面重画成线稿、半调、浮雕、字符画等图形语言。',
  'fx.intentDesc.other': '未归类的插件特效。',

  /* ------------------------------------------------------------ 归档组 */
  'fx.groupArchive': '归档',
  'fx.archiveHint': '这些特效已归档：老工程照常渲染，新片段请用生成器「音频可视化」。',

  /* ------------------------------------------------- 插件条目（运行期） */
  // 选择器角标：这一条来自插件，不是内置的。
  'fx.pluginBadge': '插件',

  /* -------------------------------------------------------- 一句话说明 */
  'fx.desc.ascii': 'ASCII 艺术滤镜。',
  'fx.desc.audioBars': '实时音频驱动的可视化律动柱。',
  'fx.desc.beatPulse': '每拍闪白并抖动。',
  'fx.desc.bleach': '抽掉颜色，只留下明暗。',
  'fx.desc.blur': '柔化整幅画面。',
  'fx.desc.bokehDefocus': '只留下亮部，散成一片圆盘光斑。',
  'fx.desc.bulge': '只把中心一团鼓起或凹下，半径外不变。',
  'fx.desc.boxTracker': '由斑点追踪算法驱动的类 HUD 效果，用方框括住画面中的物体。',
  /*
   * 方框跟踪的**标签词库**（画进画面里的候选词）。
   * 逗号分隔成一张表：`engine/box-tracker.ts` 在画标签时 split 一次。
   */
  'fx.boxTracker.wordsMil': '目标,载具,人员,设施,异常体,信号源,重型单位,空中目标',
  'fx.boxTracker.wordsTech': 'TARGET,VEHICLE,HOSTILE,UNKNOWN,SIGNAL,UNIT,ANOMALY,DRONE',
  'fx.boxTracker.wordsId': 'OBJ-0x1F,TRK-07,UNIT-12,SIG-3A,REF-08,NODE-21,TAG-04,SN-114',
  'fx.boxTracker.wordsBio': '人形,四足,飞行体,集群,植物,微生物,未知生物,巢穴',

  'fx.desc.cameraShake': '镜头像手持那样连续地漂移与轻转。',
  'fx.desc.channelSplit': 'R/G/B 分离，经典的故障特效。',
  'fx.desc.channelSplitPrism': '通道错位的两种映射，参数更细。',
  'fx.desc.circleWarp': '把画面卷到圆筒面上。',
  'fx.desc.colorCorrection': '调整亮度、对比、饱和与色相。',
  'fx.desc.colorHalves': '把画面一分为二，两侧互为对方差集。',
  'fx.desc.composite': '模拟复合视频（CVBS）的色度串扰，会极大损失画面细节。',
  'fx.desc.dataBend': '画面整块损坏或挪位。',
  'fx.desc.duotone': '把亮度映射到两种颜色之间。',
  'fx.desc.echo': '叠上一层层逐渐衰减的旧帧。',
  'fx.desc.edges': '只留轮廓，去掉填充。',
  'fx.desc.emboss': '经典的灰色浮雕凸起效果。',
  'fx.desc.fastMosh': '只让画面里运动的部分融掉。',
  'fx.desc.feedback': '把画面反复喂给自己。',
  'fx.desc.fiberDisplace': '按纤维状的噪声推开像素。',
  'fx.desc.fisheye': '画面整体凸出或凹陷。',
  'fx.desc.flip': '沿水平或垂直中轴把画面翻过来。',
  'fx.desc.flashGlitch': '按拍闪出反相与色偏。',
  'fx.desc.flowContours': '用流线画出等值线。',
  'fx.desc.ghosting': '拖出多层错位的残影。',
  'fx.desc.glow': '亮部泛出一圈光晕。',
  'fx.desc.gradeBasic': '一级校色：暗部 / 中间调 / 亮部三组色轮，外加对比、饱和、色相与色温色调。',
  'fx.desc.gradeCurves': '主 / R / G / B 四张色调曲线，单调三次插值。',
  'fx.desc.gradeLut': '套用导入的 .cube 查找表；输入空间按 LUT 的调试环境选。',
  'fx.desc.gradeQualifier': '按色相 / 饱和度 / 亮度选一块区域，只改这块；可再接另一个片段的蒙版收窄。',
  'fx.desc.godray': '从亮部射出体积光。',
  'fx.desc.grain': '铺一层胶片颗粒。',
  'fx.desc.halftone': '拆成印刷网点。',
  'fx.desc.holdTrail': '每隔几帧把整帧盖到历史上，副本不淡出、不限长度。不透明素材要选亮部或暗部留尾。',
  'fx.desc.hsvSwap': '在 HSV 与 RGB 之间重新解读。',
  'fx.desc.jitter': '逐行横向错位跳动。',
  'fx.desc.kaleido': '镜像成万花筒图案。',
  'fx.desc.kinoDatamosh': '直接操作视频关键帧的旗舰故障艺术，仅重绘有变化的画面区域。',
  'fx.desc.kinoFeedback': '在屏幕空间将画面不断反馈给自己。',
  'fx.desc.lcd': '模拟真实液晶屏幕放大后的样子，显示出亮度不同的像素颗粒。',
  'fx.desc.lensFlare': '模拟多种不同的镜头光晕效果。',
  'fx.desc.liquidLight': '把光晕化成流动的液体。',
  'fx.desc.melt': '让画面像蜡一样往下淌。',
  'fx.desc.mirror': '沿中线镜像。',
  'fx.desc.motionBlur': '把运动摊成时间上的拖影。',
  'fx.desc.motionMask': '按运动的多少抠出一张遮罩。',
  'fx.desc.neonEdges': '给轮廓描上霓虹。',
  'fx.desc.nestedShrink': '把缩小后的画面一层层叠在正中间。',
  'fx.desc.opticalFlow': '沿光流把像素拖成线。',
  'fx.desc.petri': '在每个色块生成闪烁的 RGB 波纹。',
  'fx.desc.pixelShifter': '按行或列的像素偏移，层层累加。',
  'fx.desc.pixelSort': '根据亮度将像素进行排序，制造独特的画面偏移效果。',
  'fx.desc.pixelate': '把画面降成一格格的马赛克。',
  'fx.desc.polar': '把直角坐标换成极坐标。',
  'fx.desc.posterize': '让渐变色变成不连续的色阶。',
  'fx.desc.radialBlur': '从中心向外拉出一层有速度感的模糊。',
  'fx.desc.reflection': '画面下方出现一片水面倒影。',
  'fx.desc.relief': '用视差做出立体浮雕。',
  'fx.desc.resizeGlitch': '按拍抽动缩放与画面中心。',
  'fx.desc.rgbBurst': '剧烈的 RGB 错位效果。',
  'fx.desc.rgbStrobe': '三个通道各自频闪。',
  'fx.desc.ringWarp': '同心环状的波纹。',
  'fx.desc.ripple': '像水面涟漪一样推开。',
  'fx.desc.scanlines': '隔行压暗，旧屏幕的质感。',
  'fx.desc.screenJump': '整帧回绕滚卷，可加抽动。',
  'fx.desc.shake': '整帧随机抖动。',
  'fx.desc.sharpen': '强化细节与边缘。',
  'fx.desc.shockwave': '一圈冲击波扫过画面。',
  'fx.desc.slices': '将随机几行抽出一段距离，经典的故障效果。',
  'fx.desc.smear': '朝某个方向涂抹画面。',
  'fx.desc.sobelNeon': '提取边缘后描亮。',
  'fx.desc.softGlitch': '几条带各自按节奏错位。',
  'fx.desc.solarize': '亮部反相，萨巴蒂尔效应。',
  'fx.desc.sovietQuality': '降到几十行扫描线，再压掉色阶与色度。',
  'fx.desc.stereoscopic': '红青分色，需要搭配立体眼镜使用。',
  'fx.desc.strobe': '按拍整帧频闪。',
  'fx.desc.stutter': '按固定帧率冻住画面，快门开着的那段叠成拖影。',
  'fx.desc.stylizeGlitch': '抖动叠一层风格化着色。',
  'fx.desc.swirl': '把画面拧成漩涡。',
  'fx.desc.thermal': '按温度映射成热成像。',
  'fx.desc.tile': '平铺、旋转与镜像。',
  'fx.desc.tileShuffle': '把画面切成方块，随机旋转、镜像或搬走。',
  'fx.desc.transform3d': '调整整个画面的 3D 旋转。',
  'fx.desc.trioTone': '三段色阶的调色。',
  'fx.desc.tunnel': '向画面深处推进的隧道。',
  'fx.desc.vhs': '磁带噪点、色偏与抖动。',
  'fx.desc.vignette': '四角压暗。',
  'fx.desc.wobble': '缓慢游移的波浪扭曲。',
  'fx.desc.zoom': '放大或缩小画面。',

  /* ------------------------------------------- Agent 详细说明（与短 gloss 两套） */
  'fx.agentDesc.ascii':
    '把有明暗或轮廓结构的画面重绘成字符网格：按格子亮度/边缘选字形，用 charColor 上色，默认深底浅字替换原图。charset（classic/line/block/binary/custom）与 font 决定字形；edges=1 改用梯度只描轮廓；keepOriginal=1 保留原图垫底并压掉背景；cellBgOn=1 才启用 cellBgColor/cellBgInvert；columns 定列数、jitter>0 按 jitterFreq 随帧抖动采样。纯色/平坦图只会铺同一种字，透明源按 src.a 裁切。',
  'fx.agentDesc.audioBars':
    '在画面上叠加由实时音频频谱驱动的低频加密竖条（半透明，不生成画面）；anchor 定生长方向（bottom/top/center），style 切实心/分段，color 可任意，punch 非线性调动态，gain>1 只削峰不增高，opacity 控混合。必须有非静音音频轨，静音或无音频时看不到柱；已归档，新画面请用生成器「音频可视化」。',
  'fx.agentDesc.beatPulse':
    '按节拍给整帧闪白并按拍换向做像素位移、边界镜像折返，拍间透传。sync=free 用 speed 自由时钟，sync=beat 改用节拍+division（忽略 speed）；amount 控闪白强度（0 只抖）、shake 控最大位移像素、decay 越大衰减越快、offset 加相位。t=0 默认正是脉冲峰值；纯色/全白图分别看不出抖动/闪白。',
  'fx.agentDesc.bleach':
    '按亮度去色并同时把对比拉到 1.5×，再按 amount 与原图混合。默认 amount=.5 只半去色且仍留一半颜色，amount=1 才全灰；amount=0 恒等。灰阶图仍会被拉对比，平坦中灰几乎不变；透明源只改 RGB。',
  'fx.agentDesc.blur':
    '整帧两环高斯模糊（横+纵 pre-pass），alpha 一起模糊；radius 为像素半径（0–20，0 近似关闭，不随分辨率缩放）。依赖边缘/纹理/透明边，大面积纯色图几乎无变化。',
  'fx.agentDesc.bokehDefocus':
    '先做全幅高斯失焦，再把稀疏孤立亮点替换成硬边圆盘散景。threshold 调亮点门槛（不会完全关闭），bokeh 同时控圆盘半径与失焦模糊半径，gain 只乘圆盘颜色（0=无圆盘但仍模糊），amount=0 才恒等。需要暗背景上的小亮点/高光；大片亮区或平坦低对比图不成盘，只剩模糊。',
  'fx.agentDesc.boxTracker':
    'CPU 斑点追踪生成类 HUD 叠层：在低分辨率探针上找可检测斑点并画框、标签、连线、扫描线与准星；interior 可让框内做反相/黑白/阈值/像素化/RGB 错位等单 pass 处理（默认 none；invert 用 .5 会成纯灰）。需要高对比物体或运动，纯色/低对比静止图无框；motion 模式要运动且需多帧预热，seek 清状态；标签只是随机词库，不代表真实类别。默认同时开多个叠层，画面较满。',
  'fx.agentDesc.bulge':
    '仅在 radius 紫外（UV 半径，默认 .5 已是覆盖除四角外的大椭圆）做中心凸起/凹陷：amount>0 凸、<0 凹、0 恒等；radius 接近 1 即全幅变形。需要网格/文字/边缘等几何细节，纯色图无效；不是鱼眼、无黑边，最近邻采样强变形会有锯齿。',
  'fx.agentDesc.cameraShake':
    '平滑手持漂移：按 panX/panY（帧高百分比）与 rot（度）用双八度噪声平移+旋转整帧，并自动放大盖住边缘避免露边。默认幅度极小，背景/网格/实拍素材才看得出，纯色图无效。缩略图的倾斜来自 previewParams，播放时才有连续摇晃感。',
  'fx.agentDesc.channelSplit':
    '经典 RGB 通道错位：R 与 B 沿 angle（弧度）相反方向偏移 amount 像素，G 居中，alpha 取三者最大。amount=0 恒等。适合文字/线条/高对比边缘，纯色图无效；默认 6px 较克制；最近邻采样。',
  'fx.agentDesc.channelSplitPrism':
    'mode=radial 从中心向外增强 RGB 径向错位（falloff 控边缘集中，amount 控强度）；mode=prismatic 按角度做位置相关色散并叠加随位置/时间漂移的色相旋转（angle 为度、speed 控漂移、saturation 是色相旋转混合比，0=只色散）。radial 下 speed/saturation/angle 被忽略；prismatic 在 amount=0、speed>0 且 t>0 时仍整体转色相。纯色图 radial 无效，prismatic 平坦彩图仍有色偏，灰阶只有色散。',
  'fx.agentDesc.circleWarp':
    '把画面卷成圆盘/圆筒取景：先按 width（<1 横向压窄、>1 放大裁切）横移，再绕中心旋转 rotation（0–1 整圈），并在 radius（默认 .5，上限 .5）内按圆弦压缩 y 轴；圆外输出黑色/透明。网格或人物图最清楚，纯色只见圆形被裁+黑底；radius 无法扩大到满幅。',
  'fx.agentDesc.colorCorrection':
    '基础调色：依次调 brightness（指数曝光）、contrast（负向线性/正向平方增强）、hue（度，色相旋转）、saturation（-1 转灰、+1 双倍饱和）并 clamp。四项默认全 0 完全恒等，刚加特效时看不到变化；中灰/灰阶图只有部分参数有效；末尾 clamp 会裁掉高光。',
  'fx.agentDesc.colorHalves':
    '沿可旋转/平移的分界线把画面分两侧，只处理法线正侧并与原图按 amount 混合（position=0 会处理整幅、=1 近乎不动）。mode=invert 其实是色相旋转 180°（不是明暗反相），另有 hue-shift(+120°)/desaturate/high-contrast(2×)。灰阶图前三种模式无效；角度单位为度；仅 high-contrast 显式 clamp。',
  'fx.agentDesc.composite':
    '模拟复合视频/CVBS 劣化：亮度按行带采样保持+过冲振铃、色度窄带延迟串扰，叠加 24Hz 行噪声、副载波拍频蠕动、色相抖动、亮部 bloom 与黑场 crush，mix 控整体混合（0 完全旁路）。高细节彩色图最明显；平坦灰图几乎无效，平坦彩图仍有时间蠕动；静态图也会随时间抖。bleed 控色度带宽、crawl 控拍频、crush 控压黑。',
  'fx.agentDesc.dataBend':
    '宏块级数据损坏：在约 40 列光栅上按时间 tick 生成 2–12 段连续区，区内随机整块搬运、行涂抹或垃圾块量化/转色相，区段之后累积水平移块，再叠 RGB 字节横向错位。intensity 放大区长度与位移，corruption 控区数，channelShift 控通道错位，speed 只控换图频率。需要细节纹理，平坦图基本无效；intensity=0 或 corruption=0 仍会损坏，无法真正关闭。',
  'fx.agentDesc.duotone':
    '按编码域亮度在 shadowColor→highlightColor 两种任意颜色之间插值并替换画面，intensity 与原图混合（0 恒等、1 完全双色）。两色可任意甚至同色；灰度/纯色图也能生效，alpha 不变。',
  'fx.agentDesc.echo':
    '反馈拖尾：历史帧按 1-zoom 缩放、spin（弧度）旋转并衰减（decay/floor/weight），再与当前帧逐通道取 max（只提亮不压暗）；alpha 取当前帧。需要亮物体在暗背景上运动，静止或很亮画面几乎无拖尾，暗于 floor 的区域被截断；首帧/seek 清历史。',
  'fx.agentDesc.edges':
    '逐像素逐通道 Sobel 边缘（RGB 各自求导）后按 mix 与原图混合：mix=1 是纯彩色边缘+黑底，mix=0 恒等；strength 控增益且可能过曝。需高对比/纹理，平坦低对比图默认几乎全黑；输出彩色边缘而非灰度线稿，alpha 透传。',
  'fx.agentDesc.emboss':
    '灰阶方向浮雕：按 angle 取前后亮度差加 0.5 生成中灰浮雕，再按 mix 与原图混合。strength=0 时输出纯中灰（不是恒等，只有 mix=0 才恒等）；angle 旋转打光方向，+180° 明暗反转。需要明暗细节/边缘，平坦图接近无效果。',
  'fx.agentDesc.fastMosh':
    '融帧故障：维护像素化关键帧（block 格）与帧间差分（mode=relative/absolute/difference），按 rate 混合并用 sharpen/blur/posterize 处理；hold=1 冻结关键帧。需有运动的高对比素材；静止图仍有马赛克/锐化/量化，并非无变化；双路 feedback 历史，seek 清空。',
  'fx.agentDesc.feedback':
    '递归反馈回路：历史按 scale（每秒缩放）、rotate（度/秒）、warp 噪声漂移、hue（度/秒色相旋转）处理并按 decay 衰减后与当前帧按 blend(max/screen/add) 合成。需运动或暗背景才读出拖尾；screen/add 在亮画面易积累到白；decay 下限 .02 防焊死，warp/hue 使静态图也会流动；首帧无历史。',
  'fx.agentDesc.fiberDisplace':
    '沿纤维织纹方向做 14-tap 位移并叠加通道色散、油膜虹彩与柱面高光：strength 控位移（0 仍有 chrome 光泽）、density/angle/smoothness/comb 塑织纹形态、chrome 控高光与色差（0 关闭）。需细节纹理看拉丝，纯色图主要显光泽条纹；越界镜像回绕，alpha 受加权平均。',
  'fx.agentDesc.fisheye':
    '满画框桶形鱼眼重投影：strength 控畸变强度（0 恒等），reverse 勾选切到向内凹的逆向映射，crop>1 放大裁掉四角、<1 留透明边框。需要网格/直线等几何才有明显观感，纯色只见四角裁切；四角输出透明 alpha=0（不是黑），边缘柔化。',
  'fx.agentDesc.flip':
    '整帧纯几何镜像：axis=horizontal（默认）左右翻转、vertical 上下翻转，没有强度/混合/恒等档。任意素材有效。',
  'fx.agentDesc.flashGlitch':
    '自动循环触发的块状故障：按约 32 格网格随机偏移/斜切，并以亮度阈值二值化成色块；rate 控每秒触发次数，release 控单次衰减时长，strength 控阈值与覆盖（0 仍有基础触发），hue 旋转块色。需要高亮高对比素材，暗图/纯黑无效；rate=0 会冻结为常驻故障；透明区被裁切。',
  'fx.agentDesc.flowContours':
    '按亮度分 bands 层量化并保留色相，相邻层沿亮度梯度反向滑动（反馈累加），叠加等值线高光与随时间循环的色相；flow 兼控剪切速度/反馈长短，cycle 控循环色相（0 关闭），sheen 控亮线（0 关），bands 控层数。需亮度渐变/层次，平坦图只剩量化与 cycle 色相漂移；需多帧预热。',
  'fx.agentDesc.ghosting':
    '同帧镜头鬼影（不是跨帧残影）：pre-pass 按 bias/scale 提取亮部，再叠加最多 ghosts 个朝 (1-dirX,1-dirY) 偏移并乘 lensColor 的副本；additive 开=与原图相加，关=与原图相乘（会大片变黑）。默认 bias=-.5 只保留亮部，暗图几乎恒等；ghosts=1 时 dispersal 无效、dispersal=0 副本重叠。',
  'fx.agentDesc.glow':
    '阈值提取亮部（cutoff）后做横纵两遍高斯（radius）再乘 amount 加回原图，光晕并抬高 alpha。amount=0 恒等；只在源图有高于 cutoff 的局部亮部/文字/高光时明显，暗图无效；光晕在低分辨率草稿运行但半径语义不变。',
  'fx.agentDesc.godray':
    '程序化灰雾光束：用 angle 定向的周期湍流噪声乘 alpha、按 speed 漂移、fade 做纵向衰减后加性叠到原图；不读源图亮度，不是源高光驱动的神光。暗底最明显，亮画面几乎看不出；alpha=0 恒等，灰雾会扩展到透明区。',
  'fx.agentDesc.gradeBasic':
    '线性域一级校色：offset（连黑位）/lift（暗部）/gamma（中间调）/gain（亮部）四组色轮（各拆 #m 主量与 #r/#g/#b 方向量），加 contrast（线性 0.18 支点）、saturation、hue（YIQ）、temp/tint；全部默认中性≈恒等。适合任意素材整体调色，直接写 #r/#g/#b 会按零亮度方向约定连带改亮度。',
  'fx.agentDesc.gradeCurves':
    '线性光色调曲线：依次过 R/G/B 通道曲线再 master 曲线，默认全恒等；曲线数据存在保留键 curve#master/curve#r/curve#g/curve#b，没有任何 ParamDef 滑杆，必须写曲线串才可见。整帧调色，不改构图，alpha 保持。',
  'fx.agentDesc.gradeLut':
    '套用工程导入的 .cube LUT；必须 values.lutAssetId 指向有效素材，未导入/缺失时恒等通过（此时 space 也无效）。space 选输入空间 srgb/linear/logc，输入先夹 0..1；只改色彩响应，alpha 保持。',
  'fx.agentDesc.gradeQualifier':
    '按色相范围/最低饱和/亮度带选局部区域，在线性域调 exposure(EV)/saturation/hueShift（默认只给橙色暖区 +0.6EV），invert 反选，amount=0 恒等。外部蒙版与选区键相乘只收窄选区（mask 是 input 语义）。没有饱和暖色的灰阶/冷色素材默认无效；softness 柔化色相/饱和/亮度边界。',
  'fx.agentDesc.grain':
    '整帧叠加 24Hz 重掷的逐像素颗粒：amount 控强度（0 恒等），rgb 开=三通道独立彩色噪点/关=单色，blendMode 选 additive/softlight/multiply（纯黑/纯白在部分模式下不变或不对称）。任意素材可用但中灰/细节处最明显；同 t 稳定。',
  'fx.agentDesc.halftone':
    '整帧半调网屏：mode=dots 圆点或 lines 横竖刻线，按亮度定墨量、墨色取源色、纸白不透明（opaqueOutput，丢弃输入 alpha）。scale 控周期、angle 旋转、contrast 控反差、invert 反相；纯白源完全无效，纯黑/灰/彩色均可出图案。',
  'fx.agentDesc.holdTrail':
    '每 hold 帧把当前帧盖进持久历史、中间帧冻结显示历史：mode=stamp 按 alpha 叠印（透明素材才有多层尾迹，不透明视频只是定帧卡顿），要亮尾/暗尾用 lighten/darken（不可逆，只能 seek 清历史）。需源内容变化；不透明视频默认 stamp 看不出尾迹；首帧/seek 历史为空，需连续预热。',
  'fx.agentDesc.hsvSwap':
    '整帧颜色重解读：mode=rgb-as-hsv 把 RGB 数值当 HSV 转回颜色（默认），hsv-as-rgb 把 RGB 转成 HSV 分量当颜色输出；amount=0 恒等、1 完全映射。纯黑恒不变；纯灰/低饱和图会变高饱和，模式名与实际转换方向容易反读。',
  'fx.agentDesc.jitter':
    '整帧每 15×speed Hz 把约 500 条横带与 500 条竖带分别随机错位，每方向幅度至多 amount/2 源像素；amount=0 恒等，speed 只控换位频率、不改幅度。需要边缘/纹理，纯色平坦图完全无效；alpha 随位移，最近邻采样。',
  'fx.agentDesc.kaleido':
    '以画面中心把图像折成 sides 个镜像万花筒扇区：angle 旋转扇区相位（度）、amount 与原图混合（0 原图/1 全万花筒）、circle 开（默认）在等比空间保持圆对称、关则按宽高比拉伸。静态几何重采样，纯色/中心对称图无效，alpha 随采样翻转。',
  'fx.agentDesc.kinoDatamosh':
    '用帧差与亮度梯度估计运动并拖抹上一帧反馈，累计越阈后用余弦块噪声回填当前帧，模拟数据融毁。需要帧间变化+边缘/梯度，静态图弱；需连续多帧预热，seek 清历史。blockSize 是累积阈值/上限（不是块大小），velocity 放大运动估计，diffusion 加随机位移（静止图也会抖），quality 控黏滞与回填比例，contrast 控块噪频率与幅度。',
  'fx.agentDesc.kinoFeedback':
    '把本实例上一帧输出按 rotation（度/秒）、scale（每帧缩放）、offsetX/Y、hue 色相偏移与 tint 变换后按 amount 加性叠回当前帧，alpha 取当前源。首帧无历史=原图，需连续预热；纯黑恒黑，纯色在恒等变换下会累积变亮；amount=0 恒等，rotation 按秒、scale 按帧复合。',
  'fx.agentDesc.lcd':
    '把画面当 LCD 面板放大拍摄：distance 是相机距离（内部 zoom=1/distance，越小越近越大，1 时液晶层常淡出为缩放图），panX/Y 取景中心，pitch 是液晶格采样边长，gap 是黑矩阵宽度，glare 玻璃反光，broken 增加整列彩色坏道。默认 .5 为 2× 放大并见 RGB 竖子像素；非黑素材均可，纯黑只剩反光/坏道；alpha 取源。',
  'fx.agentDesc.lensFlare':
    '加性镜头光晕：mode=auto 从最亮区自动定位（threshold 只参与细化质心，纯色/过暗/过小高光会落到中心），mode=manual 用 1–3 个自选点（忽略 threshold）；style 九种（soft/streak/star/ring/ghost/hex/spectral/veil/bokeh）只是分量权重；intensity=0 恒等，size 缩放，ghosts/spread 控鬼影链，rainbow 只作用鬼影（spectral 强制满），spin 只转 star。输出 alpha 会被光晕抬高。',
  'fx.agentDesc.liquidLight':
    '整帧流体光：fbm 扭曲场+梯度折射+RGB 色散+边缘薄膜虹彩，并用反馈把旧画面沿场漂移、缓慢愈合，形成流动液体与拖尾。需要纹理/彩色/运动，均匀平坦图几乎无效；首帧/seek 无历史会明显发暗，需预热。flow 兼控动画速度、漂移与尾迹长度，refraction=0 关位移但仍有色散/虹彩，dispersion=0 关色散与虹彩。',
  'fx.agentDesc.melt':
    '自上而下的反馈融化：滴流前锋推进后，已融化区把旧帧向下拖、摇摆、按速度软化，源图缓慢渗回愈合。amount=0 恒等，amount 越大前锋越快越持久，speed 只缩放时间；需要纹理/亮暗与多帧预热，t=0 恰为原图，中途 seek 无历史会发黑；平坦纯色图看不出淌痕。',
  'fx.agentDesc.mirror':
    '沿 position 处的竖/横线把指定一侧折到另一侧：side 0=右侧折、1=左侧折、2/3=纵向正/负侧，越界用 bounce 反射折回；amount 混合原图与镜像（0 恒等）。默认 side=0,position=.5 是保留左半、把右半换成左半镜像，不是对称叠合；非对称且细节丰富的素材才明显，静态无状态。',
  'fx.agentDesc.motionBlur':
    '整帧与上一帧输出做指数时间混合（mix(prev,cur,1/(1+length))），把帧间变化拖成收敛尾迹；length=0 恒等，越大拖尾越长（约 length 帧）。只有运动/变化才明显，静止图会收敛回原图；带 feedback+hdrFeedback，首帧/seek 从空历史开始，按工程帧率推进。',
  'fx.agentDesc.motionMask':
    '运动检测遮罩/抠像：按缓慢适应背景与当前源的差判断运动区，默认只保留运动区源画面、静止区乘 still（默认透明/黑）；showMask=1 才输出白色运动遮罩。需稳定背景上的运动或变化，静止画面随后会退出运动态；persistence 控背景记忆（1 冻结），threshold 控阈值，erode/blur 清边，hardCutoff 控硬/软切换。含 pre-pass 反馈，首帧会误判亮部。',
  'fx.agentDesc.neonEdges':
    '从亮度边缘生成满饱和霓虹描边和 5×5 光晕，并把背景按 bg 压暗（1 保留原背景）；strength 控 Sobel 灵敏度（越大边缘越粗）、glow 控光晕（0 仍保留描边）。需要清晰亮度边缘，平涂/低对比图默认近乎全黑；alpha 沿用输入。',
  'fx.agentDesc.nestedShrink':
    '把整帧缩小后同心叠放成画中画隧道：mode=ratio 等比缩放或 inset 按帧高等距内缩，count 控层数（默认 1，0 恒等，最多 12），decay 使内层递减，offsetX/Y 平移所有层中心。纯色图无效；默认一层看不出套叠效果；scale 在 inset 模式下隐藏但仍保留。',
  'fx.agentDesc.opticalFlow':
    '用单帧亮度梯度的旋度加正弦漂移做 10 步 LIC 平均，把纹理拉成流动笔触并提饱和；不是跨帧追踪。静态图也会随时间缓慢漂移，需要亮度/纹理梯度，纯色图无效。amount 控拖线长度（0 仍保留最短约 3px 的 LIC，不是恒等），speed 控漂移速率；alpha 为采样加权平均。',
  'fx.agentDesc.petri':
    '把画面颜色当 RGB 三试剂做 cyclic 反应扩散（红吃绿、绿吃蓝、蓝吃红，总浓度守恒）+各向异性输运与微小噪声，并持续混入当前源图；会演化出流动/沸腾的彩色反应纹。必须多帧预热；静态图也能长纹但暗/平涂很弱。reaction=0 仍保留 40% 反应项而非关闭，drift=.5 无漂移、向两端加剧且方向相反，scale 控花纹尺度，takeover 越高模拟越占优。',
  'fx.agentDesc.pixelShifter':
    '用坐标重映射做波浪或线性错位的像素移位：sinusoidal 开=按频率/相位做余弦波位移，关=线性斜坡；默认仅水平轴生效（vFrequency=0、vRandom=0 时垂直轴无动作），hRandom/vRandom 叠加随时间缓慢变化的随机位移（默认 0 静态），mirror 开=镜像折返、关=循环回绕。纯色图无变化。',
  'fx.agentDesc.pixelSort':
    '不是真排序：把亮度在 threshold..ceiling 区间内的归一化值映射为沿 direction 的像素位移，形成定向拉伸/拉丝；range 是最大位移像素（0 恒等），reverse 反向。需要区间内有亮度变化，纯色只整块平移或不动；threshold 与 ceiling 反填会交换区间，采样越界取边缘。',
  'fx.agentDesc.pixelate':
    '按 size×size 输出像素网格，每格取中心单像素颜色填满整格（不是区块平均）。纯色无变化；size=1 近乎恒等，越大越粗；单位是输出像素，观感随输出分辨率变化；细线与细节可能丢失。',
  'fx.agentDesc.polar':
    '把画面中心极坐标化重排：角度可旋转 angle（度），半径超过 1 用 bounce 折返（无黑边），再按 amount 与原图混合（0 恒等、1 完全极坐标、中间是叠影）。纯色无效；坐标未按宽高比校正，非方画幅会拉成椭圆。',
  'fx.agentDesc.posterize':
    '对 RGB 每通道独立四舍五入量化到 1/levels 网格（实际 levels+1 档，默认 8；最小 2 最粗），无抖动。需要平滑渐变/过渡才明显；没有 level=1 恒等档，任何设置都会量化；alpha 保留。',
  'fx.agentDesc.radialBlur':
    '单帧径向缩放模糊：围绕画面中心对 12 个径向样本加权平均，中心保持清晰、越靠边拖得越远；strength=0 恒等、1 最强（最多向内 25% 半径，较克制）。纯色或中心主体图无效，适合边缘高对比细节；无时间/运动信息。',
  'fx.agentDesc.reflection':
    '在水平分界线 boundary 下方生成镜像水面倒影，叠加随深度增强的横向水波和亮度衰减；mirror 关掉则只对原地下半做水波/压暗。alphaMin/Max 是亮度衰减不是透明度；上方需有可辨内容且下方需不透明才见倒影。纯色只见变暗；speed=0 冻结水波；boundary=1 几乎无事。',
  'fx.agentDesc.relief':
    '把亮度当高度场，沿 angle（度）做 64 步视差射线步进并重采样源颜色，形成立体浮雕式遮挡/错位；amount=0 恒等、越大位移越强。需要亮度对比和形状细节，纯色图基本无效；每像素 64 次采样，开销高且无宽高比校正。',
  'fx.agentDesc.resizeGlitch':
    '按自由速率 speed（默认 20Hz）或按拍（sync=beat 用 division，忽略 speed）离散跳变地随机缩放整帧并随机移动中心，画外输出透明黑。chance 控每 tick 触发概率；levelX/Y 是倍率或随机上限，randomWidth/Height 开时倍率在 0..level 随机（可能大放大或缩小），randomCenter 开时忽略 centerX/Y。纯色只露黑边；tick 是 t 的纯函数。',
  'fx.agentDesc.rgbBurst':
    '用 4D 噪声给 R/G/B 三通道各取不同 UV 位移，偶发成簇爆发成彩色撕裂错位；amplitude（0–5，默认 3）是画幅比例位移上限不是像素，speed=0 冻结，sync=beat 用 division 并按拍。需要高频纹理/硬边，平坦图几乎无变化；alpha 固定在原坐标。',
  'fx.agentDesc.rgbStrobe':
    '按各自时间窗让 R/G/B 通道分别反相（1-c，不是亮灭）并带相位错开，形成补色频闪；stagger 错开三相，duty 控反相占比，red/green/blue 三个开关选参与通道（全关恒等），rate 或 beat+division 控周期。接近 0.5 的中灰处最弱；t=0 默认已有部分通道反相。',
  'fx.agentDesc.ringWarp':
    '绕 centerX/Y 把有纹理/网格的画面做径向同心折叠（采样半径收进 0..r）：mode=single 等距正弦环、double 频率调制疏密环；rings 控径向周期数，offset 加相位，xSmear/ySmear=1 保留原轴（越大越不折不涂抹），speed=0 冻结，beat 用 division。纯色/平滑渐变无效；linearFilter 开启。',
  'fx.agentDesc.ripple':
    '从画面中心向外传播的径向往复正弦位移，幅度随距离衰减；amount 是最大像素位移（0 关闭），frequency 控环密度，speed 控相位速率（最小 .1 不会停）。需要细纹理/文字/网格，纯色或平滑渐变几乎无效；不按拍同步，未设线性过滤。',
  'fx.agentDesc.scanlines':
    '整帧按行做正弦乘性压暗（连续暗带而非严格隔行）：intensity 是压暗深度（0 恒等），spacing 是亮暗中心间距、周期为 2×spacing 像素（默认 6px）。纯色/亮画面也有效，暗素材偏弱；静止无动画，细间距在缩略图下可能有摩尔纹。',
  'fx.agentDesc.screenJump':
    '把有边缘纹理的画面沿轴无缝回绕滚卷：注意 direction=vertical 实际改 x（左右卷）、horizontal 实际改 y（上下卷），intensity 控回绕比例（中间值会留接缝），jerk>0 时叠加每秒 jerkRate 次的随机跳位，speed 控平滑滚动（beat 用 division）。纯色无效；默认 jerk=0、t=0 恒等。',
  'fx.agentDesc.shake':
    '以 speed Hz 的阶梯频率把整帧随机平移，每轴偏移在 ±amount 像素内独立均匀；amount=0 恒等，speed 只控换位频率。纯色图平移后不变无效；需要边缘/网格/文字；无回绕、不模糊，越界夹边；t=0 已非原图。',
  'fx.agentDesc.sharpen':
    '3×3 高斯反锐化掩模：amount 是细节增益（0 恒等），radius 是 9 采样点间距（像素，不是模糊半径），threshold 是逐通道硬阈值（默认 0 会连噪点一起放大）。平坦画面恒等；高 radius+amount 易出光晕/双轮廓；alpha 不变。',
  'fx.agentDesc.shockwave':
    '以 centerX/Y 为圆心按 rate 周期从中心向外扫出一条环带径向折射波，环外恒等；magnitude（0–.2）是环带半宽不是幅度（0 基本失效），distortion 控非线性/反向（>1 可能翻转环边），beat 模式用 division。需要环扫过处有细节，纯色画面无效；linearFilter 开启。',
  'fx.agentDesc.slices':
    '逐帧随机选择部分水平条带横移并夹边拉伸，形成撕裂故障：count 是条带数（越多越细），amount 是最大横移画幅比，coverage 是选中条带比例（0 或 amount=0 恒等）。随机源含工程 seed+帧号，同帧可复现、跨帧跳变；需要水平结构纹理，纯色无效；无速度参数。',
  'fx.agentDesc.smear':
    '沿画面自身 R/G 相对 0.5 的偏差构成的方向场做 8 步重采样（angle 只旋转该向量场，不决定涂抹方向）；amount 控路径步长（0 恒等），trail 控路径权重（0 偏干净位移、1 多步平均涂抹）。纯色/中灰 0.5 无效；需要彩色/高对比纹理；静止，最近邻采样。',
  'fx.agentDesc.sobelNeon':
    '逐通道 Sobel 梯度模生成彩色/白色边缘图：neon 是背景与梯度图的混合权重（默认 1=纯边缘、0=纯背景），width 是采样半径（像素），bgFade/bgColor 仅在 neon<1 时生效，brightness 后乘并截断。平坦/纯色图默认输出黑；neon=1 时调 bgFade/bgColor 完全无效；alpha 取原像素。',
  'fx.agentDesc.softGlitch':
    '在细节丰富且非中灰的画面里随机触发多条不同步的横向条带故障（抢行、横移+色相、行复制、竖移、幽灵）与发作期整帧事件（下部撕裂、反相、180° 色相）；带安静-爆发包络。amount 提高发作概率并缩放部分位移，但 0 也不是恒等（行复制/色相/反相仍可能发生），speed 只做整体时间倍率；无按拍同步。',
  'fx.agentDesc.solarize':
    '逐像素 HSV 明度折叠（暗房萨巴蒂尔效应）：v=pow(V,curve)，以 pivot 为黑点把暗部反相、亮部重展，再按原明度压低饱和度（colorize 是饱和度倍率，0=灰度）。默认 pivot=.5,curve=2 时黑→白、白→白、中灰 .5 不变；不依赖纹理/运动/时间，平滑渐变也出明显色带。',
  'fx.agentDesc.sovietQuality':
    '真降到 lines 行×aspect×.62 列的低分辨率网格，做格内平均、亮度/色度分别量化、横向色度渗漏、偏黄绿、24Hz 块噪与双线性放大；本质是柔和降质而不是去色。lines/levels 控分辨率与位深，chroma 是渗漏权重不是去色，tint 控偏色，noise 控块噪，dither 只抖亮度。alpha 保持原分辨率；默认 120 行在 360p 卡片上偏轻（previewParams 用 64）。',
  'fx.agentDesc.stereoscopic':
    '红青/分色立体通道位移：按 depthSource（luminance 亮度/edges 边缘/flat 平面）生成伪深度，用 depth 像素与 angle 把 R 与 GB 反向错开；mode 选 anaglyph（红/青）或 color-split（R/G/B 分通道），focus 定零视差阈值。需要明暗或边缘层次，纯色/低细节只见均匀彩边；depth=0 恒等；alpha 取原像素。',
  'fx.agentDesc.strobe':
    '按自由速率（speed 次/秒）或按拍（sync=beat 用 division，忽略 speed）整帧频闪：mode 选 black/white/invert/mono(Rec.601)，duty 控亮段占空比，amount 控强度（0 恒等）。纯黑/纯白/中灰/灰度在对应模式下看不出；t=0 默认在亮段，首帧可能就是闪色（black 时全黑）。',
  'fx.agentDesc.stutter':
    '按 rate 每秒冻结窗口抽帧：shutter=0 只保留窗口首帧（干净冻帧），shutter=1 变成窗口箱式平均拖影，中间线性混合。仅对运动素材有效，静止画面完全无效；带 feedback+hdrFeedback，seek 清历史后需预热；rate 高于工程 fps 时近似恒等。缩略图用 previewParams 放大效果。',
  'fx.agentDesc.stylizeGlitch':
    '随机矩形故障块：在 count 个随机矩形内做反相 / 8×8 Bayer 抖动 / +120° 色相偏移（mode=random 或固定，level 控块大小，0=无处理），按 speed（次/秒）或 beat+division 重掷。静止画面也会随时间跳；纯 50% 灰/灰度图上部分模式无效；默认 30Hz 高频闪烁；无 seed 掺入。',
  'fx.agentDesc.swirl':
    '以画面中心为轴做旋涡采样：angle（度）为基准扭转角，radius 为作用半径（超出不变），旋转量从中心向半径二次衰减，并叠加 ±60° 正弦呼吸摆动（speed 控频率，0 冻结）。需要纹理/网格才可见，纯色无效；大角度+大半径会采到帧外被边缘拉伸；linearFilter 开启。',
  'fx.agentDesc.thermal':
    '伪热成像调色：按 Rec.601 亮度查色带——thermal 黑→紫→洋红→红→橙→黄→白，infrared 暗紫→粉白，night-vision 暗绿→亮绿白；intensity 与原色混合（0 恒等、1 完全替换）。纯亮度驱动、丢弃原色相，灰度图也会被染色；亮度跨度窄时只落在色带一小段。',
  'fx.agentDesc.tile':
    '把画面镜像平铺：size 是每轴平铺次数（1 近恒等），每格按奇偶交替水平/垂直镜像；angle 旋转整个平铺网格（未按宽高比校正），offset 平移网格（整数会翻转镜像奇偶），speed 控横向滚动（0 静止）。默认已有 2×2 镜像，纯色/平坦画面完全看不出；最近邻采样。',
  'fx.agentDesc.tileShuffle':
    '按 cellPx 像素格切块，每格按 density×外部蒙版 R 通道（格心采样）的概率随机旋转 90° 倍数/水平镜像/垂直镜像/搬相邻格（邻格 clamp 会复制拉伸）；rate>0 时每秒 rate 次重洗，rate=0 定格，density=0 关闭。蒙版是概率场（mask=input 语义）不是作用范围；需纹理细节，纯色无效；cellPx 会被 4096 格上限自动抬高。',
  'fx.agentDesc.transform3d':
    '把整帧当平面贴图做 3D 平面旋转：rotX/rotY/rotZ 欧拉角，perspective 控透视（仅倾斜时有意义），zoom 缩放，spin（°/秒）+axis(x/y/z/tumble) 自转；edge 选 none(透明羽化)/clamp/tile/mirror。默认 rotY=25° 并已透视，不是恒等；edge=none 时画幅外透明，平面侧对或落到镜头后恒输出透明黑；纯色主要显边界/透明。',
  'fx.agentDesc.trioTone':
    '按 Rec.709 亮度在 黑(0)→darkColor(.33)→midColor(.66)→brightColor(1) 之间平滑渐变并替换画面；三色可任意设置，不是固定 RGB 三色阶（暗端恒黑）。intensity 与原色混合（0 恒等、1 完全替换）。纯亮度驱动，灰度图也会被染色；平坦窄亮度画面只得单色或小段渐变。',
  'fx.agentDesc.tunnel':
    '反馈隧道：每帧把历史缩小（zoom）、旋转（spin °/秒）并按 decay 衰减，再与当前帧逐通道取 max（只留亮部拖尾、不压暗）；zoom=0 且 spin=0 退化成分衰退，decay 越大衰减越快、0 时历史不衰减。需空间细节/亮暗对比，纯色/纯黑无效；含 feedback（8bit 历史），首帧/seek 无隧道需预热。',
  'fx.agentDesc.vhs':
    'VHS 磁带劣化叠加：static 控噪点条带、亮/暗拖尾、扫描线抖动、扭曲带与色度斑点，tracking 控纵向爬行的跟踪条，speed 只缩放时间（最小 .1 不能静止）；另有 RGB 横向错位。任意素材可叠，纯黑仍有亮噪点；static=0 且 tracking=0 才恒等；static=0 但 tracking>0 只剩跟踪条。',
  'fx.agentDesc.vignette':
    '径向暗角：size 越大暗区越大（radius=1-size，默认 .5 只中心小亮核）、amount 控强度（0 恒等）；transparent=1 时衰减写到 alpha（保持 RGB 让下层透出），=0 则压暗 RGB。未做宽高比校正；暗画面/纯黑在压暗模式下看不出；透明模式在单层不透明画面上像没生效。',
  'fx.agentDesc.wobble':
    '噪声域扭曲：用独立 fbm 噪声双轴位移画面，amount 是像素幅度上限（0 恒等），frequency 控波纹密度（越大越密，未校正宽高比），speed 控漂移速度（最小 .1，不能冻结）。需要纹理/网格细节，纯色图无效；无 linearFilter，强变形有锯齿；越界采样夹边拉伸。',
  'fx.agentDesc.zoom':
    '以画面中心按 2^amount 缩放：amount>0 放大裁切、<0 缩小并用镜像折返补边（不是黑边），默认 0 严格恒等。纯色图无效；无 linearFilter，放大有像素块/锯齿；无时间参数。',
} as const;
