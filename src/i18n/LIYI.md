<!-- @liyi:note i18n-invariants -->
## `src/i18n/` 模块不变量

1. **翻译入口命名**：唯一翻译函数名为 `tr()`，严禁命名为 `t`（`t` 为帧号全局保留名）。
2. **响应式与数据表契约**：`index.svelte.ts` 必须维持 `.svelte.ts` 使 `tr()` 在读取 `$state` locale 时自动建立 Svelte 依赖；模块加载期求值的静态表只存 `labelKey` / `nameKey`（类型为 `Label` 兼容插件运行期字符串），UI 侧统一走 `labelOf(label, tr)`。
3. **键结构与域名单**：采用扁平点分键名；新增或变更域须同步更新 `locales/zh-CN/index.ts` 与 `tests/unit/i18n.test.ts::DOMAINS`，各语言键集必须完全一致。
4. **插值与排除边界**：占位符仅认 `{名字}`，缺参数原样保留；禁止模板字符串拼句或三元共用键；内部日志、保留字段名（`opacity`、`generator` id、`assetId`）与纯数值格式不进语言表。
<!-- @liyi:end-note -->
