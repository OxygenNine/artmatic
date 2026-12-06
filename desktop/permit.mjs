/**
 * permit.mjs — 桌面壳的「用户亲手选过哪些路径」账本。
 *
 * ## 为什么需要它
 *
 * 主进程的允许集合是**会话级**的：`pickProjectDir` 加一条，进程退出就没了。
 * 而渲染层的「最近工程」是跨会话的（IndexedDB 里的路径句柄），于是重启之后点
 * 一条最近工程，主进程会在 `stat` 那一步返回 null —— 表现成
 * **「XX 不是一个 Artmatic 工程目录」**，而同一个目录现选一次就正常。
 * 同一条链路上 linked 素材也会集体「源文件不见了」。
 *
 * 所以把「选过什么」记到 `userData/` 里。记的是**用户选过的**，不是页面声明的：
 * `fsAdmitRoot` 只认这份账本，因此它不构成「任意路径可读」的开关。
 *
 * ## 为什么是单独一个文件
 *
 * 这段逻辑只有「集合 + 一个 JSON」这么多东西，但它有三条容易写错的语义
 * （去重、上限、坏数据降级），而 `host.mjs` 在 Node 里跑不起来（要 electron），
 * 只能靠肉眼复查。拆出来就能用 vitest 钉住 —— 桌面壳没有 E2E，这是它唯一能
 * 被自动守住的地方。
 */

/** 账本里的文件路径上限。一个工程的 linked 素材可能有上千条，只留最近这些。 */
export const MAX_FILES = 800;

/**
 * 解析账本。任何不正常（缺文件 / 坏 JSON / 字段类型不对）都降级成空账本：
 * 代价是「用户要重选一次目录」，比因为一个坏字节拒绝启动好。
 */
export function parsePermit(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (!text) return { roots: [], files: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { roots: [], files: [] };
  }
  const list = (v) => (Array.isArray(v) ? v.filter((p) => typeof p === 'string' && p) : []);
  return { roots: [...new Set(list(data?.roots))], files: list(data?.files) };
}

/** 序列化账本（去重、裁到上限）。 */
export function serializePermit({ roots, files, maxFiles = MAX_FILES }) {
  const uniq = (arr) => [...new Set(arr)];
  return JSON.stringify({
    roots: uniq(roots),
    // 裁的是**最旧的**：后来的导入更可能还在用。
    files: uniq(files).slice(-maxFiles),
  });
}

/**
 * 账本本体：内存里是两组路径，落盘是那一个 JSON。
 *
 * 读写都注入，测试给假的（真实现是 `node:fs`，由 `host.mjs` 传进来）。
 */
export class PermitBook {
  /**
   * @param {string} file 账本文件的绝对路径
   * @param {{
   *   readFileSync: (p: string, enc: string) => string,
   *   writeFileSync: (p: string, data: string) => void,
   *   mkdirSync: (p: string, opts: { recursive: boolean }) => void,
   *   dirname: (p: string) => string,
   * }} io
   */
  constructor(file, io) {
    this.file = file;
    this.io = io;
    this.roots = new Set();
    this.files = new Set();
  }

  /** 从磁盘读一次。失败 = 空账本（见 `parsePermit`）。 */
  hydrate() {
    let raw = '';
    try {
      raw = this.io.readFileSync(this.file, 'utf8');
    } catch {
      /* 没有这个文件是常态（第一次启动） */
    }
    const parsed = parsePermit(raw);
    for (const p of parsed.roots) this.roots.add(p);
    for (const p of parsed.files) this.files.add(p);
    return this;
  }

  /** 落盘。失败只打日志：写不进去的后果是「下次要重选一次」，不该挡住当前动作。 */
  save(log = () => {}) {
    try {
      this.io.mkdirSync(this.io.dirname(this.file), { recursive: true });
      this.io.writeFileSync(this.file, serializePermit({ roots: [...this.roots], files: [...this.files] }));
    } catch (e) {
      log(e);
    }
  }

  isRoot(abs) {
    return this.roots.has(abs);
  }

  isFile(abs) {
    return this.files.has(abs);
  }

  /*
   * 下面三个只改内存、**不落盘**：调用方据返回值决定要不要 `save()`。
   * 「改了才写」写在两个地方（这里与调用方）就会变成一次动作写两遍盘。
   */

  /** 记一条工程根。返回是否新加。 */
  rememberRoot(abs) {
    if (this.roots.has(abs)) return false;
    this.roots.add(abs);
    return true;
  }

  /** 忘掉一条工程根（目录被删掉时）。返回是否真的删了。 */
  forgetRoot(abs) {
    return this.roots.delete(abs);
  }

  /** 记一条一次性允许的文件（原生选择器 / 拖入）。返回是否新加。 */
  rememberFile(abs) {
    if (this.files.has(abs)) return false;
    this.files.add(abs);
    return true;
  }
}
