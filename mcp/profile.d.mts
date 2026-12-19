/**
 * profile.d.mts — `profile.mjs` 的类型声明（同 `tools.d.mts` 的理由）。
 */

export declare const PROFILE_IDS: readonly string[];
export declare const ALL_TOOLSETS: readonly string[];
export declare const MINIMAL_TOOLSETS: readonly string[];
export declare const ALL_ADD_CLIP_KINDS: readonly string[];
export declare const MINIMAL_ADD_CLIP_KINDS: readonly string[];
export declare function isProfileId(value: unknown): value is 'full' | 'minimal';
export declare function parseProfile(raw: unknown): 'full' | 'minimal';
export declare function bareToolName(name: string): string;
export declare function allowedToolsetsForProfile(profile?: string): readonly string[];
export declare function toolsetAllowedInProfile(id: string, profile?: string): boolean;
export declare function toolAllowedInProfile(name: string, profile?: string): boolean;
export declare function addClipKindsForProfile(profile?: string): readonly string[];
export declare function addClipKindAllowed(kind: string, profile?: string): boolean;
export declare function profileFilterNames(names: Iterable<string>, profile?: string): Set<string>;
export declare function pluginBlockViolation(
  blocks: { generators?: boolean; typography?: boolean } | undefined,
  profile?: string,
): { generators: boolean; typography: boolean } | null;
