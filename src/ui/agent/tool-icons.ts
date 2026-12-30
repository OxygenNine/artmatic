/**
 * tool-icons.ts — 工具 id → Lucide 图标 + 是否保留卡片的判据。
 *
 * 绝大多数工具在流里是**无边框的一行图标 + 名字**；只有产出图像的查看类工具
 * 与派生子代理保留卡片（图片本身要圆角裁切）。图标按工具实际行为挑，缺省
 * 回落到扳手，避免某个新工具没登记就变成空白。
 *
 * 纯函数、无 DOM / Svelte 依赖，方便单测与 exportLog 复用。
 */

import type { IconName } from '../icons';

const TOOL_ICONS: Record<string, IconName> = {
  /* 读 / 概览 / 检索 */
  describe: 'file-text',
  help: 'book-open',
  read_skill: 'scroll-text',
  web_search: 'globe',
  web_fetch: 'file-search',
  ask_user: 'message-circle-question-mark',
  spawn_agent: 'bot',
  wait_for_agent: 'clock',
  cancel_agent: 'circle-x',
  toolsets: 'boxes',
  use_toolset: 'puzzle',
  get_scene: 'clapperboard',
  project_stats: 'chart-column-increasing',
  get_capabilities: 'list-checks',
  get_typography_capabilities: 'type',
  get_typography_doc: 'file-braces-corner',
  layout3d_read: 'box',
  layout3d_edit: 'pencil-line',
  layout3d_convert: 'replace',
  get_clip: 'file-text',
  undo_state: 'history',
  frame_signature: 'chart-line',
  note_read: 'file-text',
  note_write: 'pencil-line',
  plan_read: 'list-checks',
  plan_write: 'pencil-line',
  demo_search: 'search',
  demo_open: 'folder-open',
  demo_close: 'circle-x',

  /* 画面查看 */
  render_frame: 'eye',
  render_sequence: 'film',
  ui_screenshot: 'eye',
  variant_sheet: 'images',
  param_sweep: 'sliders-horizontal',
  layer_sheet: 'layers',
  font_sheet: 'type',
  palette_sheet: 'palette',
  render_music_map: 'music',

  /* 轨道 / 片段 */
  new_project: 'file-plus',
  add_track: 'layers-plus',
  remove_track: 'layers-minus',
  move_track: 'move',
  set_track: 'pencil-line',
  add_clip: 'plus',
  remove_clip: 'trash',
  move_clip: 'move',
  resize_clip: 'scaling',
  split_clip: 'scissors',
  sync_clip_keyframes: 'repeat',
  set_clip_props: 'pencil-line',

  /* 参数 / 特效 / 生成器 / 转场 */
  set_params: 'sliders-horizontal',
  randomize_params: 'shuffle',
  set_generator: 'rotate-cw',
  seed_pattern_from_asset: 'image',
  set_curve: 'spline',
  list_modulators: 'square-function',
  set_modulator: 'pencil-line',
  remove_modulator: 'trash',
  bind_modulator: 'link',
  unbind_modulator: 'unlink',
  add_effect: 'sparkles',
  remove_effect: 'trash',
  reorder_effect: 'arrow-up-down',
  set_transition: 'blend',
  clear_transition: 'eraser',
  set_palette: 'palette',
  save_palette: 'save',
  set_design_tokens: 'sliders-horizontal',

  /* three / 代码源 */
  add_effect_clip: 'wand-sparkles',
  set_three_code: 'code',
  three_status: 'activity',
  three_view: 'file-braces-corner',
  three_grep: 'file-search',

  /* 素材 / 音频 / 预剪辑 */
  get_asset_ranges: 'file-video-camera',
  set_asset_range: 'pencil-line',
  remove_asset_range: 'trash',
  set_active_range: 'check',
  detach_video_audio: 'unlink',
  set_audio_lock: 'lock',
  set_clip_audio: 'volume-2',
  set_project: 'settings',
  analyze_music: 'audio-lines',
  estimate_beat_grid: 'metronome',
  set_beat_marks: 'timer',
  media_list: 'folder-open',
  media_op: 'folder',
  import_media: 'upload',
  rename_asset: 'pencil-line',

  /* 段落 / 批注 / 场景 / 事务 */
  edit_sections: 'list',
  edit_issues: 'triangle-alert',
  load_scene: 'import',
  begin_transaction: 'circle',
  commit_transaction: 'circle-check',
  cancel_transaction: 'circle-x',
  undo: 'undo',
  redo: 'redo',

  /* 排版 */
  typo_add_element: 'plus',
  typo_add_elements: 'plus',
  typo_add_generated_shape: 'shapes',
  typo_search_icons: 'search',
  typo_add_icons: 'sparkles',
  typo_update_element: 'pencil-line',
  typo_update_elements: 'pencil-line',
  typo_set_animation: 'activity',
  typo_copy_style: 'copy',
  typo_set_scripts: 'code',
  typo_measure: 'gauge',
  typo_set_text: 'pencil-line',
  typo_remove_element: 'trash',
  typo_reorder_element: 'arrow-up-down',
  typo_group: 'group',
  typo_ungroup: 'ungroup',
  typo_update_group: 'pencil-line',
  typo_boolean: 'combine',
  typo_divide: 'squares-divide',
  typo_convert_to_path: 'spline',
  typo_hand_drawn: 'pen-tool',
  typo_image_op: 'crop',
  typo_set_canvas_size: 'frame',
  typo_set_camera: 'camera',
  typo_set_camera_animation: 'film',
  typo_layout: 'layout-grid',
  typo_set_background: 'paint-bucket',
  typo_set_theme: 'palette',
  typo_save_theme: 'save',
  typo_remove_theme: 'trash',
  typo_replace_doc: 'replace',

  /* 插件 / 导出 */
  plugin_try: 'flask-conical',
  plugin_view: 'file-code',
  plugin_edit: 'file-pen-line',
  plugin_grep: 'file-search',
  plugin_check: 'circle-check',
  plugin_install: 'package-open',
  plugin_list: 'list',
  plugin_discard: 'trash',
  plugin_remove: 'trash',
  plugin_source: 'file-braces-corner',
  plugin_ui: 'layout-grid',
  plugin_invoke: 'play',
  plugin_export_preflight: 'search',
  plugin_import: 'file-braces-corner',
  export: 'download',
};

export function toolIcon(name: string | undefined): IconName {
  return (name && TOOL_ICONS[name]) || 'wrench';
}

/**
 * 仍然保留卡片外框的工具：产出图像 / 需要看图的工具。其余全部是无边框行。
 * `spawn_agent` 也有独立的 `SubagentCard`，但那一行本身保留卡片与外框更清楚。
 */
const CARD_TOOLS = new Set([
  'render_frame',
  'render_sequence',
  'ui_screenshot',
  'variant_sheet',
  'param_sweep',
  'layer_sheet',
  'font_sheet',
  'palette_sheet',
  'render_music_map',
  'spawn_agent',
]);

export function toolKeepsCard(name: string | undefined): boolean {
  return Boolean(name && CARD_TOOLS.has(name));
}

/** 毫秒 → 12ms / 1.2s */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 数字 → 420tok（大数保留千分位不需要，直接整数） */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0tok';
  return `${Math.round(n)}tok`;
}
