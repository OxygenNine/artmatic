<!-- @liyi:note plugins-invariants -->
## `src/plugins/` 模块不变量

1. **无沙箱边界**：插件是以 `blob:` 动态 `import` 在主 realm 运行的第三方 JS，`pl.risk.*` 为唯一风险告知口径（Shadow DOM 只隔离样式，不隔离权限）。
2. **双层注册表与前缀隔离**：def id 一律注册为 `${pluginId}/${localId}`；卸载 / 停用 / 覆盖热重载必须固定按「插件 `dispose` → 摘除三张注册表（effects/algos/hooks）→ `dropPluginPrograms`（先于摘表按前缀清 `Kit` program）→ 校验 `sourceKey` 源码指纹与 `effectRegistryRevision`」同步清理。
3. **标签契约 `Label`**：插件名字与参数说明是运行期字符串，必须经 `labelOf(label, tr)` 解析，禁止直接传入 `tr()`；`manifest.ts` 禁止 import `ui/icons.ts`，图标检查经注入 `hasIcon` 完成。
4. **异步校验与打开顺序**：`mountFromDirectory` 挂载不阻塞 `openAt`（着色器校验入后台串行队列 `scheduleVerify`）；需要即刻读状态的调用（如 Agent `plugin_try`/`plugin_install`）必须 `await host.verifyNow(id)`。打开工程时先 `hold(..., transient: true)` 供 `open` 钩子运行，待 `adoptProject` 后再以真实工程 id 持有并释放临时句柄；停用态以磁盘 `<name>.js.disabled` 为唯一真相。
5. **API 版本与能力边界**：`PLUGIN_API_VERSION = 4`；低于引入版本的声明（hooks v2 / panel·action·activate v3 / three 代码池 v4）静默忽略，高于 4 整份拒收；`statusOf` 与 `dropped-uniform` 检查必须计入 v4 three 代码池及避免对纯色生成器误报内置 uniform。
6. **排版钩子与面板/状态纪律**：钩子接收深拷贝冻结输入，输出须通过 `coerceDocument` 校验（异常整条拒绝）；面板与动作共享 `action-args.ts` 纯校验、写入口只走 `typography.command` / `timeline.command`；运行期 issue 必须按 `repeats` 去重；插件小状态存 `plugins/<id>.state.json`（上限 256 KB、防抖 500ms、不标脏 `project.json`）。
<!-- @liyi:end-note -->
