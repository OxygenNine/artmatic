/**
 * zh-CN —— 字幕片段（`core/subtitle.ts` + 检查器面板 + 文件导入）。
 *
 * 前缀 `sub.`。参数名就是检查器里那几行，顺序与 `SUBTITLE_PARAMS` 一致。
 */
export const subtitle = {
  'sub.text': '文本',
  'sub.placeholder': '输入字幕……',
  /* 新建空字幕片段时的占位文本（也就是时间轴上的默认显示名）。 */
  'sub.defaultText': '字幕',
  'sub.font': '字体',
  'sub.size': '字号',
  /* 字号 / 字距 / 描边都按 1080 高的参考画布计 —— 换分辨率时相对大小不变。 */
  'sub.sizeTip': '以 1080 高的画布为基准，渲染时随分辨率等比缩放',
  'sub.weight': '字重',
  'sub.color': '颜色',
  'sub.align': '对齐',
  'sub.alignLeft': '左对齐',
  'sub.alignCenter': '居中',
  'sub.alignRight': '右对齐',
  'sub.vertical': '位置',
  'sub.verticalTop': '顶部',
  'sub.verticalMiddle': '居中',
  'sub.verticalBottom': '底部',
  'sub.writingMode': '书写方向',
  'sub.writingHorizontal': '横排',
  'sub.writingVertical': '竖排',
  'sub.lineHeight': '行高',
  'sub.tracking': '字距',
  'sub.strokeWidth': '描边',
  'sub.strokeColor': '描边颜色',
  'sub.shadow': '阴影',
  'sub.shadowColor': '阴影颜色',
  'sub.shadowOffsetX': '阴影 X',
  'sub.shadowOffsetY': '阴影 Y',
  'sub.shadowBlur': '阴影模糊',
  'sub.background': '背景填充',
  'sub.backgroundColor': '背景颜色',
  'sub.backgroundRadius': '背景圆角',
  'sub.backgroundPadding': '背景内边距',
  'sub.backgroundOpacity': '背景不透明度',

  'sub.weightLight': '细体',
  'sub.weightRegular': '常规',
  'sub.weightMedium': '中等',
  'sub.weightSemibold': '半粗',
  'sub.weightBold': '粗体',
  'sub.weightHeavy': '特粗',
  'sub.weightBlack': '极粗',
} as const;
