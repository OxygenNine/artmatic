# 未决问题

Originally 根 `AGENTS.md` 的 `## 7. 未决问题`。按 `docs/README.md` 的分工，**还没做的事**
本来就不该住在 `AGENTS.md`（那里只写动手前必须知道的开发约束）。

为节约篇幅已删除彻底解决的问题，因此序号不连贯。**编号保持不变**，只是不再作为源码注释的
引用目标 —— 源码注释一律就地描述问题（见根 `AGENTS.md` §9）。

优先级、成本与「能不能发」的判定在 `docs/release-0.4.0.md`。

4. **打开工程时图片 / 音频仍是全量读进内存的（视频已解决）**：视频在导入 / 打开时
   只留 `File` / 句柄 / 本地路径（linked），保存走 `writeStreamAtomic`。但图片 / 音频
   仍整份读回 —— 它们本来就要整份喂给 `createImageBitmap` / `decodeAudioData`。
   大音频（几百 MB 的 WAV）仍会顶到堆；流式解码不在本轮范围。
5. **`analysis/` 仍是个空目录**：`ANALYSIS_DIR` 在 `project/layout.ts` 有声明、无引用。
7. **OPFS 的配额**：E2E 跑在 OPFS 上，而 OPFS 受浏览器存储配额约束（用户选的目录不受限）。
   现在只有几 KB 假素材所以没碰到；将来给 E2E 塞真实视频素材前先看
   `navigator.storage.estimate()`。
8. **`tr()` 的响应式路径尚未被真正验证过**：只有 zh-CN 一门语言，`setLocale()` 没有可切换的
   目标，所以「切语言 → 界面自动重渲」**只有设计依据、没有实测**。在那之前不要把 `src/i18n/AGENTS.md` 的
   机制描述当成已验证的事实。
9. **`html-in-canvas`（排版后端的下一个档）**：本机 Chromium 上捕获路径可用且快得多，
   但上传路径（`texElementImage2D` 等）拒绝所有入参，API 仍在改。
   **不为其设计架构，但在 `TextRasterizer` 后面留好了位置**（snapDOM 3.x 自己就有
   `engine: 'html-in-canvas'`，通了一个选项就能切）。
10. **不可子集化的字体（woff2）+ 动画文档的逐帧成本**未测。woff2 通常只有 TTF 的 30–50%，
    所以不是「上百毫秒」那个量级。真要遇上，对策是引导用户换 TTF/OTF，或用「转为图片」
    把它冻成静态资源。
11. **大工程的保存校验会静默降级**：`project/fs.ts` 里 `> 4 MB` 只比长度、
    `> 64 MB` 干脆不读回（`verified: 'none'`），而 `verified` **不进 UI** ——
    保存提示只看 `warnings`，于是「磁盘写坏」与「保存成功」在界面上长得一样。
    修法：把 `verified !== 'hash'` 并进保存提示。触发条件是大工程（几十 MB 的
    `project.json`），现在没踩到，但它是**数据安全**那一类。
12. **超上限的静默夹小没有提示**：`maxUploadWidth` / `rasterEdge` 由容量派生，但「8K 缩到
    4096」只是变糊，没有 UI 说出来。修法：素材 / 排版面板给一条一次性提示。
13. **撤销栈按步数裁，不按字节裁**：`undoSteps` 已按可用内存派生（见 `src/core/AGENTS.md`），
    但每条记录是**整份工程 JSON 快照**，所以「能存几步」其实是工程大小的函数。
    修法：字段级/增量快照，或直接按字节预算裁（`pushUndo` 里已经有钩子）。
14. **两处近义提示没有统一**：`app.beatAnchorTip` 与 `insp.anchorTip` 只差斜杠空格。
    同一功能两份 tooltip 是维护负担，合并需一次独立的文案改动。
15. **文字转路径的剩余边界**：系统字体已走 Local Font Access（`queryLocalFonts()`
    → `FontData.blob()`）解决，变量字体按 `wght` 轴实例化。仍未覆盖：
    ① **用户导入的 woff2** 拿不到 SFNT（提示换成 TTF/OTF）；
    ② **CSS 通用族**（`sans-serif` / `system-ui`）没有具体族名可匹配；
    ③ **合成斜体** 拒绝转换（没有可复现的倾斜角）；
    ④ 平台若把 `family` 只给本地化名字（如「微软雅黑」）而文档里存的是英文名，
    `pickLocalFont` 的 fullName / PostScript 回落能兜住大部分，但兜不住全部；
    ⑤ 第一次查询要枚举整机字体（Windows 实测 3 秒），只是在**一次会话**里付一次。
