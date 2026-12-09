/**
 * The agent's own browser for real: a Chrome on this machine, the built
 * extension, the bridge server. Runs with DSH_OWN_BROWSER_E2E=1 after
 * `pnpm build` at the repository root.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BrowserRouter } from '../src/browser-router.ts'
import { OwnBrowsers } from '../src/own-browser.ts'
import { BRIDGE_CONFIG_PATH, BRIDGE_PATH, bridgeConfigPayload, DEVTOOLS_CAPS_VERSION } from '../src/protocol.ts'
import { BridgeServer, type HostApprovalOutcome, type HostApprovalRequest } from '../src/server.ts'
import { parseProgram, runProgram } from '../src/run-program.ts'
import { SessionTaintRegistry } from '../src/session-taint.ts'

const enabled = process.env.DSH_OWN_BROWSER_E2E === '1'
const TOKEN = 'a3f1c9e87b5d2046fe1a9c3b7d5e8f20a3f1c9e87b5d2046fe1a9c3b7d5e8f21'
const PAGE = `<!doctype html><title>Voxels</title><h1>Local page</h1><button onclick="this.textContent='pressed'">Press me</button><p id=fps></p>
<canvas id=c width=300 height=200></canvas><script>let n=0;const g=document.getElementById('c').getContext('webgl');g.clearColor(0,1,0,1);
const f=()=>{n++;g.clear(g.COLOR_BUFFER_BIT);document.getElementById('fps').textContent='frames '+(n>30?'many':'few');requestAnimationFrame(f)};f()</script>`

describe.skipIf(!enabled)('the agent\'s own browser, for real', { timeout: 60_000 }, () => {
  let http: Server
  let pages: Server
  let root: string
  let server: BridgeServer
  let own: OwnBrowsers
  let router: BrowserRouter
  const taint = new SessionTaintRegistry()
  const asked: HostApprovalRequest[] = []
  let answer: HostApprovalOutcome = 'unavailable'
  let auto = false
  let page = ''
  let calls = 0
  const call = (name: string, args: Record<string, unknown>, sessionId = 'session-a'): Promise<{ text: string; data?: string }> =>
    server.requestTool(name, args, new AbortController().signal, 30_000, sessionId, `call-${String(++calls)}`) as Promise<{ text: string }>

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'own-browser-'))
    http = createServer((req, res) => {
      if (req.url !== BRIDGE_CONFIG_PATH) res.writeHead(404).end()
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(bridgeConfigPayload((http.address() as AddressInfo).port, { pid: 1, startedAt: '' })))
    })
    pages = createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE) })
    await Promise.all([http, pages].map(each => new Promise<void>(resolve => { each.listen(0, '127.0.0.1', resolve) })))
    const port = (http.address() as AddressInfo).port
    page = `http://localhost:${String((pages.address() as AddressInfo).port)}/`
    own = new OwnBrowsers({
      settings: { enabled: true, executable: process.env.DSH_OWN_BROWSER ?? '', max: 2, idleMinutes: 15 },
      root, extensionDir: async () => fileURLToPath(new URL('../extension/', import.meta.url)),
      onLoopback: () => true, bridgeUrl: () => `ws://127.0.0.1:${String(port)}${BRIDGE_PATH}`,
      token: () => TOKEN, connected: id => server.clientConnected(id), log: () => {},
    })
    router = new BrowserRouter({ own, relay: () => undefined, parentOf: id => id === 'child' ? 'session-a' : undefined })
    server = new BridgeServer({
      token: TOKEN,
      api: { call: async () => ({ ok: false, error: { code: 'none', message: 'none' } }), respond: async () => undefined, events: async function* (signal: AbortSignal) { await new Promise(resolve => { signal.addEventListener('abort', resolve) }) } } as never,
      toolTimeoutMs: 30_000,
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60, devTools: { version: DEVTOOLS_CAPS_VERSION }, taintExemptions: { local: true, trusted: true } } as never,
      injectBrowserSnapshot: () => {}, purgeSession: async () => {}, sessionLineage: taint,
      requestHostApproval: async (request) => { asked.push(request); return answer },
      routeCall: router.route, autoApprove: () => auto, ownBrowsers: () => true,
    })
    http.on('upgrade', (req, socket, head) => { server.handleUpgrade(req, socket, head) })
  })
  afterAll(async () => {
    await own?.stop()
    await server?.close()
    http?.close()
    pages?.close()
    if (root !== undefined) {
      expect(await readdir(root)).toEqual([])
      await rm(root, { recursive: true, force: true })
    }
  })

  it('opens, reads, clicks and screenshots a localhost page without a card', async () => {
    const opened = await call('browser_open_tab', { url: page })
    expect(opened.text).toContain('your own browser')
    await call('browser_wait', { ms: 800 })
    const snapshot = await call('browser_snapshot', {})
    expect(snapshot.text).toContain('Press me')
    expect(snapshot.text).toContain('frames many')
    const index = Number(/\[(\d+)\][^\n]*Press me/u.exec(snapshot.text)?.[1])
    await call('browser_click', { index })
    expect((await call('browser_snapshot', {})).text).toContain('pressed')
    const shot = await call('browser_screenshot', {}) as unknown as Record<string, unknown>
    expect(JSON.stringify(shot).length).toBeGreaterThan(5_000)
    expect(asked).toEqual([])
    expect(taint.isTainted('session-a')).toBe(false)
  })

  it('a program and the full tab list on the conversation\'s own page keep it clean', async () => {
    // Every program used to leave its tool call unvouched (the extension's approval answer did
    // not say it was fixed text), so the bridge tainted the conversation, every agent above it,
    // and every subagent spawned after; the full tab list tainted on the browser's empty tab.
    const shot = await call('browser_snapshot', {})
    const index = Number(/\[(\d+)\][^\n]*Press me/u.exec(shot.text)?.[1])
    const signal = new AbortController().signal
    const outcome = await runProgram(server, parseProgram([{ tool: 'browser_click', args: { index } }, { tool: 'browser_type', args: { index, text: 'x' } }]), { signal, sessionId: 'session-a', toolCallId: 'run-1' }, { toolTimeoutMs: 30_000 })
    expect(outcome.stop).toBe('error')
    expect(taint.takeExempt('session-a', 'run-1')).toBe(true)
    await call('browser_list_tabs', { details: true })
    await call('browser_console_eval', { expression: '1 + 1' })
    expect(asked).toEqual([])
  })

  it('gives another conversation its own browser, and a subagent its parent\'s', async () => {
    await call('browser_open_tab', { url: page, browser: 'own' }, 'session-b')
    const other = await call('browser_list_tabs', { details: true, browser: 'own' }, 'session-b')
    expect((other.text.match(/"tabId"/gu) ?? []).length).toBeLessThanOrEqual(2)
    const child = await call('browser_list_tabs', { details: true }, 'child')
    expect(child.text).toContain('Voxels')
    await expect(call('browser_open_tab', { url: page, browser: 'own' }, 'session-c')).rejects.toThrow(/limit/u)
  })

  it('asks in DSH for a page elsewhere, and follows the user\'s preset there', async () => {
    const elsewhere = 'https://example.com/'
    await expect(call('browser_open_tab', { url: elsewhere })).rejects.toThrow(/No browser side panel was available/u)
    expect(asked.at(-1)?.reason).toContain('example.com')
    answer = 'allowed-once'
    await call('browser_open_tab', { url: elsewhere })
    const before = asked.length
    auto = true
    await call('browser_open_tab', { url: elsewhere })
    expect((await call('browser_snapshot', {})).text).toContain('Example Domain')
    expect(asked.length).toBe(before)
  })

  it('says so when the browser is gone', async () => {
    await own.close('session-a')
    await expect(call('browser_snapshot', {})).rejects.toThrow(/not running/u)
    expect((await call('browser_open_tab', { url: page })).text).toContain('your own browser')
  })
})
