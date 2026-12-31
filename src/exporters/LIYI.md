<!-- @liyi:note exporters-invariants -->
## `src/exporters/` 模块不变量

1. **统一入口与紧循环**：所有导出必须走 `runExport` + `FrameSink`（`webcodecs` / `png-sequence` / `gif`），逐帧紧循环驱动，禁止使用 `rAF`。
2. **音频混流同源与真实采样率**：`mixdown` 消费 `core/audio-plan.ts::AudioSpan[]` 并调 `core/audio-envelope.ts::audioClipGainAt`；按 `buf.sampleRate` 映射并线性插值，禁止写死 48kHz；调用前必须 `await prepareProjectVideoAudio`。
3. **顺序纪律与生命周期**：`runExport` 中 `setExportSize` 必须早于 `configure`（`Mp4Sink.configure` 校验 `canvas` 尺寸）；mediabunny 固定为 `addVideoTrack/addAudioTrack` → `output.start()` → `.add()` → `finalize()`。
4. **H.264 编码阶梯**：按 `MP4_CODEC_LADDER`（Main 4.0 → Main 3.1 → Baseline 4.0 → Baseline 3.1）通过 `probeMp4Codec()` 探测，并把选中串透传给 `fullCodecString`。
5. **GIF 精度与防空文件**：秒转帧区间唯一真源在 `gif-plan.ts`；帧延迟必须走 `gifFrameDelays` 累计取整求差且 fps 只取 100 的约数；`GifSink.finalize` 禁止写出 0 帧的 1 字节空头文件；GIF 必须传 `yieldEvery = 1`。
6. **容量裁剪落盘**：预估峰值超过 `core/capacity.ts::exportMemoryMB`（PNG 峰值为成品约 3 倍）必须在开跑前切至 `Platform.saveStream` 流式落盘，避免标签页 OOM。
<!-- @liyi:end-note -->
