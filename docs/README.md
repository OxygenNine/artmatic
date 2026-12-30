# docs/ 索引

这里放**过程性**材料：调研、实测、设计取舍、发版计划。三条分工：

| 写什么 | 写到哪 |
|---|---|
| 动手前必须知道的约束、不变量、会再咬人的坑 | 对应目录的 `AGENTS.md` |
| 还没做的事、正在做的事 | `TODO.md` |
| 调研数据、被否掉的方案、实测报告、发版计划 | 这里 |
| 用户怎么用、怎么加特效、API 长什么样 | 官网 `site/src/content/docs/` |

**判据**：读者是「下一个改这块代码的人」→ AGENTS；读者是「想用这个功能的人」→ 官网；
两者都不是，只是「我们怎么得出这个结论的」→ 这里。

## 清单（2026-12-14）

| 文件 | 是什么 | 状态 |
|---|---|---|
| `release-0.4.0.md` | 0.4.0 发版前的待办与闸门 | **现行**，发版后归档 |
| `typography-perf.md` | 排版捕获的实测与优化候选（含 B2 镜头下放、snapdom 升级实测、元素级分解方案） | **现行**（数字按 §7.5 之后的读） |
| `preview-cache.md` | 预览渲染缓存（整帧烘 MP4）的设计、键与失效、播放三态 | **现行** |
| `agent-control-plane.md` | Agent 控制平面的方法表、工具面、边界；含「仓库坐标」附录 | **现行** |
| `demo-library.md` | Demo Library：范例工程库 + Agent 无头沙盒（取代 harness-v2 的 look_library 与沙盒片段） | **设计稿，未实现** |
| `agent-harness-v2.md` | 0.4.1 Agent Harness V2 设计：感知 / 资产 / 批评三层 + 沙盒代码面 + 自主度模式 + Wish-Bench 评测 | **设计稿，未实现** |
| `provider-matrix.md` | LLM 厂商差异矩阵（端点、鉴权、工具调用形状、待实测项） | **现行** |
| `electron-compat.md` | 桌面壳：官方构建的编解码器、preload/IPC、`artmatic-asset://`、打包 | **现行** |
| `three-clips.md` | three 片段：契约、信任模型、三条刻意例外、实测（含「为什么不内置」的倍率） | **现行** |
| `npm-publish.md` | npm 包形态与五条约束（**发版时**看，日常开发不用） | **现行** |
| `open-issues.md` | 未决问题（原根 `AGENTS.md` 的 §7），编号稳定、只改内容不重排 | **现行** |
| `plugin-v5.md` | 插件系统 v5 演进建议：导出/导入扩展、ExportContext 边界、受控写与事务、全局插件源与工程可移植性、面板主题与引用参数 | **已实现**（使用与接口文档见官网 `dev/plugins`、`dev/plugin-api`） |
| `osu-storyboard-export.md` | osu! Storyboard（`.osb`）导出可行性与方案选型：数据映射、架构对比、plugin-v5 依赖与坑位 | **已实现**（示例插件见 `examples/plugins/osu-storyboard.js`） |

## 已迁官网（仓库里只留内部笔记）

| 原文件 | 迁到 | 仓库里留下的 |
|---|---|---|
| `particles.md` | `site/.../dev/particles.md` | `src/algos/AGENTS.md` 的粒子一节（只留会咬人的约束） |
| `typography-scripts.md` | `site/.../guide/typography-scripts.md`（怎么写）+ `dev/typography-scripts.md`（求值顺序 / 缓存键 / 插件钩子 / Agent 面） | `src/typography/AGENTS.md` |

## 已删除（内容已进代码 / AGENTS / 官网，需要时看 git log）

| 文件 | 删除于 | 去哪了 |
|---|---|---|
| `plan-0.3-hardening.md` | 2026-12-02 | 任务全完成；没闭合的 4 条进了 `release-0.4.0.md` |
| `three-adoption.md` | 2026-12-02 | 决策与倍率表并进 `three-clips.md` §4 末尾 |
| `tech-note-html-css-rasterization.md` | 2026-12-02 | snapDOM 这条路线的取舍已在 `src/typography/AGENTS.md`（ADR-003）与 `typography-perf.md` §D2 |
| `particles.md` / `typography-scripts.md` | 2026-12-02 | 见上一节，已迁官网 |

## 写新文档前

- **一份文档只回答一个问题**。分不清「这是给改代码的人还是给用功能的人」，说明还没想清楚。
- 数字要带**量法**（哪台机器、什么脚本、几轮取什么值）。没有量法的数字半年后只能重测。
- 被否决的方案要留着，写清**否决依据**。删掉它，下次就会有人重新提一遍。
