/**
 * The user's browser for agents on another machine. The agent runs on an SSH
 * host that the user's DSH app reaches through dsh-remote; the browser with
 * the extension is on the user's computer. This plugin runs on both and talks
 * to itself over dsh-remote's link (the DSH service `dshRemoteLink`).
 *
 * - On the host, {@link RelayToUser} sends a conversation's calls out and
 *   answers what the user's computer asks about that conversation while they
 *   run: approvals go through the host's own DSH (which dsh-remote shows in
 *   the app), reviews to the conversation's own model.
 * - On the user's computer, {@link RelayedCalls} runs them in the browser
 *   there. dsh-remote lets a host in only if the user shared the browser with
 *   it (`dsh-remote share-browser <host>`).
 *
 * The host knows the conversation: whether it read untrusted pages and
 * whether the user lets it work without asking. The user's computer trusts it
 * on that, but keeps its own files and its own local pages out of reach.
 *
 * @module
 */

import { randomUUID } from 'node:crypto'
import { isLocalUrl } from './browser-choice.ts'
import type { UserBrowserRelay, UserBrowserStatus } from './browser-router.ts'
import { errorMessage } from './host-api.ts'
import { DEVLOOP_CAPTURE_TOOL, isProgramStepRef, parseReviewAction, remoteSessionId } from './protocol.ts'
import type { ReviewAction } from './protocol.ts'
import type { ReviewRecord } from './auto-review.ts'
import type { BridgeServer, HostApprovalOutcome, HostApprovalRequest, RelayedCall, ToolAnswerFrame } from './server.ts'

/** dsh-remote's service, as far as this plugin uses it. */
export const LINK_SERVICE = 'dshRemoteLink'
const CHANNEL = 'browser'

export interface LinkPeerLike {
  readonly name: string
  forwardedPorts(): number[]
  call(channel: string, params: unknown, signal: AbortSignal): Promise<unknown>
}
export interface PluginLinkLike {
  /** Which machine this is: the one with the app, or a host it connects to. */
  readonly side: 'app' | 'host'
  peers(): LinkPeerLike[]
  serve(channel: string, handler: (params: unknown, context: { peer: LinkPeerLike; signal: AbortSignal }) => Promise<unknown>): () => void
}

/** How long the user's computer is taken at its last word about its browser. */
const STATUS_MS = 3_000
const STATUS_TIMEOUT_MS = 5_000
/** A dev server the agent just started is forwarded within this time (dsh-remote looks every 2 s). */
const PORT_WAIT_MS = 6_000
const PORT_RETRY_MS = 500

const OUTCOMES: ReadonlySet<unknown> = new Set<HostApprovalOutcome>(['allowed-once', 'rejected', 'cancelled', 'unavailable'])

/** Calls that only make sense on the machine the agent runs on, with why. */
const NOT_RELAYED: ReadonlyMap<string, string> = new Map([
  ...['browser_watch', 'browser_watches', 'browser_fanout', 'browser_fleet_release', DEVLOOP_CAPTURE_TOOL]
    .map((name) => [name, `${name} does not work in the user's browser from this machine; it is on another computer.`] as const),
  ['browser_upload', 'The user\'s browser is on another computer and cannot read this machine\'s files. Upload from your own browser (browser_open_tab with browser: "own"), or ask the user to attach the file.'],
])

/** Why a tool cannot be used in the user's browser from another machine. */
export function notRelayed(name: string): string | undefined {
  return NOT_RELAYED.get(name)
}

/** The port a local page is served on. */
export function portOf(url: string): number {
  const { port, protocol } = new URL(url)
  return Number(port === '' ? (protocol === 'https:' ? 443 : 80) : port)
}

const record = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}

export interface RelayToUserDeps {
  link: PluginLinkLike
  requestApproval: (request: HostApprovalRequest) => Promise<HostApprovalOutcome>
  review: (sessionId: string, action: ReviewAction, signal: AbortSignal) => Promise<ReviewRecord>
  now?: () => number
}

/** The host's side. */
export class RelayToUser implements UserBrowserRelay {
  /** Calls out now: only these may ask about their conversation. */
  private readonly calls = new Map<string, RelayedCall>()
  private last: { peer: LinkPeerLike; at: number; status: UserBrowserStatus } | undefined

  constructor(private readonly deps: RelayToUserDeps) {}

  private get now(): number {
    return (this.deps.now ?? Date.now)()
  }

  async status(fresh = false): Promise<UserBrowserStatus> {
    const peer = this.deps.link.peers()[0]
    if (peer === undefined) return { connected: false, ports: [] }
    if (!fresh && this.last?.peer === peer && this.now - this.last.at < STATUS_MS) return this.last.status
    let status: UserBrowserStatus
    try {
      const answer = record(await peer.call(CHANNEL, { op: 'status' }, AbortSignal.timeout(STATUS_TIMEOUT_MS)))
      status = { connected: answer.connected === true, ports: Array.isArray(answer.ports) ? answer.ports.filter((port): port is number => typeof port === 'number') : [] }
    } catch (error) {
      status = { connected: false, ports: [], ...((error as { code?: unknown }).code === 'not-allowed' ? { refused: errorMessage(error) } : {}) }
    }
    this.last = { peer, at: this.now, status }
    return status
  }

  async opensLocalPort(port: number): Promise<boolean> {
    const until = this.now + PORT_WAIT_MS
    for (;;) {
      if ((await this.status(true)).ports.includes(port)) return true
      if (this.now >= until) return false
      await new Promise((resolve) => { setTimeout(resolve, PORT_RETRY_MS) })
    }
  }

  async send(call: RelayedCall, signal: AbortSignal): Promise<ToolAnswerFrame> {
    const peer = this.deps.link.peers()[0]
    if (peer === undefined) throw new Error('The user\'s computer is not connected.')
    const id = randomUUID()
    this.calls.set(id, call)
    try {
      const answer = record(await peer.call(CHANNEL, { op: 'call', id, call }, signal))
      if (typeof answer.ok !== 'boolean') throw new Error('The user\'s computer sent no usable answer.')
      return answer as unknown as ToolAnswerFrame
    } finally {
      this.calls.delete(id)
    }
  }

  /** The user cleared the conversation, or it is gone: the browser there must not go by what it remembers. */
  tell(op: 'cleared' | 'forget', sessionId: string): void {
    for (const peer of this.deps.link.peers()) void peer.call(CHANNEL, { op, sessionId }, AbortSignal.timeout(STATUS_TIMEOUT_MS)).catch(() => undefined)
  }

  /** A question from the user's computer about a call that is out. */
  async answer(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { op, id, reason, action } = record(params)
    const call = typeof id === 'string' ? this.calls.get(id) : undefined
    if (call === undefined) throw new Error('no such call')
    if (op === 'approval') {
      if (typeof reason !== 'string' || reason.trim() === '') throw new Error('an approval needs a reason')
      return this.deps.requestApproval({
        sessionId: call.sessionId, toolName: call.name, reason, signal, ...(call.callId === undefined ? {} : { callId: call.callId }),
      })
    }
    if (op === 'review') {
      const parsed = parseReviewAction(action)
      if (parsed === undefined || parsed.tool !== call.name) throw new Error('not an action of this call')
      return this.deps.review(call.sessionId, parsed, signal)
    }
    throw new Error(`unknown request ${String(op)}`)
  }
}

export interface RelayedCallsDeps {
  server: Pick<BridgeServer, 'requestToolFor' | 'userBrowserAround' | 'notifyTaintCleared' | 'forgetSession'>
}

/** The user's computer's side. */
export class RelayedCalls {
  constructor(private readonly deps: RelayedCallsDeps) {}

  async answer(params: unknown, { peer, signal }: { peer: LinkPeerLike; signal: AbortSignal }): Promise<unknown> {
    const { op, id, call: rawCall, sessionId } = record(params)
    const { server } = this.deps
    switch (op) {
      case 'status':
        return { connected: server.userBrowserAround(), ports: peer.forwardedPorts() }
      case 'cleared':
        if (typeof sessionId === 'string') server.notifyTaintCleared(remoteSessionId(peer.name, sessionId))
        return null
      case 'forget':
        if (typeof sessionId === 'string') server.forgetSession(remoteSessionId(peer.name, sessionId))
        return null
      case 'call':
        if (typeof id !== 'string') throw new Error('a call needs an id')
        return this.run(id, record(rawCall), peer, signal)
      default:
        throw new Error(`unknown request ${String(op)}`)
    }
  }

  private async run(id: string, call: Record<string, unknown>, peer: LinkPeerLike, signal: AbortSignal): Promise<ToolAnswerFrame> {
    const { name, args, sessionId, callId, timeoutMs, program } = call
    if (typeof name !== 'string' || typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 128
      || typeof args !== 'object' || args === null || Array.isArray(args)
      || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('not a usable call')
    // Checked on the host too, for a better answer there; this computer does not rely on that.
    const refused = notRelayed(name) ?? this.refusedAddress(args as Record<string, unknown>, peer)
    if (refused !== undefined) return { ok: false, pageFree: true, error: { code: 'action-failed', message: refused } }
    return this.deps.server.requestToolFor({
      from: peer.name,
      tainted: call.tainted === true,
      inheritedExemptReads: call.inheritedExemptReads === true,
      autoApprove: call.autoApprove === true,
      requestApproval: async (request) => {
        const outcome = await peer.call(CHANNEL, { op: 'approval', id, reason: request.reason }, request.signal)
        return OUTCOMES.has(outcome) ? outcome as HostApprovalOutcome : 'unavailable'
      },
      review: async (action, reviewSignal) => {
        const answer = record(await peer.call(CHANNEL, { op: 'review', id, action }, reviewSignal))
        if ((answer.decision !== 'allow' && answer.decision !== 'deny') || typeof answer.reason !== 'string' || typeof answer.code !== 'string') throw new Error('the reviewer gave no usable answer')
        return answer as unknown as ReviewRecord
      },
    }, {
      name,
      args: args as Record<string, unknown>,
      sessionId: remoteSessionId(peer.name, sessionId),
      callId: typeof callId === 'string' ? callId : undefined,
      timeoutMs: Math.min(timeoutMs, 10 * 60_000),
      program: isProgramStepRef(program) ? program : undefined,
    }, signal)
  }

  /** A local page that is this computer's own, not the host's. */
  private refusedAddress(args: Record<string, unknown>, peer: LinkPeerLike): string | undefined {
    if (!isLocalUrl(args.url) || peer.forwardedPorts().includes(portOf(args.url as string))) return undefined
    return `${new URL(args.url as string).host} is not a page of ${peer.name} on the user's computer.`
  }
}

/**
 * Connect this plugin to the same plugin at the other end.
 * @returns the way to the user's browser (on a host only), and what ends it.
 */
export function mountBrowserRelay(link: PluginLinkLike, deps: Omit<RelayToUserDeps, 'link'> & RelayedCallsDeps): { relay: RelayToUser | undefined; dispose: () => void } {
  if (link.side === 'host') {
    const relay = new RelayToUser({ ...deps, link })
    return { relay, dispose: link.serve(CHANNEL, (params, { signal }) => relay.answer(params, signal)) }
  }
  const calls = new RelayedCalls(deps)
  return { relay: undefined, dispose: link.serve(CHANNEL, (params, context) => calls.answer(params, context)) }
}
