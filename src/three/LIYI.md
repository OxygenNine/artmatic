<!-- @liyi:note three-invariants -->
## `src/three/` 模块不变量

1. **职责边界**：`code.ts` 为纯 TS（`THREE_CODE_CONTRACT`、字符上限与只编译不执行的语法检查），禁止 import `engine`；`runtime.ts` 独占独立 `WebGLRenderer` 上下文，`three` 片段与 `kind:'three'` 生成器共用之（通过 `render/three-source.ts` 缝合且剥离已求值过的 `curves`/`mods`）。
2. **三消费方纹理隔离**：必须分别调用 `bind('main' | 'recall' | 'bake')` 为主链、回放与预览缓存提供独立纹理与状态，禁止共用；`getResolveCtx` 优先读取 `renderer.currentProject` 以免闪回/烘焙拿到播放头曲线。
3. **参数与素材规则**：参数表唯一真源为源码内的 `params()`（按源码缓存）；`ctx.params` 每帧就地更新以保 `create` 持有引用有效；`range` 参数（非 `rebuild`）经同一 `resolveParam` + `coerceThreeValue` 求值；`asset` 仅支持 `'image'`（经已解码 `ImageEntry` 上传，异步未就绪返回 `null` 且不缓存 null）。
4. **渲染与纹理契约**：`resolve` 同步执行，懒加载未就绪或缺少代码时返回 `null`；纹理按 `premultipliedAlpha: false` 直通 alpha 与 `SourceManager.uploadImage` 同向翻转规则上传；若脚本提供自渲染 `render(renderer)` 出口，宿主仅起手 `setRenderTarget(null)` 并在 `finally` 还原 `renderTarget`/`autoClear`，脚本不得修改全局渲染器状态。
5. **代码更新与回收**：代码变化或 `rebuild` 参数变化时整份重建并调用 `disposeTree` 销毁旧几何体与材质；关工程/删片段必须调用 `forget(clipId)`；引用型片段由 `ref.ts::resolveThreeCode` 唯一解析且拒绝 `set_three_code` 写入。
6. **真尺寸试跑（`probe`）**：必须以真实预览尺寸编译、建场景并渲一帧以验证 aspect 与运行时错误；无渲染器时只可标 `checked: 'syntax'`，严禁伪报为 `ok: true`。
<!-- @liyi:end-note -->
