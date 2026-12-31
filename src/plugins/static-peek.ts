/**
 * static-peek.ts — 导入确认前的**零执行**清单预览（acorn AST 解析）。
 *
 * 在 `PluginImportDialog` 弹出时读取 `export const plugin = { ... }` 或
 * `export default { ... }` 的字面量字段，提前向用户展示 `id` / `name` /
 * `version` / `apiVersion` / `permissions`。绝不 `import()` 源码；
 * 无法静态分析的动态表达式回落为 `permissions: 'dynamic'`（或各字段为 null）。
 */

export interface PluginStaticPeek {
  id: string | null;
  name: string | null;
  version: string | null;
  apiVersion: number | null;
  /** 字符串数组 = 静态解析成功；`'dynamic'` = 存在非字面量表达；`null` = 未声明或无法定位清单。 */
  permissions: string[] | 'dynamic' | null;
  /** 是否能静态定位到导出清单对象。 */
  parsed: boolean;
}

interface AstNode {
  type: string;
  [key: string]: unknown;
}

function asNode(value: unknown): AstNode | null {
  if (!value || typeof value !== 'object') return null;
  const node = value as AstNode;
  return typeof node.type === 'string' ? node : null;
}

function propKeyName(prop: AstNode): string | null {
  if (prop.type !== 'Property' || prop.computed === true) return null;
  const key = asNode(prop.key);
  if (!key) return null;
  if (key.type === 'Identifier' && typeof key.name === 'string') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

function findManifestObject(ast: AstNode): AstNode | null {
  const body = Array.isArray(ast.body) ? ast.body : [];
  let defaultObj: AstNode | null = null;
  for (const rawStmt of body) {
    const stmt = asNode(rawStmt);
    if (!stmt) continue;
    if (stmt.type === 'ExportNamedDeclaration') {
      const decl = asNode(stmt.declaration);
      if (decl?.type === 'VariableDeclaration' && Array.isArray(decl.declarations)) {
        for (const rawD of decl.declarations) {
          const d = asNode(rawD);
          const id = asNode(d?.id);
          if (id?.type === 'Identifier' && id.name === 'plugin') {
            const init = asNode(d?.init);
            return init?.type === 'ObjectExpression' ? init : null;
          }
        }
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      const decl = asNode(stmt.declaration);
      if (decl?.type === 'ObjectExpression') defaultObj = decl;
    }
  }
  return defaultObj;
}

const EMPTY_PEEK: PluginStaticPeek = {
  id: null,
  name: null,
  version: null,
  apiVersion: null,
  permissions: null,
  parsed: false,
};

/** 静态解析插件源码顶层清单字面量，不执行任何代码，永不抛错。 */
export async function peekPluginSource(source: string): Promise<PluginStaticPeek> {
  let parse: ((input: string, opts: Record<string, unknown>) => AstNode) | null = null;
  try {
    const acorn = await import('acorn');
    parse = acorn.parse as unknown as (input: string, opts: Record<string, unknown>) => AstNode;
  } catch {
    return { ...EMPTY_PEEK };
  }

  let ast: AstNode;
  try {
    ast = parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowHashBang: true,
    });
  } catch {
    return { ...EMPTY_PEEK };
  }

  const obj = findManifestObject(ast);
  if (!obj) return { ...EMPTY_PEEK, parsed: true };

  const props = Array.isArray(obj.properties) ? obj.properties : [];
  let id: string | null = null;
  let name: string | null = null;
  let version: string | null = null;
  let apiVersion: number | null = null;
  let permissions: string[] | 'dynamic' | null = null;

  for (const rawProp of props) {
    const prop = asNode(rawProp);
    if (!prop) continue;
    const key = propKeyName(prop);
    if (!key) continue;
    const val = asNode(prop.value);
    if (!val) continue;

    if (key === 'id' && val.type === 'Literal' && typeof val.value === 'string') {
      id = val.value;
    } else if (key === 'name' && val.type === 'Literal' && typeof val.value === 'string') {
      name = val.value;
    } else if (key === 'version' && val.type === 'Literal' && typeof val.value === 'string') {
      version = val.value;
    } else if (key === 'apiVersion' && val.type === 'Literal' && typeof val.value === 'number') {
      apiVersion = val.value;
    } else if (key === 'permissions') {
      if (val.type === 'ArrayExpression' && Array.isArray(val.elements)) {
        const list: string[] = [];
        let dynamic = false;
        for (const rawEl of val.elements) {
          const el = asNode(rawEl);
          if (el?.type === 'Literal' && typeof el.value === 'string') {
            list.push(el.value);
          } else {
            dynamic = true;
            break;
          }
        }
        permissions = dynamic ? 'dynamic' : list;
      } else {
        permissions = 'dynamic';
      }
    }
  }

  return { id, name, version, apiVersion, permissions, parsed: true };
}
