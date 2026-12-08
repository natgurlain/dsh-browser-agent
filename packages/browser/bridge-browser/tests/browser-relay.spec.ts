import { describe, expect, it, vi } from 'vitest'
import { mountBrowserRelay, type LinkPeerLike, type PluginLinkLike } from '../src/browser-relay.ts'
import { machineOfSession, remoteSessionId } from '../src/protocol.ts'
import type { RelayedCall, RemoteCaller, ToolAnswerFrame } from '../src/server.ts'

type Handler = Parameters<PluginLinkLike['serve']>[1]

/** The plugin on the host and on the user's computer, joined by a link that carries JSON. */
function joined(options: { ports?: number[]; run?: (caller: RemoteCaller, call: { name: string; sessionId: string }, signal: AbortSignal) => Promise<ToolAnswerFrame> } = {}) {
  const handlers: { app?: Handler; host?: Handler } = {}
  const copy = (value: unknown): unknown => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  const peer = (name: string, to: 'app' | 'host'): LinkPeerLike => ({
    name,
    forwardedPorts: () => options.ports ?? [],
    call: async (_channel, params, signal) => copy(await handlers[to]!(copy(params), { peer: to === 'app' ? box : app, signal })),
  })
  const app = peer('app', 'app')
  const box = peer('box', 'host')
  const link = (side: 'app' | 'host'): PluginLinkLike => ({
    side, peers: () => [side === 'host' ? app : box], serve: (_channel, handler) => { handlers[side] = handler; return () => { delete handlers[side] } },
  })
  const server = {
    requestToolFor: vi.fn(options.run ?? (async () => ({ ok: true, result: { text: 'page' } }))),
    userBrowserAround: () => true, notifyTaintCleared: vi.fn(), forgetSession: vi.fn(),
  }
  const requestApproval = vi.fn(async () => 'allowed-once' as const)
  const review = vi.fn(async () => ({ decision: 'allow' as const, reason: 'asked for', code: 'allowed' as const, latencyMs: 1 }))
  const deps = { server: server as never, requestApproval, review }
  mountBrowserRelay(link('app'), deps)
  const { relay } = mountBrowserRelay(link('host'), deps)
  return { relay: relay!, server, requestApproval, review, handlers, app, box }
}

const call = (over: Partial<RelayedCall> = {}): RelayedCall => ({
  name: 'browser_click', args: { index: 1 }, sessionId: 's1', callId: 'c1', timeoutMs: 1_000, program: undefined,
  tainted: false, inheritedExemptReads: false, autoApprove: false, ...over,
})
const signal = new AbortController().signal

describe('the user\'s browser for agents on another machine', () => {
  it('runs a call there as a conversation of that machine, with what the host knows about it', async () => {
    const { relay, server } = joined()
    expect(await relay.status()).toEqual({ connected: true, ports: [] })
    expect(await relay.send(call({ tainted: true, autoApprove: true }), signal)).toEqual({ ok: true, result: { text: 'page' } })
    const [caller, sent] = server.requestToolFor.mock.calls[0] as unknown as [RemoteCaller, { sessionId: string }]
    expect(caller).toMatchObject({ from: 'box', tainted: true, autoApprove: true, inheritedExemptReads: false })
    expect(sent.sessionId).toBe(remoteSessionId('box', 's1'))
    expect(machineOfSession(sent.sessionId)).toBe('box')
    expect(machineOfSession('s1')).toBeUndefined()
  })

  it('puts approvals and reviews to the conversation on the host', async () => {
    const action = { tool: 'browser_click', verb: 'click', targetKind: 'button', reasons: ['submits-form'], tainted: false, untrusted: { name: 'Pay' } }
    const answers: unknown[] = []
    const { relay, requestApproval, review } = joined({ run: async (caller, sent, abort) => {
      answers.push(await caller.requestApproval({ sessionId: sent.sessionId, toolName: sent.name, reason: 'Click Pay?', signal: abort }))
      answers.push(await caller.review(action as never, abort).then((record) => record.decision, (error: Error) => error.message))
      return { ok: true }
    } })
    await relay.send(call(), signal)
    expect(answers[0]).toBe('allowed-once')
    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', callId: 'c1', toolName: 'browser_click', reason: 'Click Pay?' }))
    expect(answers[1]).toBe('allow')
    expect(review).toHaveBeenCalledWith('s1', action, expect.anything())
  })

  it('answers only for calls that are out', async () => {
    const { handlers, box } = joined()
    await expect(handlers.host!({ op: 'approval', id: 'made-up', reason: 'x' }, { peer: box, signal })).rejects.toThrow('no such call')
  })

  it('keeps the user\'s files and local pages out of reach, whatever the host says', async () => {
    const { relay, server } = joined({ ports: [5173] })
    for (const refused of [
      call({ name: 'browser_upload', args: { paths: ['/Users/me/.ssh/id_rsa'] } }),
      call({ name: 'browser_navigate', args: { url: 'http://localhost:3000/' } }),
      call({ name: 'browser_open_tab', args: { url: 'http://127.0.0.1/' } }),
    ]) expect(await relay.send(refused, signal)).toMatchObject({ ok: false, pageFree: true })
    expect(server.requestToolFor).not.toHaveBeenCalled()
    expect((await relay.send(call({ name: 'browser_navigate', args: { url: 'http://localhost:5173/' } }), signal)).ok).toBe(true)
    expect(await relay.opensLocalPort(5173)).toBe(true)
  })

  it('says why a computer does not share its browser', async () => {
    const { relay, handlers } = joined()
    handlers.app = async () => { throw Object.assign(new Error('not shared with box'), { code: 'not-allowed' }) }
    expect(await relay.status()).toEqual({ connected: false, ports: [], refused: 'not shared with box' })
  })

  it('tells the browser when the user cleared the conversation or it is gone', async () => {
    const { relay, server } = joined()
    relay.tell('cleared', 's1')
    relay.tell('forget', 's1')
    await vi.waitFor(() => { expect(server.forgetSession).toHaveBeenCalledWith(remoteSessionId('box', 's1')) })
    expect(server.notifyTaintCleared).toHaveBeenCalledWith(remoteSessionId('box', 's1'))
  })
})
