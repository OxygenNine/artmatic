# src/algos/ Context

<!-- @liyi:note algos-invariants -->
## `src/algos/` 模块不变量

1. **六型生成器与注册隔离**：
   - `bake`（Worker 纯 TS 烘焙 R8，必须在 `bakers.ts::BAKERS` 登记；除 `speed` 外不可打关键帧，揭示轴 `REVEAL_MODE` 支持 `front-y`/`front-x`/`value`）、`sim`（CPU 固定步长 + `SnapshotRing` 抽稀快照 + `seek(f) ≡ 顺序 step f 次`）、`gpu-sim`（显存双缓冲状态纹理 + `readPixels` 快照与 `programs()` 预编译清单）、`realtime`（逐帧实时片元，`ALGO_HEAD` 拼接与异步链接）、`three`（`defineThreeGenerator` 从代码 `params()` 派生参数表，经 `ThreeSourceProvider` 出图）、`recall`（`flashback.ts` 窗口钳在片段头之前确保递归良基，经 `RecallProvider` 重渲过去整帧，无 fragment / `intRes` / 关键帧）。
   - `registry.ts` 隔离内置 `DEFS` 与插件 `PLUGIN`（插件仅开放 `realtime`），按 `PLUGIN_OWNED` 卸载并递增 `algoRegistryRevision()`；`archived: true` 仅沉入选择器末尾分组并从能力清单隐藏，运行与导出照常；`catalog.ts` 为展示文案与预览配方真源（`sim`/`bake` 必须给正 `previewT`）。
2. **确定性、快照与步进预算**：
   - 渲染与模拟严禁使用裸 `Math.random()` 或墙钟时间推进内容（`three` 为唯一不承诺确定性例外）；JS 侧走 `core/prng.ts`，GLSL 侧走 `u_seed` / `HASH_FAST_GLSL`（避免大参数 `sin` 抖动）。
   - `SimHandle` 内部须维持高精度状态并存高精度快照，仅 `current()` 做 8 位交错量化（默认 R8 二值活性用 `LIVE = 255`）；`ParticleEngine` 优先 RGBA32F（退化时编码 RGBA8），`FluidEngine` 固定 16:9 域 RGBA16F（用 `FLOAT` 读回快照且 `seek`/`align` 末尾必须单像素 `readPixels` `fence()` 同步，拿不到浮点目标时仅清底色并报降级）。
   - `sim` 与 `gpu-sim` 共用 `AlgoRuntime` 的 `stepTo` / `planSimStep` / `advanceBudgeted` / `alignSims` / `takeSimLag`：`budgetMs = 0` 为导出与静态精确路径，非零预算仅调整呈现帧号；`Renderer.onSeek()` 必须经 `alignSims()` 在下次求值前对齐句柄。
   - `volatile` 排除只影响渲染的参数（`bgMode`、`rate`、配色等），`liveRate` 每帧从当前参数读 `rate` 映射 `t → step`。
3. **着色器协议、分辨率与透明背景**：
   - `realtime` fragment 不含头，由运行时前置 `ALGO_HEAD`；自定义 `tintFragment` 由运行时前置 `TINT_HEAD`；`noise-lib.ts` 与 `FBM6_GLSL`/`HASH_FAST_GLSL` 同处须用 `NOISE_BODY_GLSL` 防重定义。
   - Program 缓存键唯一来源：`algoProgramName`、`algoTintProgramName`、`fluidProgramName`、`particleProgramName`；带 `build` 钩子的生成器按构型返回不同缓存名。
   - `intResSize(v, renderW, renderH)` 为内部分辨率唯一换算（宽高比取自渲染目标，高度 `[240, 1440]`）；`realtime` 与 `gpu-sim` 的 `select` 参数不可直接走 `floats()`，须显式转为整型 uniform。
   - `bgMode`（`bgModeParam` / `bgModeOf` / `bgColorVisible`）由 `AlgoRuntime` 统一派发 `u_bgMode`（`0` 纯色 / `1` 透明）；透明底必须输出直通（非预乘）alpha `vec4(墨色, 覆盖度)`，禁止混入底色。
4. **网格维度、辅助纹理与外部服务注入**：
   - 矩形网格模拟一律使用 `width` / `height` 经 `gridSizeOf` 读取并在环面回绕时分别按两轴取模（`TorusField` 上下 halo 整行拷贝）。
   - `auxTextures` 声明的内部纹理（`glyph-atlas`、`asset-image`、`logo-sdf`）创建或上传前必须切至 `scratchUnit`；`asset-image` 未就绪时不入 map，`logo-sdf` 恒退回 `placeholderBitmap` 并按 `(assetId, rev)` 2-slot LRU 缓存 R16F。主运行时与 `recall` 运行时须对称注入 `assetResolver` / `assetPixels` / `threeSource`。
   - `AudioFeatureSource` 与 `MusicAudioSample` 复用单一对象，场景冲量闭式求值；`clip-label.ts` 仅在片段名仍为当前语言默认名或生成器 id 时随切换改名。
<!-- @liyi:end-note -->
