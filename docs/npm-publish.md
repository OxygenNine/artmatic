# npm 发布形态

**这是发版时的少数场景，不是日常开发规则。** 日常开发只需要知道：包管理器只有 pnpm
（见根 `AGENTS.md` 的「包管理器只有 pnpm」一节）。

包内只有预构建的 `dist/`、`bin/artmatic.mjs` 与 `server/serve.mjs`（零依赖 `node:http`），
`package.json` 的 `files` 是白名单，`prepack` 负责构建。五条不动摇的：

- **`dependencies` 必须为空**。运行时只有预构建的 `dist/` 加 `node:http`，一个包都不需要；
  构建期依赖一律写 `devDependencies`。0.3.0 把它们写在 `dependencies` 里，`npx` 会连带
  装 34 个包 / 40 MB / 9836 个文件、约 25 s；挪走之后是 1 个包 / 12.5 MB / 3 s。
  往 `dependencies` 里加东西之前先问一句：`dist/` 里已经打包了，运行时真的还要它吗？
- **只 bind loopback**（默认 `127.0.0.1`）：非 loopback 的 http 源不是 secure context，
  `showDirectoryPicker` / WebCodecs 会静默缺 API —— 页面照开，工程打不开、导不出。
- `/__capacity.json` 由 `serve.mjs` **复用** `scripts/capacity.mjs` 提供，覆盖文件读
  **cwd**；派生规则仍只在 `core/capacity.ts`，别在服务端再算一份预算。
- `/__llm` 与 dev / preview **同一份实现**（`scripts/llm-proxy.mjs`），只是路由表读生成的
  `server/llm-routes.json`（`pnpm run gen:llm-routes` 从 `PROVIDERS` 转录，`build` 会跑，
  单测断言它与 `PROXY_ROUTES` 一致）。**别手写第二份**：漏一家的表现是「那家在 npm 版里
  连不上、回 404」，而 dev 里一切正常。
- **发 dist 就是分发打包进去的第三方代码**（mediabunny 是 MPL-2.0，`CREDITS.md` §1 的前提
  「只 npm 装、不分发」在这里不成立），`CREDITS.md` 必须进 `files`。
