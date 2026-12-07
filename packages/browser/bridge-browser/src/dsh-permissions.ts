/**
 * What the user chose in DSH's permission menu, as the browser needs it: a
 * conversation set to work without asking does so in the browser too.
 *
 * That is DSH's Auto preset (a reviewer decides), and a preset that switches
 * both the sandbox and the questions off (Full access). The browser then has
 * Auto approve on for that conversation: ordinary steps run, and consequential
 * ones go to the reviewer first (docs/auto-approve-design.md). The switch in
 * the side panel and a managed policy still win over it.
 *
 * "Never ask" alone is not such a choice: DSH gives it to every delegated
 * subagent, whatever its parent's user picked.
 *
 * @module
 */

/** The parts of DSH's permission-presets service this reads. */
export interface PermissionPresetsLike {
  current?: (session: never) => unknown
  resolve?: (name: string) => unknown
}

/** DSH's reserved name of the reviewer-backed preset. */
const AUTO_PRESET = 'auto'

/**
 * Whether the user set this conversation to work without asking.
 * @param presets - DSH's permission-presets service, when the host has it.
 * @param session - the conversation's session (the topmost one for a subagent).
 */
export function worksWithoutAsking(presets: PermissionPresetsLike | undefined, session: unknown): boolean {
  if (session === undefined || typeof presets?.current !== 'function') return false
  try {
    const name = presets.current(session as never)
    if (name === AUTO_PRESET) return true
    if (typeof name !== 'string' || typeof presets.resolve !== 'function') return false
    const spec = presets.resolve(name) as { sandbox?: unknown; approval?: unknown } | null
    return spec?.sandbox === 'danger-full-access' && spec.approval === 'never'
  } catch {
    // `custom`, or a preset that is no longer there.
    return false
  }
}
