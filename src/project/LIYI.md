<!-- @liyi:note project-invariants -->
## `src/project/` 模块不变量

1. **工程真相与路径单一真源**：真相住在磁盘目录 `<dir>/project.json`（不写 `savedAt`）；路径分段规则唯一真源在 `layout.ts`（`PROJECT_DIRS`，段数组操作）。`agent/*.md`、`session.json`、`thumbs/`、`analysis/` 不进 `project.json` 也不标脏；`agent/sessions/` 属工程数据而非可丢弃缓存。
2. **原子写与写入顺序**：写入必须遵循「素材（`writeStreamAtomic` 流式）→ 台账（`assets.json`）→ 工程（`project.json`）」顺序；浏览器多标签排他锁降级只认 `TypeError`；关闭写流后回读校验；移除素材时的引用清理必须与台账条目删除放在同一次 `store.commit`。
3. **内容指纹与默认 linked**：素材以采样指纹 `fp1:<size>:<sha256>` 校验身份（只读首尾共 128 KiB），指纹不匹配为 `stale`/`conflict`，绝不静默替换；`path` 来源在未注入 `readRange` 时 `open()` 返回 `null`。
4. **句柄超时与降级**：`handles.ts` / `asset-handles.ts` 的 `openDb` 必须处理 `onblocked`（4s 超时降级）与 `onversionchange` 关闭旧连接；`path-dir.ts` 本机路径仅限桌面选择器授权根下且删根前必须校验存在 `project.json`。
5. **脏标记与自动保存**：只有内容版本 `docVersion` 变动才标脏，`invalidate()` 不标脏；自动保存不轮转 `.bak`、不入撤销栈、不动 `savedDocVersion` 且单飞执行（手动保存先 `cancel()` + `await idle()`），`lastWritten` 相同时跳过写盘。
6. **`.artmatic` 打包**：store-only ZIP64 流式写，`manifest.json` 在前；导入先校验清单与 `project.json` CRC、拒绝越界路径/重复条目/已有 `project.json` 的目录，且跳过包内插件不执行。
<!-- @liyi:end-note -->
