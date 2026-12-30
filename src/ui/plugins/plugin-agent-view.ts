/**
 * plugin-agent-view.ts — `LoadedPlugin` → `AgentLoadedPlugin` 的**形状翻译**。
 */

import { resolveLabel } from '../../i18n/label';
import { tr } from '../../i18n/index.svelte';
import type { LoadedPlugin } from '../../plugins/host';
import type { PluginActionParam } from '../../plugins/api-types';
import type {
  AgentLoadedPlugin,
  AgentPluginActionParamView,
  AgentPluginActionView,
  AgentPluginExporterView,
  AgentPluginImporterView,
  AgentPluginPanelView,
} from '../../agent/types';

function paramView(p: PluginActionParam): AgentPluginActionParamView {
  return {
    key: p.key,
    label: resolveLabel(p.labelKey, tr),
    type: p.type,
    defaultValue: p.defaultValue,
    ...(p.min === undefined ? {} : { min: p.min }),
    ...(p.max === undefined ? {} : { max: p.max }),
    ...(p.options
      ? { options: p.options.map((o) => ({ value: o.value, label: resolveLabel(o.labelKey, tr) })) }
      : {}),
    ...(p.kind === undefined ? {} : { kind: p.kind }),
    ...(p.sourceType === undefined ? {} : { sourceType: p.sourceType }),
    ...(p.required === undefined ? {} : { required: p.required }),
  };
}

function panelView(panel: LoadedPlugin['panels'][number]): AgentPluginPanelView {
  return {
    id: panel.id,
    name: resolveLabel(panel.name, tr),
    icon: panel.icon,
    kind: panel.kind,
    side: panel.side,
  };
}

function actionView(action: LoadedPlugin['actions'][number]): AgentPluginActionView {
  return {
    id: action.id,
    name: resolveLabel(action.name, tr),
    desc: action.desc ? resolveLabel(action.desc, tr) : null,
    params: action.params.map(paramView),
  };
}

function exporterView(exp: LoadedPlugin['exporters'][number]): AgentPluginExporterView {
  return {
    id: exp.id,
    name: resolveLabel(exp.name, tr),
    desc: exp.desc ? resolveLabel(exp.desc, tr) : null,
    extensions: [...exp.extensions],
    outputModes: [...exp.outputModes],
    hasPreflight: typeof exp.preflight === 'function',
    params: exp.params.map(paramView),
  };
}

function importerView(imp: LoadedPlugin['importers'][number]): AgentPluginImporterView {
  return {
    id: imp.id,
    name: resolveLabel(imp.name, tr),
    desc: imp.desc ? resolveLabel(imp.desc, tr) : null,
    extensions: [...imp.extensions],
    params: imp.params.map(paramView),
    ...(imp.targetProject === true ? { targetProject: true } : {}),
  };
}

export function agentPluginView(p: LoadedPlugin): AgentLoadedPlugin {
  return {
    id: p.id,
    scope: p.scope,
    apiVersion: p.apiVersion,
    permissions: [...p.permissions],
    name: p.name,
    author: p.author,
    version: p.version,
    license: p.license,
    fileName: p.fileName,
    enabled: p.enabled,
    status: p.status,
    effectCount: p.effectCount,
    generatorCount: p.generatorCount,
    hookCount: p.hookCount,
    three: p.three.map((t) => ({
      name: t.name,
      label: resolveLabel(t.label, tr),
      desc: t.desc ? resolveLabel(t.desc, tr) : null,
    })),
    panels: p.panels.map(panelView),
    actions: p.actions.map(actionView),
    exporters: p.exporters.map(exporterView),
    importers: p.importers.map(importerView),
    activated: p.activated,
    issues: p.issues.map((i) => ({ code: i.code, path: i.path, detail: i.detail })),
    verified: p.verified,
    failure: p.failure,
  };
}
