// Ported from yetone/alma electron/tools/{activeToolSet,ptcExecutorTool}.ts
// at 64c99d641741b7a63a8d87e7e6c600e29f51a1fa. See ../agent-tasks/ALMA-LICENSE.
// The Shell renders read-only OpenUI. Its task launcher is Alma's Task.
export const ALWAYS_ACTIVE_TOOL_KEYS = ['widgetReadme', 'widgetRenderer']
const PTC_TOOL_DENYLIST = new Set(['codemode', ...ALWAYS_ACTIVE_TOOL_KEYS, 'agent_start'])

export function isPtcDenylisted(name) {
  return PTC_TOOL_DENYLIST.has(name)
}

// Each operation can expose its installed read-only result or discovery tool.
const TOOL_COMPANIONS = {
  agent_start: ['agent_status'],
  agent_input: ['agent_status'],
  agent_package_install: ['agent_package_candidate', 'agent_packages_list'],
  agent_mcp_call: ['agent_mcp_tools'],
  intent_save: ['odk_data'],
  coding_task_start: ['coding_task_status'],
  desktop_task_start: ['desktop_task_result'],
}

export function expandActiveToolCompanions(activeToolKeys, availableToolKeys) {
  const expanded = new Set(activeToolKeys)
  for (const [parent, companions] of Object.entries(TOOL_COMPANIONS)) {
    if (!expanded.has(parent)) continue
    for (const companion of companions) {
      if (availableToolKeys.has(companion)) expanded.add(companion)
    }
  }
  return Array.from(expanded)
}
