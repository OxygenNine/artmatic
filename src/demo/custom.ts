/**
 * custom.ts — 用户「自定义演示」的纯逻辑：目录 id、元数据解析与画廊筛选。
 *
 * 自定义 demo 落盘为 `<演示目录>/<id>/{project.json,assets.json,assets/,demo.json}`：
 * 它就是一份标准工程目录，旁边多一个 `demo.json` 存画廊用的标题 / 说明 / 标签
 * （项目本身仍是 `project.json`，改名之后画廊优先显示工程名）。
 */

export interface GalleryCard {
  id: string;
  title: string;
  description: string;
  when: string[];
  mood: string[];
  tags: string[];
  createdAt: number;
  kind: 'builtin' | 'custom';
}

export interface GalleryFilter {
  q?: string;
  when?: string;
  mood?: string;
  tags?: readonly string[];
}

function strArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
}

function str(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * 标题 → 目录 id（kebab-case ASCII）。非 ASCII 标题（中文等）退到 `demo`，
 * 冲突由 `uniqueDemoId` 追加数字后缀解决；目录名只允许 `[a-z0-9-]`。
 */
export function demoSlugStem(title: string): string {
  const s = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'demo';
}

/**
 * 校验用户自定义的演示工程文件夹名。返回 `null` 表示合法。
 *
 * 允许 Unicode（中文目录名也是正常的），但拒绝路径分隔符、Windows 保留字符 /
 * 保留设备名、纯点号与首尾空白 —— 这些名字在某个平台 / 文件系统上一定会出问题，
 * 而且错误会拖到保存那一刻才炸。
 */
export function demoFolderNameProblem(name: string): 'empty' | 'invalid' | null {
  const v = name.trim();
  if (!v) return 'empty';
  if (v.length > 80) return 'invalid';
  if (v === '.' || v === '..' || v.startsWith('.')) return 'invalid';
  if (v.endsWith('.')) return 'invalid';
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(v)) return 'invalid';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(v)) return 'invalid';
  return null;
}

/** 在已有目录名之间挑一个唯一 id（`demo` / `demo-2` / `demo-3` …）。 */
export function uniqueDemoId(title: string, existing: Iterable<string>): string {
  const base = demoSlugStem(title);
  const used = new Set(existing);
  if (!used.has(base)) return base;
  for (let n = 2; n < 10_000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** 自定义 demo 的 `demo.json` 文本。 */
export function customDemoJson(input: {
  id: string;
  title: string;
  description: string;
  when?: readonly string[];
  mood?: readonly string[];
  tags?: readonly string[];
  createdAt: number;
}): string {
  return `${JSON.stringify(
    {
      id: input.id,
      title: input.title,
      description: input.description,
      when: [...(input.when ?? [])],
      mood: [...(input.mood ?? [])],
      tags: [...(input.tags ?? [])],
      coverT: 0,
      kind: 'custom',
      createdAt: input.createdAt,
    },
    null,
    2,
  )}\n`;
}

/** 自定义演示目录里 `demo.json` 的最小识别信息（id 取目录名，与画廊卡片一致）。 */
export function parseDemoSidecar(
  dirName: string,
  demoJsonRaw: string | null,
): { id: string; title: string } | null {
  if (!demoJsonRaw) return null;
  let meta: Record<string, unknown>;
  try {
    const m = JSON.parse(demoJsonRaw) as unknown;
    if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
    meta = m as Record<string, unknown>;
  } catch {
    return null;
  }
  return { id: dirName, title: str(meta.title) };
}

/**
 * 读一个演示子目录的卡片；缺少可解析的 `project.json` 返回 null（坏目录跳过）。
 * 标题优先取 `project.json` 的 `name`，让工程改名后画廊跟着变。
 */
export function parseCustomDemoCard(
  dirName: string,
  demoJsonRaw: string | null,
  projectJsonRaw: string | null,
): GalleryCard | null {
  if (!projectJsonRaw) return null;
  let projectName = '';
  try {
    const p = JSON.parse(projectJsonRaw) as { name?: unknown } | null;
    if (typeof p?.name === 'string') projectName = p.name.trim();
  } catch {
    return null;
  }
  let meta: Record<string, unknown> = {};
  if (demoJsonRaw) {
    try {
      const m = JSON.parse(demoJsonRaw) as unknown;
      if (m && typeof m === 'object' && !Array.isArray(m)) meta = m as Record<string, unknown>;
    } catch {
      /* 坏的 demo.json 只丢展示信息，不丢整条演示 */
    }
  }
  const createdAt =
    typeof meta.createdAt === 'number' && Number.isFinite(meta.createdAt) ? meta.createdAt : 0;
  return {
    id: dirName,
    title: projectName || str(meta.title) || dirName,
    description: str(meta.description),
    when: strArray(meta.when),
    mood: strArray(meta.mood),
    tags: strArray(meta.tags),
    createdAt,
    kind: 'custom',
  };
}

/** 画廊筛选：自由词每个词都要命中；when / mood 精确；tags 全部命中。 */
export function matchesGalleryFilter(card: GalleryCard, filter: GalleryFilter): boolean {
  const q = str(filter.q).toLowerCase();
  if (q) {
    const hay = [
      card.title,
      card.description,
      card.id,
      ...card.when,
      ...card.mood,
      ...card.tags,
    ]
      .join(' ')
      .toLowerCase();
    for (const term of q.split(/\s+/).filter(Boolean)) {
      if (!hay.includes(term)) return false;
    }
  }
  const when = str(filter.when).toLowerCase();
  if (when && !card.when.some((x) => x.toLowerCase() === when)) return false;
  const mood = str(filter.mood).toLowerCase();
  if (mood && !card.mood.some((x) => x.toLowerCase() === mood)) return false;
  const tags = (filter.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tags.length > 0) {
    const own = new Set(card.tags.map((x) => x.toLowerCase()));
    if (!tags.every((t) => own.has(t))) return false;
  }
  return true;
}
