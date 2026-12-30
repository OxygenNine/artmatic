# Artmatic Plugin API v5 示例插件

本目录提供五个零依赖单文件 ESM 示例插件，演示 API v5 的导入器（`importers[]`）、导出器（`exporters[]`）、声明式权限（`permissions`）、原子事务（`api.transaction`）、配套重连面板与动作：

| 文件 | 插件 ID | 导入 | 导出 |
|---|---|---|---|
| [otio-io.js](./otio-io.js) | `example-otio-io` | `.otio` | `.otio`（`file` / `zip` / `directory`） |
| [kdenlive-io.js](./kdenlive-io.js) | `example-kdenlive-io` | `.kdenlive` | `.kdenlive`（`file` / `zip` / `directory`） |
| [premiere-xml.js](./premiere-xml.js) | `example-premiere-xml` | `.xml`、`.prproj`（gzip 解压尽力提取） | `.xml`（FCP7 XML，`file` / `zip` / `directory`） |
| [after-effects.js](./after-effects.js) | `example-after-effects` | `.aejson` | `.jsx`（`file` / `zip` / `directory`） |
| [osu-storyboard.js](./osu-storyboard.js) | `example-osu-storyboard` | `.osu`、`.osb`、`.osz` | `.osb`（`file` / `zip` / `directory`） |

> osu! 工作流：可直接拖入 `.osz` 归档一步解包导入谱面、故事版及引用的素材，也可先导入 `.osu` 再选「当前工程」叠加 `.osb`（不覆盖原工程名与 BPM）。

## 使用方式

1. 打开 Artmatic 左侧 Rail「插件」→「导入插件」，选择任意 `.js` 文件，确认风险与权限预览后挂载（工程级或全局均可）。
2. **导入**：将 `.otio` / `.kdenlive` / `.xml` / `.prproj` / `.aejson` 拖入窗口或通过素材池导入。前台已有工程时，弹窗会询问「当前工程」或「新建空白工程」。
3. **缺失素材一键重连**：外部音视频按文件名（basename，忽略大小写）匹配素材池；未匹配视觉片段生成 `[缺失]` 纯色占位片段，未匹配音频记入插件状态。把原素材拖入素材池后，打开插件浮动面板或调用 `relink` 动作即可在单个事务内恢复全部匹配项。
4. **导出**：打开「导出」对话框，在「插件导出」区域选择格式与输出方式：
   - `单文件`：只输出工程 / 脚本文件；
   - `ZIP 包` / `目录`：可勾选打包工程素材（`media/`）、烘焙生成式/3D 片段（`baked/`）与烘焙排版静帧（After Effects 导出支持逐层光栅化）。

## After Effects 工作流

- 在 Artmatic 导出为 `.jsx`（推荐 `ZIP 包` 或 `目录` 模式），解压后在 AE 执行 `文件 → 脚本 → 运行脚本文件...` 运行 `<工程名>.jsx`。
- 若需从 AE 回导到 Artmatic，可在 AE 运行包内附带的 `export-from-ae.jsx` 生成 `.aejson` 文件，再拖入 Artmatic。
- `.aejson` 作为独立后缀避免与内置 `.json` 扩展名冲突。
