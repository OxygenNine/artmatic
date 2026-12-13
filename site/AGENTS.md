# site/ — 官网（Astro + Starlight）

独立子项目，**不进主构建**，不共用 `dist/`。`pnpm-workspace.yaml` 里以 `site` 为成员
（**pnpm 只读这个文件**，写在 `package.json` 的 `workspaces` 里会装不上依赖）。

```bash
pnpm run site:dev    # dev server（http://localhost:4321）
pnpm run site:build  # 产出 site/dist（CI 由 .github/workflows/pages.yml 发布）
```

## 生成物与依赖版本

- **`pnpm run site:*` 会先跑 `gen`**：`tokens.css` / `stats.json` / `content/docs/api/` 都是
  生成物（已 gitignore），分别来自 `src/ui/tokens.ts`、`src/` 的实数、TypeDoc。`gen` 里有两个
  脚本要直接 import `.ts` 源文件，走 `tsx` 而不是裸 `node`。
- 锁版本：`astro 6.4.8` + `@astrojs/starlight 0.39.3` + `@astrojs/mdx 6.0.3`。
  **集成顺序有硬约束**：`mdx()` 必须排在 `starlight()` 之后，否则 astro-expressive-code 报
  `Incorrect integration order`。
- `tokens.css` 的亮暗两段**都要全量**：只写覆盖项会让另一套主题缺变量，页面不报错但颜色错。
- 侧栏只能 `autogenerate`：手写条目时 slug 缺失是**构建硬失败**。组件覆盖必须写进
  `starlight({ components })`，直接放同名文件不会生效。
- 新闻是内容集合（`src/content/news/*.mdx` + `src/lib/news.ts` 负责草稿过滤与排序），加一篇稿子
  只加一个 mdx，不要在 `pages/news/*.astro` 里硬写。

## 子路径部署

`MSYS_NO_PATHCONV=1 BASE_PATH=/artmatic pnpm run site:build`。不关 MSYS 的路径转换，Git Bash 会把
`/artmatic` 改写成 `C:/Program Files/.../artmatic`，构建会在 `api/agent` 路由上报
`NoMatchingStaticPathFound`。

## 首页

- **界面图是脚本截的**：`cd site && pnpm run shots`（先起 `pnpm run dev`）。手截的图会随界面
  变化悄悄过期，脚本至少能重跑。
- **版式只有一套坐标**：`.board`（单一宽度 1200）负责左右竖线与横线的外延短头，`.row` 是
  12 栏网格，**竖线只写在带 `.vr` 的单元上**。别在 section 上另加 border —— 那正是「两端不接触
  其它线条的悬空分隔线」的来源。
- **首页的动态画面不 import 主应用任何模块**：`home/AlgoCanvas.svelte`（WebGL2，lyapunov /
  mandelbrot，`data-theme=light` 时把同一张图换算成「纸上的墨」）与 `home/AsciiField.svelte`
  （2D canvas 字符场）。那条 import 链会经 i18n 拉到 `$state`，在 Astro 下编译不过。
