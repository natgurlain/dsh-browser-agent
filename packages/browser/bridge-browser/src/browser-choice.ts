/**
 * Which browser a conversation's calls go to: the agent's own (own-browser.ts)
 * or the user's (their Chrome with the extension, here or on the computer
 * that reached this host through dsh-remote).
 *
 * The agent says so when it opens a page (`browser: "own" | "user"`), and the
 * conversation stays there until it says otherwise. A conversation is never
 * moved from one browser to the other on its own: the two hold different
 * pages and different logins.
 *
 * @module
 */

import { DEVLOOP_CAPTURE_TOOL, isLoopbackPageOrigin } from './protocol.ts'

export type BrowserKind = 'own' | 'user'

/** Tools whose `browser` argument says where the conversation continues. */
export const CHOOSING_TOOLS: ReadonlySet<string> = new Set(['browser_open_tab', 'browser_navigate', 'browser_list_tabs'])

/** Tools that make sense in the user's browser only. */
const USER_ONLY_TOOLS: ReadonlySet<string> = new Set(['browser_watch', 'browser_watches', DEVLOOP_CAPTURE_TOOL])

export interface ChoiceInput {
  name: string
  args: Record<string, unknown>
  /** The session, then its parents: a subagent starts out where its parent works. */
  lineage: readonly string[]
  /** The conversation already works in a browser of the user's (a side panel conversation, or one it used before). */
  boundToUser: boolean
  /** A browser of the user's can be reached now. */
  userReachable: boolean
  /** A browser of the agent's own can be started here. */
  ownAvailable: boolean
}

/** Where each conversation works. */
export class BrowserChoices {
  private readonly chosen = new Map<string, BrowserKind>()

  /** Where the session works by its own or its nearest parent's choice, if there was one. */
  of(lineage: readonly string[]): BrowserKind | undefined {
    for (const session of lineage) {
      const browser = this.chosen.get(session)
      if (browser !== undefined) return browser
    }
    return undefined
  }

  forget(sessionId: string): void {
    this.chosen.delete(sessionId)
  }

  /**
   * Decide one call and remember where it leaves the conversation.
   * @returns the browser, and the arguments without the `browser` option (the extension does not know it).
   */
  decide(input: ChoiceInput): { browser: BrowserKind; args: Record<string, unknown> } {
    const { browser: asked, ...args } = input.args
    if (!CHOOSING_TOOLS.has(input.name)) return { browser: this.current(input), args: input.args }
    const browser = asked === 'own' || asked === 'user' ? asked : this.opening(input)
    const session = input.lineage[0]
    if (session !== undefined) this.chosen.set(session, browser)
    return { browser, args }
  }

  /** Where a page goes that was opened without saying where. */
  private opening(input: ChoiceInput): BrowserKind {
    const settled = this.of(input.lineage)
    if (settled !== undefined) return settled
    if (input.boundToUser) return 'user'
    if (input.name === 'browser_list_tabs') return this.current(input)
    if (!input.ownAvailable) return 'user'
    // The agent's dev server lives on its own machine; other sites may need the user's login.
    return isLocalUrl(input.args.url) || !input.userReachable ? 'own' : 'user'
  }

  private current(input: ChoiceInput): BrowserKind {
    if (USER_ONLY_TOOLS.has(input.name)) return 'user'
    const settled = this.of(input.lineage)
    if (settled !== undefined) return settled
    return input.boundToUser || input.userReachable || !input.ownAvailable ? 'user' : 'own'
  }
}

/** Whether a URL names a page on the machine the browser runs on. */
export function isLocalUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false
  try {
    return isLoopbackPageOrigin(new URL(url).origin)
  } catch {
    return false
  }
}
