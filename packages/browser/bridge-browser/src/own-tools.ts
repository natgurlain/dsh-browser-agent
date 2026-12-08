/**
 * The tools this plugin has registered right now, by name.
 *
 * `ctx.tools` cannot answer that: it returns the entries of the selected root
 * registry, and under DSH's default code-running root that is `run_code`
 * alone, with every browser tool callable only from programs. The MCP
 * endpoint, the browser subagent's allow-list and the fleet's allow-lists need
 * the plugin's own definitions whatever the root, so every registration goes
 * through {@link registerOwnTool}.
 *
 * @module
 */

import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** One record per app (Cordis root), shared with the preset row loaded by URL. */
const records = new WeakMap<object, Map<string, ToolDefinition>>()

function recordOf(ctx: Context): Map<string, ToolDefinition> {
  const key = (ctx as unknown as Record<symbol, object | undefined>)[Context.root] ?? ctx
  let record = records.get(key)
  if (record === undefined) records.set(key, record = new Map())
  return record
}

/**
 * Register a tool on `ctx.tools` and record it.
 * @param ctx - the registering context.
 * @param tool - the definition.
 * @returns the disposer of both.
 */
export function registerOwnTool(ctx: Context, tool: ToolDefinition): () => void {
  const record = recordOf(ctx)
  const previous = record.get(tool.name)
  // Recorded first: `register` emits `tools/change`, whose listeners read the record.
  record.set(tool.name, tool)
  let unregister: () => void
  try {
    unregister = ctx.tools.register(tool)
  } catch (error: unknown) {
    if (previous === undefined) record.delete(tool.name)
    else record.set(tool.name, previous)
    throw error
  }
  return () => {
    if (record.get(tool.name) === tool) record.delete(tool.name)
    unregister()
  }
}

/**
 * The plugin's currently registered tools.
 * @param ctx - any context of the app.
 */
export function ownTools(ctx: Context): ReadonlyMap<string, ToolDefinition> {
  return recordOf(ctx)
}
