<!-- @liyi:note audio-invariants -->
## `src/audio/` 模块不变量

1. **离线预计算与确定性求值**：音频特征与频谱一律离线预计算，`at(t)` 与 `musicAt(t)` 必须是 `t` 的纯函数且复用出参避免每帧分配；禁止按 `dt` 逐帧推进有状态积分，否则 seek 不可复现。
2. **与频谱共用 FFT 走查**：特征累加器必须挂在 `computeSpectrum` 走查内，帧数与 hop 由 `planSpectrum()` 唯一定义；`musicAt`（每参数/段内进度）与 `at`（每源/uniform 形状）必须保持分离。
3. **onset 双判据**：必须同时满足局部均值 × 1.55 与全曲 flux 峰值绝对下限，缺一会在稳态长音上触发 Hann 泄漏误报；`u_ages` 无 onset 时给哨兵 `9`。
4. **节拍打点与节拍器**：手动打点读取扣除了音频输出延迟的 `currentTapT()`（不进入渲染时间 `t`）；`metronome.ts` 必须与音乐共用同一 `AudioContext`，经 `player.audioTimeOf(t)` 提前 200ms 调度，不自建轮询定时器。
5. **响度包络同源**：预览 `player.ts` 与导出 `exporters/mixdown.ts` 共用 `core/audio-envelope.ts::audioClipGainAt` / `sampleAudioEnvelope`。
6. **小节级结构分析**：`structure.ts` 只取整数小节边界以保持段落 id（`auto:<assetId>:<startBar>`）可复现；Foote 棋盘核必须取可分离的 `2L` 项（而非 `2L+1`）；`music-store.ts` 缓存键必须覆盖 `asset` / `beatGrid` / 窗口 / 最短段落等全部输入。
<!-- @liyi:end-note -->
