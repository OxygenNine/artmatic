# src/effects/ Context

<!-- @liyi:note effects-invariants -->
## `src/effects/` 模块不变量

1. **双文件配对与双层注册隔离**：`effects/registry.ts` 通过 `import.meta.glob` 强制 `defs/<id>.ts` 与 `glsl/<id>.ts` 同名配对（缺一或 `def.id !== key` 即启动抛错）。内置层（`BUILTIN`）与插件层（`PLUGIN` + `PLUGIN_OWNED`）分表存储；插件 id 经 `pluginDefId` 生成 `${pluginId}/${localId}`，卸载仅按 `PLUGIN_OWNED` 精确删除并递增 `effectRegistryRevision()`，禁止前缀扫描。
2. **目录、分类与归档**：内置特效与转场必须同时登记唯一画面意图分组（`taxonomy.ts`）及展示信息目录（`catalog.ts` 含 `descKey` 与 `agentDescKey`，或 `transitions/catalog-info.ts`）。`archived: true` 仅影响选择器归组与 Agent 清单过滤，运行期渲染与导出照常执行。
3. **惰性编译与 Program 命名同源**：所有着色器按需惰性编译；program 名唯一来源为 `shader-def.ts::effectProgramName`（`fx-${id}` / `fx-${id}:pre${i}`）与转场 `tr-${id}`，预编译（`compile-all.ts`）与运行期（`runner.ts` / `transitions/runner.ts`）必须同名以命中同一 `Kit.quad` 缓存。`runner.ts` 在注册表版本变更时清空本地 `programs` 缓存以防持有已卸载 program。
4. **Shader Head 与 Uniform 契约**：特效 fragment 严禁重复声明 `EFFECT_HEAD` 已包含的 uniform/in/out 与 `TRANSFER_GLSL`；写 uniform 类型必须与 GLSL 声明严格匹配（`u_sync` 与 `u_maskOn` 均声明为 `float`，必须用 `uniform1f` / `prog.u()`，禁调 `uniform1i` 否则静默失效）。带时钟的特效须走 `CLOCK_GLSL::clockPhase` 与 `clockUniforms()` 闭式求值并换算 `u_delta`，禁止使用 dt 累加有状态相位。
5. **Pass 链、线性岛与调用顺序纪律**：
   - `runner.ts` 仅对 `type === 'range'` 的参数走 `core/modulation.ts::resolveParam`，且必须透传 `inst.values` 中未声明在 `params` 里的保留键（如 `curve#master`、`lutAssetId`）给钩子。
   - 每个 `prePass` 与主 pass 都必须派发全套特效参数及可选服务（`u_spectrum`、`u_atlas`、`u_curve`、`u_lut`、`u_mask`）；`u_original` 在所有 pass 始终指向链输入；非 feedback `prePasses` 跑半分辨率缓冲但 `u_resolution` 传全分辨率。
   - `maskTexture()` 与 `tracker?.prepare()` 会切换 GL 状态，必须在 `prog.use()` 及纹理绑定之前执行；`forceLinear` 设 `LINEAR` 后必须在 `draw` 结束还原；`delayedInput` 目标必须在整条链跑完后写入本帧 `originalTex`。
   - `history.ts::shaderNeedsHistory` 与 `feedback-detect.ts::stackNeedsReplay` 是跨帧历史判据真源，必须同步覆盖主 `feedback`、pre-pass `feedback`、`delayedInput` 与 `stateful`。`TRANSFER_GLSL`（源自 `core/color.ts::SRGB_TRANSFER`）仅用于 `grade-*` 线性岛边界且先 `max(..., 0.0)` 防 `pow` NaN。
6. **参数类型与纯辅助确定性**：`ParamDef` 8 种变体仅 `range` 参与关键帧/调制，three 的 `rebuild: true` 不可打关键帧；`labelKey` 保持 `Label` 延后至 UI 求值。JS 侧辅助量（如 `jerkOffset`）必须基于 `t` 与 `core/prng.ts` 闭式计算并对非有限/非正参数归零。
7. **转场目录、ES 3.00 改写与粘性降级**：`transitions/catalog.ts` 为全项目唯一 `gl-transitions` 引入点，按 `PERMISSIVE_LICENSES` 白名单、`vec4 transition(` 入口与 `whyUnsupported` 过滤并记入 `CATALOG_ISSUES`；`transitions/glsl.ts` 仅在运行时改写 `texture2D`/`gl_FragColor` 及引用 uniform 的非常量全局初始化（转为单行 `#define` 并补换行）；`transitions/runner.ts` 对缺失条目或编译失败粘性降级至 `tr-builtin-dissolve` 并记入 `transitionCompileFailures()`，严禁抛错阻断渲染。
<!-- @liyi:end-note -->
