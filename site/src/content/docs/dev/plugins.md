---
title: 写一个插件
description: 插件的文件形态、安装作用域、生命周期、安全边界与最小上手。
sidebar:
  order: 8
---

一个插件就是一个零依赖的 ESM `.js` 文件，导出具名对象 `plugin`。宿主在运行期通过 `import(blob:)` 加载，因此插件可以携带任意函数，但也**运行在主 realm 中，没有 JS 沙箱**。

完整清单字段与接口签名见 [插件 API v5 参考](../plugin-api/)。

## 最小形状

```js
// my-plugin.js
export const plugin = {
  format: 'artmatic-plugin',
  apiVersion: 5,
  id: 'my-plugin',
  name: '我的插件',
  permissions: [],
  effects: [
    {
      id: 'scanline',
      name: '扫描线',
      desc: '一条会走的亮线。',
      params: [
        { key: 'amount', labelKey: '强度', type: 'range', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      ],
      shader: {
        fragment: `
uniform float u_amount;
void main() {
  vec4 c = texture(u_texture, vUv);
  outColor = vec4(c.rgb * (1.0 - u_amount), c.a);
}`,
        setUniforms: (gl, locs, values) => {
          const loc = locs.u_amount;
          if (loc) gl.uniform1f(loc, Number(values.amount) || 0);
        },
      },
    },
  ],
};
```

- `id` 须匹配 `[a-z0-9][a-z0-9._-]*` 且不超过 64 字符。
- 清单内全部扩展条目的局部 `id` 共享同一命名空间，不可重名；对外注册名为 `<pluginId>/<localId>`。
- 内置定义的文件名不含 `/`，因此含 `/` 即代表来自插件，缺失插件提示依赖这条规则。

## 能扩展什么

- **画面与排版**：GLSL 特效（`effects`，支持 `prePasses` 与 `feedback`）、实时生成器（`generators`，支持 `auxTextures`）、Three.js 程序池（`three`）以及排版文档钩子（`typography.hooks`）。`bake` 与 `sim` 生成器不开放给插件，因为函数对象无法跨 Worker 结构化克隆，也无法在加载期校验确定性契约。
- **界面与控制**：Shadow DOM 面板（`panels`，浮窗 / 弹窗 / 停靠栏）、动作（`actions`，面板与 Agent 共用入口）以及运行期 `activate(api)` 钩子。
- **格式互通**：自定义导出器（`exporters`，接入原生导出弹窗的预检、进度与落盘）与导入器（`importers`，接入拖拽与素材池导入分流，支持新建空白工程或叠加到当前工程）。

## 安装作用域与工程可移植性

插件支持以下安装作用域：

- **工程级**：保存在 `<工程目录>/plugins/<id>.js`，随工程一起打开和关闭。
- **全局级**：保存在应用全局插件目录（浏览器为 OPFS，桌面壳为用户数据目录），跨工程自动生效。

同名冲突时工程级优先；若全局版本更新，插件管理面板会提供「同步到本工程」。手动保存工程时，若工程引用了全局画面类插件（特效、生成器、Three.js 程序或排版钩子），宿主会自动将其拷入工程的 `plugins/` 目录以保证工程可移植。`.artmatic` 打包不包含插件源码，解包后缺失插件走降级提示。

## 加载、校验与停用

打开工程时，插件在工程数据读取完成后挂载；关闭工程时引用计数归零才卸载。

- **清单与编译校验**：校验器只做结构、类型、权限与范围检查，不替作者检查业务语义。GLSL 条目挂载时用真实 WebGL2 编译，编不过的条目不进注册表并记入问题列表，原有引用保持缺失降级（特效透传，生成器返回空）。
- **`dropped-uniform`**：片元着色器声明了某个参数 uniform 却未读取时触发，表示该参数调节无效。
- **停用与移除**：停用通过将文件改名为 `<name>.js.disabled` 实现，不在 `project.json` 另存状态。停用后重开工程不再执行该文件，面板仅展示其 `id`。

## 权限与安全边界

API v5 通过 `permissions` 声明额外能力（`timeline:write`、`typography:write`、`export:fs`、`import:file`）。它们用于清单校验、运行期能力闸门与导入确认展示，**不构成安全沙箱**。导入对话框会结合静态扫描展示声明的权限与动态表达式提示；项目不对第三方插件做许可校验。

## 文案

插件的名称、描述与参数标签属于运行期字符串，类型为 `Label`，直接传字面量即可，不接入构建期 i18n 表。

## 入口与示例

从左侧 Rail 的「插件」按钮管理与导入插件。仓库的 `examples/plugins/` 目录提供了零依赖单文件示例，涵盖 OpenTimelineIO、Kdenlive、Premiere XML / `.prproj`、After Effects 以及 osu!（`.osu` / `.osb`）导入导出。

## 测试边界

纯函数部分（清单校验、参数校验、求值、流式输出、缺失扫描与面板模型）在 Vitest 单测中覆盖；`import(blob:)`、真实 WebGL2 编译、OPFS 持久化与浏览器下载落盘在 Playwright E2E（`tests/e2e/plugins.spec.ts`、`tests/e2e/plugin-examples.spec.ts`、`tests/e2e/firefox-compat.spec.ts`）中验证。
