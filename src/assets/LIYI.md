<!-- @liyi:note assets-invariants -->
## `src/assets/` 模块不变量

1. **统一索引真源**：特效、转场与算法生成器三套静态 WebP 缩略图的 URL 映射唯一真源在 `src/assets/thumbnails.ts`（`effectThumbUrl` / `transitionThumbUrl` / `algoThumbUrl`），供选择器和 Agent 拼图共用，禁止在别处另写独立 glob。
2. **静默缺失降级**：三套缩略图或品牌图标缺少对应资源时由占位图兜底并维持固定宽高比框；`src/assets/home/{light,dark}.png` 保持无烘培渐变的 PNG 格式以免 8 位色阶断层。
<!-- @liyi:end-note -->
