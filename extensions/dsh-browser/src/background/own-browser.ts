/**
 * The agent's own browser: a Chromium the DSH plugin starts for a
 * conversation, with this extension inside and nobody looking at it (bridge
 * `own-browser.ts`). The plugin puts what this build needs to know into the
 * manifest of the copy it loads; an ordinary install has no such entry.
 *
 * In it the extension dials the bridge that started it and nothing else,
 * stays connected as long as the browser runs, and lets the agent act on
 * pages served from its own machine without a card: the profile is empty, so
 * there is no login of the user's to act with. Everywhere else the ordinary
 * rules hold, and cards go to DSH, since no side panel is open.
 *
 * @module
 */

import { isLoopbackPageOrigin } from '@natgurlain/dsh-browser-agent/src/protocol.ts'

/** Manifest key the plugin adds to the copy it loads (mirrors the bridge's `OWN_BROWSER_MANIFEST_KEY`). */
export const OWN_BROWSER_MANIFEST_KEY = 'dsh_own_browser'

export interface OwnBrowserConfig {
  /** WebSocket address of the bridge that started this browser. */
  bridgeUrl: string
  /** The client identity the bridge expects from it. */
  clientId: string
}

/** The configuration of the agent's own browser, or undefined in a browser of the user's. */
export function ownBrowserConfig(manifest: unknown): OwnBrowserConfig | undefined {
  const entry = (manifest as Record<string, unknown> | null | undefined)?.[OWN_BROWSER_MANIFEST_KEY]
  if (typeof entry !== 'object' || entry === null) return undefined
  const { bridgeUrl, clientId } = entry as Record<string, unknown>
  if (typeof bridgeUrl !== 'string' || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\//u.test(bridgeUrl)) return undefined
  if (typeof clientId !== 'string' || !/^own-[A-Za-z0-9_-]{8,60}$/u.test(clientId)) return undefined
  return { bridgeUrl, clientId }
}

/** Settings that differ in the agent's own browser. */
export function ownBrowserSettings<T extends object>(settings: T, own: OwnBrowserConfig): T {
  return {
    ...settings,
    bridgeUrl: own.bridgeUrl,
    token: '',
    sharePageContent: 'auto',
    showAgentOverlay: false,
    approvalNotifications: false,
  }
}

/** Tab management: every tab in this browser was opened by the agent. */
const OWN_TAB_ACTIONS: ReadonlySet<string> = new Set(['browser_list_tabs', 'browser_follow_tab', 'browser_close_tab'])

/** Whether a card is needless in the agent's own browser: its own tabs, or pages its own machine serves. */
export function needsNoCard(prompt: { action: string; forced?: boolean; perCallOnly?: boolean; permission?: unknown; urlRisk?: boolean; origins: readonly string[] }): boolean {
  if (prompt.forced !== true && OWN_TAB_ACTIONS.has(prompt.action)) return true
  return prompt.forced !== true && prompt.perCallOnly !== true && prompt.permission === undefined && prompt.urlRisk !== true
    && prompt.origins.length > 0 && prompt.origins.every((origin) => isLoopbackPageOrigin(origin))
}
