/**
 * Sends each call of a conversation to the right browser: puts the agent's
 * choice (browser-choice.ts), the browsers it can have (own-browser.ts) and
 * the user's browser on another computer (browser-relay.ts) together for the
 * bridge server.
 *
 * @module
 */

import { BrowserChoices, CHOOSING_TOOLS, isLocalUrl } from './browser-choice.ts'
import { notRelayed, portOf } from './browser-relay.ts'
import { OwnBrowserError, type OwnBrowsers } from './own-browser.ts'
import type { BridgeServerDeps, CallRoute, RelayedCall, ToolAnswerFrame } from './server.ts'

/** Tools that open a page, so they may start the agent's own browser. */
const OPENING_TOOLS: ReadonlySet<string> = new Set(['browser_open_tab', 'browser_navigate', 'browser_fanout'])

/** The user's browser on the computer that reached this host through dsh-remote. */
export interface UserBrowserRelay {
  status(): Promise<UserBrowserStatus>
  /** Whether a page this machine serves on the port opens under the same address there (a new one after a moment). */
  opensLocalPort(port: number): Promise<boolean>
  send(call: RelayedCall, signal: AbortSignal): Promise<ToolAnswerFrame>
}

export interface UserBrowserStatus {
  /** That computer is connected, shares its browser, and the browser runs. */
  connected: boolean
  /** Why it does not share its browser, when that is the reason. */
  refused?: string
  /** This machine's ports that open there under the same number. */
  ports: number[]
}

export interface BrowserRouterDeps {
  own: OwnBrowsers
  relay: () => UserBrowserRelay | undefined
  parentOf: (sessionId: string) => string | undefined
}

/** Longest parent chain followed. */
const MAX_DEPTH = 32

export class BrowserRouter {
  readonly choices = new BrowserChoices()

  constructor(private readonly deps: BrowserRouterDeps) {}

  /** The session and its parents, nearest first. */
  private lineage(sessionId: string): string[] {
    const chain: string[] = []
    for (let current: string | undefined = sessionId; current !== undefined && !chain.includes(current) && chain.length < MAX_DEPTH;) {
      chain.push(current)
      current = this.deps.parentOf(current)
    }
    return chain
  }

  /** The topmost session: subagents share its browser. */
  conversation(sessionId: string): string {
    return this.lineage(sessionId).at(-1) ?? sessionId
  }

  readonly route: NonNullable<BridgeServerDeps['routeCall']> = async ({ name, args, sessionId, boundToUser, userConnected }): Promise<CallRoute> => {
    const relay = this.deps.relay()
    const there = userConnected ? undefined : await relay?.status()
    const relayed = there?.connected === true
    const problem = await this.deps.own.unavailable()
    const decided = this.choices.decide({
      name, args, lineage: this.lineage(sessionId), boundToUser,
      userReachable: userConnected || relayed, ownAvailable: problem === undefined,
    })
    if (decided.browser === 'own') return this.toOwn(name, sessionId, decided.args)
    if (!relayed) {
      if (!userConnected && problem === undefined && !boundToUser) {
        throw new Error(`The user\'s browser is not connected${there?.refused === undefined ? '' : `: ${there.refused}`}. Open the page in your own browser instead: browser_open_tab with browser: "own". `
          + 'If the page needs the user\'s login, ask them to open Chrome with the DSH extension.')
      }
      return { to: 'user', args: decided.args }
    }
    const unsupported = notRelayed(name)
    if (unsupported !== undefined) throw new Error(unsupported)
    if (CHOOSING_TOOLS.has(name) && isLocalUrl(decided.args.url)) {
      const url = new URL(decided.args.url as string)
      if (!await relay!.opensLocalPort(portOf(url.href))) {
        throw new Error(`${url.host} is a page on this machine, and the user's browser is on another computer. `
          + 'Open it in your own browser: browser_open_tab with browser: "own".')
      }
    }
    return { to: 'relay', args: decided.args, send: (call, signal) => relay!.send(call, signal) }
  }

  private async toOwn(name: string, sessionId: string, args: Record<string, unknown>): Promise<CallRoute> {
    const { own } = this.deps
    const conversation = this.conversation(sessionId)
    const running = own.has(conversation)
    if (!running && !OPENING_TOOLS.has(name)) {
      throw new OwnBrowserError('Your browser is not running (it closes when it has not been used for a while). Open a page with browser_open_tab first.')
    }
    const clientId = await own.open(conversation)
    return {
      to: 'own', args, clientId, done: own.use(conversation),
      ...(running ? {} : { note: 'This is your own browser: it runs on your machine, has no logins, and the user does not see it. Use browser_screenshot to look at the page.' }),
    }
  }
}
