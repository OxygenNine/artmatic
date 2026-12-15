/**
 * system-fonts.ts — 运行系统常见的预装字体目录（纯数据 + 分页 + 角色推荐）。
 *
 * 这是一张**候选目录**，不是「已安装清单」：控制平面用 `familyRenders()` 逐个
 * 校验之后才排页，缺的字体不会混进样张。不依赖 Local Font Access，所以不需要
 * 用户手势，也不会在首次调用时卡三秒。
 *
 * 同时它是**预装判定的真源**（`font-inventory.ts` 用它把 Local Font Access
 * 枚举出来的族分成「预装」与「用户自装」）。所以除了上面要出图的精选条目，
 * 另有 `PREINSTALLED_EXTRA_*` 列出其余随系统分发的族名（含本地化别名）——
 * 它们不进样张，只用于「这个族是不是系统自带」的匹配。来源：
 *   - Windows 11：Microsoft Learn「Windows 11 font list」+ 按需功能包里的
 *     中文（简/繁）字体；
 *   - macOS Sequoia / Tahoe：Apple Support「Fonts included with macOS」。
 */

import { FONT_SAMPLE_CJK } from '../i18n/locales/zh-CN/typography';

export type FontOs = 'windows' | 'macos' | 'other';
export type FontRole = 'display' | 'text' | 'mono';
export type FontScript = 'cjk' | 'latin';

export interface SystemFontDef {
  family: string;
  /** 本地化 / 别名族名（Local Font Access 在中文系统上可能报中文名）。 */
  aliases?: readonly string[];
  role: FontRole;
  scripts: readonly FontScript[];
  /**
   * 给模型读的**性格与适用场景**（英文，同工具描述）：强项、短板、什么时候选。
   * 系统字体只在本机成立 —— 可移植性由 `font-inventory.ts::buildFontInventory`
   * 的 `portable` 字段与总说明统一表达，不逐条重复。
   */
  description: string;
}

/** 一页 20 族（4 列 × 5 行），比早期的 2×4 紧凑一倍多。 */
export const FONT_PAGE_SIZE = 20;
export const SAMPLE_CJK = FONT_SAMPLE_CJK;
export const SAMPLE_LATIN = 'The quick brown fox 0123';

/** 随软件分发的四族西文（`font-registry.ts::BUILTIN_FONTS` 的元数据）。 */
export const BUILTIN_FONT_DEFS: readonly SystemFontDef[] = [
  {
    family: 'Inter',
    role: 'text',
    scripts: ['latin'],
    description:
      'Neutral UI grotesque with tall x-height and open apertures; default body and interface sans (400/700). Ships with Artmatic, so it renders everywhere.',
  },
  {
    family: 'JetBrains Mono',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Coding mono with tall lowercase and a clear 0/O; code, timestamps, technical labels (400/700). Ships with Artmatic, so it renders everywhere.',
  },
  {
    family: 'Lora',
    role: 'display',
    scripts: ['latin'],
    description:
      'Brushy old-style serif with moderate contrast; editorial headings, pull quotes and credits at 28px+. Ships with Artmatic, so it renders everywhere.',
  },
  {
    family: 'Outfit',
    role: 'display',
    scripts: ['latin'],
    description:
      'Geometric round sans with tight counters; posters, big titles and algorithm-art captions. Best at large sizes (400/700). Ships with Artmatic, so it renders everywhere.',
  },
];

export const SYSTEM_FONTS_WINDOWS: readonly SystemFontDef[] = [
  {
    family: 'Microsoft YaHei',
    aliases: ['微软雅黑'],
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Windows UI sans for Simplified Chinese; open, even strokes and strong ClearType hinting. The safe choice for CJK body text and subtitles at small sizes.',
  },
  {
    family: 'DengXian',
    aliases: ['等线'],
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Light geometric CJK sans (Windows 10+); airy and modern for body copy, but thin strokes disappear when the type gets small on busy footage.',
  },
  {
    family: 'SimSun',
    aliases: ['宋体', '新宋体', 'NSimSun'],
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Classic Ming/Song serif for Simplified Chinese; print-style body text with high contrast. Fine horizontals look weak below ~16px on screen.',
  },
  {
    family: 'FangSong',
    aliases: ['仿宋'],
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Official-document fangsong; narrow, uniform strokes with a formal notice feel. Good for credentials or legal-style captions; low impact as a headline.',
  },
  {
    family: 'SimHei',
    aliases: ['黑体'],
    role: 'display',
    scripts: ['cjk', 'latin'],
    description:
      'Blunt heavy gothic for Simplified Chinese; loud poster headlines and stamps. Only one weight and no refined spacing — avoid for long body copy.',
  },
  {
    family: 'KaiTi',
    aliases: ['楷体'],
    role: 'display',
    scripts: ['cjk', 'latin'],
    description:
      'Brush-script kai for Simplified Chinese; editorial, classical or calligraphic accents and vertical captions. Expressive at display sizes, weak at tiny sizes.',
  },
  {
    family: 'Microsoft JhengHei',
    aliases: ['微軟正黑體', '微软正黑体'],
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Windows UI sans for Traditional Chinese; clean and even. Use when the copy is zh-Hant instead of Simplified Chinese.',
  },
  {
    family: 'Segoe UI',
    role: 'text',
    scripts: ['latin'],
    description:
      'Windows interface sans; neutral, slightly humanist and highly legible. Safe Latin body / UI text, and the default look of Windows chrome.',
  },
  {
    family: 'Calibri',
    role: 'text',
    scripts: ['latin'],
    description:
      'Rounded humanist sans bundled with Office and Windows; friendly and compact for dense captions. Slightly soft for aggressive or glitch aesthetics.',
  },
  {
    family: 'Georgia',
    role: 'text',
    scripts: ['latin'],
    description:
      'Sturdy old-style serif designed for screens; generous x-height and ball terminals. Readable editorial body and pull quotes without feeling formal.',
  },
  {
    family: 'Cambria',
    role: 'text',
    scripts: ['latin'],
    description:
      'Transitional serif with sturdy slab-like serifs, optimized for screen body text; dry and authoritative for editorial or documentary captions.',
  },
  {
    family: 'Times New Roman',
    role: 'text',
    scripts: ['latin'],
    description:
      'Classic news serif; compact and formal but visually generic. Use for "old print" references or fallback, not as a distinctive voice.',
  },
  {
    family: 'Arial',
    role: 'text',
    scripts: ['latin'],
    description:
      'Ubiquitous neo-grotesque; safe fallback for Latin UI text. Lacks personality — pick Segoe UI / Inter when the design should have a voice.',
  },
  {
    family: 'Verdana',
    role: 'text',
    scripts: ['latin'],
    description:
      'Wide screen-first sans with very open forms; maximum legibility for tiny labels, but takes a lot of horizontal space.',
  },
  {
    family: 'Bahnschrift',
    role: 'display',
    scripts: ['latin'],
    description:
      'Variable DIN-style technical sans (Windows 10+); condensed, engineered, sci-fi / interface titles. Works well with tracking and all-caps.',
  },
  {
    family: 'Impact',
    role: 'display',
    scripts: ['latin'],
    description:
      'Ultra-condensed heavy headline face; meme / poster / warning-stamp energy. One weight and very wide caps — use only as a punch, never body.',
  },
  {
    family: 'Consolas',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Clean coding mono with generous spacing; terminal logs, ASCII art and numeric readouts. Slightly wide for tight vertical stacks.',
  },
  {
    family: 'Cascadia Mono',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Modern Microsoft coding mono (Windows 11+); crisp shapes and good code ligature-adjacent rhythm. A fresher alternative to Consolas.',
  },
  {
    family: 'Lucida Console',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Compact old-school monospace; retro terminal / system readout look. Thin for glitch effects but historically flavoured.',
  },
  {
    family: 'Segoe Script',
    role: 'display',
    scripts: ['latin'],
    description:
      'Casual handwriting script; greeting-card or personal-note tone. Hard to read in long lines; keep it to short display phrases.',
  },
];

export const SYSTEM_FONTS_MACOS: readonly SystemFontDef[] = [
  {
    family: 'PingFang SC',
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'macOS UI sans for Simplified Chinese; clean geometric-humanist strokes with many weights. The default safe CJK body / subtitle choice on macOS.',
  },
  {
    family: 'Hiragino Sans GB',
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Humanist CJK sans with Japanese-rooted proportions; slightly warmer and more editorial than PingFang. Good for titles and body alike.',
  },
  {
    family: 'Heiti SC',
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Plain gothic CJK sans; even and unobtrusive. A dependable alternative to PingFang when you want a less polished, more neutral texture.',
  },
  {
    family: 'Songti SC',
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Ming/Song serif for Simplified Chinese with multiple weights; literary, editorial or traditional poster feel. Set 18px+ for legibility on video.',
  },
  {
    family: 'Kaiti SC',
    role: 'display',
    scripts: ['cjk', 'latin'],
    description:
      'Brush-script kai for Simplified Chinese; calligraphic titles, quotes and classical/poetic captions. Expressive at display sizes only.',
  },
  {
    family: 'STFangsong',
    role: 'text',
    scripts: ['cjk', 'latin'],
    description:
      'Formal fangsong for Simplified Chinese; thin uniform strokes with an official-document look. Use for certificates, credits or restrained captions.',
  },
  {
    family: 'Avenir Next',
    role: 'display',
    scripts: ['latin'],
    description:
      'Geometric-humanist family with a wide weight range; polished titles and modern corporate/editorial layouts. Less warm than Futura, more flexible.',
  },
  {
    family: 'Futura',
    role: 'display',
    scripts: ['latin'],
    description:
      'Geometric sans with near-circular bowls and sharp apexes; vintage-poster, Fashion and art-catalogue headlines. Distinctive but takes space.',
  },
  {
    family: 'Optima',
    role: 'display',
    scripts: ['latin'],
    description:
      'Flared humanist sans with calligraphic modulation; elegant, premium, classic-film titles. Weak for data / UI text.',
  },
  {
    family: 'Helvetica Neue',
    role: 'text',
    scripts: ['latin'],
    description:
      'Swiss neo-grotesque with many weights; neutral modern body and corporate captions. The macOS counterpart to Segoe UI / Inter.',
  },
  {
    family: 'Helvetica',
    role: 'text',
    scripts: ['latin'],
    description:
      'The original Swiss grotesque; confidently plain. Good when a piece should feel institutional or archival.',
  },
  {
    family: 'Georgia',
    role: 'text',
    scripts: ['latin'],
    description:
      'Sturdy screen serif with generous x-height; readable editorial body and pull quotes with old-print warmth.',
  },
  {
    family: 'Times New Roman',
    role: 'text',
    scripts: ['latin'],
    description:
      'Classic news serif; compact and formal but generic. Use for period / print references.',
  },
  {
    family: 'Menlo',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Apple coding mono; clear punctuation and even rhythm for code, logs and technical labels.',
  },
  {
    family: 'SF Mono',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Apple system mono; tight, modern terminal look. Great for technical / interface typography when available.',
  },
  {
    family: 'Monaco',
    role: 'mono',
    scripts: ['latin'],
    description:
      'Classic Mac monospace; retro-terminal / early-web flavour. Wider and quirkier than Menlo.',
  },
  {
    family: 'Rockwell',
    role: 'display',
    scripts: ['latin'],
    description:
      'Geometric slab serif; strong, mechanical poster headlines with a vintage print voice.',
  },
  {
    family: 'Didot',
    role: 'display',
    scripts: ['latin'],
    description:
      'High-contrast modern serif; fashion-magazine mastheads and luxury titles at very large sizes. Hairlines vanish when small.',
  },
  {
    family: 'Baskerville',
    role: 'text',
    scripts: ['latin'],
    description:
      'Transitional serif with high contrast and refined italics; literary / classic editorial text and titles.',
  },
  {
    family: 'Palatino',
    role: 'text',
    scripts: ['latin'],
    description:
      'Calligraphic old-style serif; warm, bookish and readable in both titles and body copy.',
  },
];

/**
 * 其余随 Windows 分发的族名（含本地化名）—— **只用于预装判定**，不进样张。
 * 列表来源：Microsoft Learn Windows 11 font list（核心预装 + 中文按需功能包）。
 */
export const PREINSTALLED_EXTRA_WINDOWS: readonly string[] = [
  'Arial Black',
  'Cambria Math',
  'Candara',
  'Comic Sans MS',
  'Constantia',
  'Corbel',
  'Courier New',
  'Ebrima',
  'Franklin Gothic Medium',
  'Gabriola',
  'Gadugi',
  'HoloLens MDL2 Assets',
  'Ink Free',
  'Javanese Text',
  'Leelawadee UI',
  'Lucida Sans Unicode',
  'Malgun Gothic',
  'Marlett',
  'Microsoft Himalaya',
  'Microsoft New Tai Lue',
  'Microsoft PhagsPa',
  'Microsoft Sans Serif',
  'Microsoft Tai Le',
  'Microsoft Yi Baiti',
  'MingLiU-ExtB',
  'Mongolian Baiti',
  'MS Gothic',
  'MS Mincho',
  'MS PMincho',
  'Meiryo',
  'Meiryo UI',
  'MV Boli',
  'Myanmar Text',
  'Nirmala UI',
  'Palatino Linotype',
  'Segoe Fluent Icons',
  'Segoe MDL2 Assets',
  'Segoe Print',
  'Segoe UI Emoji',
  'Segoe UI Historic',
  'Segoe UI Symbol',
  'Segoe UI Variable',
  'Sitka',
  'Sylfaen',
  'Symbol',
  'Tahoma',
  'Trebuchet MS',
  'Webdings',
  'Wingdings',
  'Yu Gothic',
  'Yu Mincho',
  'BIZ UDGothic',
  'BIZ UDPGothic',
  'BIZ UDMincho',
  'BIZ UDPMincho',
  'UD Digi Kyokasho',
  'MingLiU',
  'PMingLiU',
  'MingLiU_HKSCS',
  'DFKai-SB',
  'SimSun-ExtB',
  'YouYuan',
  'LiSu',
  'STXinwei',
  'STXingkai',
  'STHupo',
  'STLiti',
  '幼圆',
  '隶书',
  '华文新魏',
  '华文行楷',
  '华文琥珀',
  '华文隶书',
];

/**
 * 其余随 macOS 分发的族名 —— **只用于预装判定**，不进样张。
 * 列表来源：Apple Support「Fonts included with macOS Sequoia」。
 */
export const PREINSTALLED_EXTRA_MACOS: readonly string[] = [
  'American Typewriter',
  'Andale Mono',
  'Apple Chancery',
  'Apple Color Emoji',
  'Apple LiGothic',
  'Apple SD Gothic Neo',
  'Apple Symbols',
  'Arial Black',
  'Arial Hebrew',
  'Arial Narrow',
  'Arial Unicode MS',
  'Avenir',
  'Avenir Next Condensed',
  'Big Caslon',
  'Bodoni 72',
  'Bodoni 72 Oldstyle',
  'Bodoni 72 Smallcaps',
  'Bradley Hand',
  'Brush Script MT',
  'Chalkboard',
  'Chalkboard SE',
  'Chalkduster',
  'Cochin',
  'Comic Sans MS',
  'Copperplate',
  'Corsiva Hebrew',
  'Courier',
  'Courier New',
  'DIN Alternate',
  'DIN Condensed',
  'DecoType Naskh',
  'Euphemia UCAS',
  'Galvji',
  'Geeza Pro',
  'Geneva',
  'Gill Sans',
  'Hannotate SC',
  'Hannotate TC',
  'HanziPen SC',
  'HanziPen TC',
  'Heiti TC',
  'Hiragino Maru Gothic ProN',
  'Hiragino Mincho ProN',
  'Hiragino Sans',
  'Hoefler Text',
  'Impact',
  'InaiMathi',
  'Kaiti TC',
  'Kefa',
  'Krungthep',
  'Lantinghei SC',
  'Lantinghei TC',
  'Lao Sangam MN',
  'Libian SC',
  'Libian TC',
  'LiHei Pro',
  'LiSong Pro',
  'Lucida Grande',
  'Marker Felt',
  'Microsoft Sans Serif',
  'Mishafi',
  'Mishafi Gold',
  'New York',
  'Noteworthy',
  'PingFang HK',
  'PingFang TC',
  'Papyrus',
  'Party LET',
  'Phosphate',
  'SF Compact',
  'SF Pro',
  'SF Pro Display',
  'SF Pro Rounded',
  'SF Pro Text',
  'STHeiti',
  'STKaiti',
  'STSong',
  'STXihei',
  'Savoye LET',
  'SignPainter',
  'Silom',
  'Sinhala Sangam MN',
  'Skia',
  'Snell Roundhand',
  'Songti TC',
  'STIX Two Math',
  'STIX Two Text',
  'STIXGeneral',
  'Sukhumvit Set',
  'Symbol',
  'Tahoma',
  'Tamil Sangam MN',
  'Telugu Sangam MN',
  'Thonburi',
  'Trattatello',
  'Trebuchet MS',
  'Tsukushi A Round Gothic',
  'Verdana',
  'Wawati SC',
  'Wawati TC',
  'Weibei SC',
  'Weibei TC',
  'Xingkai SC',
  'Xingkai TC',
  'Yu Gothic',
  'Yu Mincho',
  'Yuppy SC',
  'Yuppy TC',
  'Yuanti SC',
  'Yuanti TC',
  'Zapfino',
  'Baoli SC',
  'Baoli TC',
];

/** 造型角色推荐（2–3 个候选；出清单时按本机可用性过滤）。 */
export type FontRecommendRole = 'display' | 'text' | 'mono' | 'cjkDisplay' | 'cjkText';

const RECOMMEND_WINDOWS: Record<FontRecommendRole, readonly string[]> = {
  display: ['Outfit', 'Bahnschrift', 'Impact'],
  text: ['Inter', 'Segoe UI', 'Georgia'],
  mono: ['JetBrains Mono', 'Cascadia Mono', 'Consolas'],
  cjkDisplay: ['KaiTi', 'SimHei'],
  cjkText: ['Microsoft YaHei', 'DengXian', 'SimSun'],
};

const RECOMMEND_MACOS: Record<FontRecommendRole, readonly string[]> = {
  display: ['Outfit', 'Futura', 'Avenir Next'],
  text: ['Inter', 'Helvetica Neue', 'Georgia'],
  mono: ['JetBrains Mono', 'SF Mono', 'Menlo'],
  cjkDisplay: ['Kaiti SC', 'Songti SC'],
  cjkText: ['PingFang SC', 'Hiragino Sans GB', 'Songti SC'],
};

const RECOMMEND_OTHER: Record<FontRecommendRole, readonly string[]> = {
  display: ['Outfit', 'Lora'],
  text: ['Inter'],
  mono: ['JetBrains Mono'],
  cjkDisplay: [],
  cjkText: [],
};

const RECOMMENDATIONS: Record<FontOs, Record<FontRecommendRole, readonly string[]>> = {
  windows: RECOMMEND_WINDOWS,
  macos: RECOMMEND_MACOS,
  other: RECOMMEND_OTHER,
};

export function fontRoleRecommendations(os: FontOs): Record<FontRecommendRole, readonly string[]> {
  return RECOMMENDATIONS[os] ?? RECOMMEND_OTHER;
}

export function detectFontOs(raw: string | null | undefined): FontOs {
  const s = String(raw ?? '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin') || s.includes('iphone') || s.includes('ipad')) return 'macos';
  return 'other';
}

export function systemFontDefs(os: FontOs): readonly SystemFontDef[] {
  if (os === 'windows') return SYSTEM_FONTS_WINDOWS;
  if (os === 'macos') return SYSTEM_FONTS_MACOS;
  return [];
}

/** 某系统上的全部预装族名（含别名与不进样张的其余系统字体）。 */
export function preinstalledFontNames(os: FontOs): string[] {
  const out: string[] = [];
  for (const d of systemFontDefs(os)) {
    out.push(d.family, ...(d.aliases ?? []));
  }
  if (os === 'windows') out.push(...PREINSTALLED_EXTRA_WINDOWS);
  else if (os === 'macos') out.push(...PREINSTALLED_EXTRA_MACOS);
  return out;
}

export function fontSampleFor(def: SystemFontDef, custom?: string): string {
  const wanted = custom?.trim();
  if (wanted) return wanted;
  return def.scripts.includes('cjk') ? SAMPLE_CJK : SAMPLE_LATIN;
}

/** 排序：先按推荐角色（标题 → 正文 → 等宽），同角色按本地化族名。 */
export function sortFontDefs(defs: readonly SystemFontDef[]): SystemFontDef[] {
  const rank: Record<FontRole, number> = { display: 0, text: 1, mono: 2 };
  return defs.slice().sort((a, b) => rank[a.role] - rank[b.role] || a.family.localeCompare(b.family));
}

export interface FontPage {
  page: number;
  pageCount: number;
  total: number;
  items: SystemFontDef[];
}

/** 分页。页号越界返回 null（调用方据此报出总页数，而不是静默回到首页）。 */
export function sliceFontPage(defs: readonly SystemFontDef[], pageRaw?: number): FontPage | null {
  const total = defs.length;
  const pageCount = Math.max(1, Math.ceil(total / FONT_PAGE_SIZE));
  const page = pageRaw === undefined ? 1 : Math.trunc(Number(pageRaw));
  if (!Number.isFinite(page) || page < 1 || page > pageCount) return null;
  const from = (page - 1) * FONT_PAGE_SIZE;
  return { page, pageCount, total, items: defs.slice(from, from + FONT_PAGE_SIZE) };
}
