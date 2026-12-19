/**
 * toolsets.d.mts — `toolsets.mjs` 的类型声明（同 `tools.d.mts` 的理由：
 * 网关是纯 ESM，测试从 TS import 它时拿不到类型）。
 */

export interface ToolsetDef {
  label: string;
  /** 归属判据：工具名前缀；`null` = 兜底组（其余全归它）。 */
  prefix: string | null;
}

export declare const TOOLSETS: Record<string, ToolsetDef>;
export declare const TOOLSET_NAMES: string[];
export declare const META_TOOL_NAMES: string[];
export declare function toolsetOf(toolName: string): string;
export declare function toolsetsForProfile(profile?: string): string[];
export declare function toolsInToolset(name: string, profile?: string): string[];
export declare function parseToolsetSpec(
  raw: string | undefined,
  profile?: string,
): {
  active: string[];
  unknown: string[];
};
export declare function advertisedNames(active: Iterable<string>, profile?: string): Set<string>;
