/**
 * A visible Chrome behind other windows (macOS): the extension makes the page
 * draw again for the agent. Runs with DSH_COVERED_E2E=1 and DSH_COVERED_APP
 * (a "Google Chrome for Testing.app" path) after `pnpm build`. A small grey
 * window covers the browser while it runs.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { BrowserRouter } from '../src/browser-router.ts'
import { OwnBrowsers } from '../src/own-browser.ts'
import { BRIDGE_CONFIG_PATH, BRIDGE_PATH, bridgeConfigPayload } from '../src/protocol.ts'
import { BridgeServer } from '../src/server.ts'

const TOKEN = 'a3f1c9e87b5d2046fe1a9c3b7d5e8f20a3f1c9e87b5d2046fe1a9c3b7d5e8f21'
const PAGE = `<!doctype html><title>Drawing</title><h1>Drawing</h1><script>let n=0;const f=()=>{n++;requestAnimationFrame(f)};f();
setInterval(()=>{fetch('/fps?tab='+location.hash.slice(1)+'&n='+n);n=0},1000)</script>`
const pause = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })
const listen = (server: Server): Promise<number> => new Promise(resolve => { server.listen(0, '127.0.0.1', () => { resolve((server.address() as AddressInfo).port) }) })

it.skipIf(process.env.DSH_COVERED_E2E !== '1')('draws and screenshots a covered window and a background tab', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'covered-'))
  const fps: { tab: string; n: number }[] = []
  const pages = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/fps') fps.push({ tab: url.searchParams.get('tab') ?? '', n: Number(url.searchParams.get('n')) })
    res.writeHead(200, { 'content-type': 'text/html' }).end(url.pathname === '/' ? PAGE : '')
  })
  const page = `http://localhost:${String(await listen(pages))}/`
  let port = 0
  const http = createServer((req, res) => {
    if (req.url === BRIDGE_CONFIG_PATH) res.end(JSON.stringify(bridgeConfigPayload(port, { pid: 1, startedAt: '' })))
    else res.writeHead(404).end()
  })
  port = await listen(http)
  let server!: BridgeServer
  const own = new OwnBrowsers({
    settings: { enabled: true, executable: 'x', max: 1, idleMinutes: 15 }, root, extensionDir: async () => fileURLToPath(new URL('../extension/', import.meta.url)),
    onLoopback: () => true, bridgeUrl: () => `ws://127.0.0.1:${String(port)}${BRIDGE_PATH}`, token: () => TOKEN, connected: id => server.clientConnected(id), log: () => {},
    candidates: async () => ['x'],
    // As a user's Chrome: visible, and without the flags that keep hidden pages drawing.
    launch: async (_executable, profile, extension) => {
      spawn('open', ['-g', '-n', '-a', process.env.DSH_COVERED_APP!, '--args', `--user-data-dir=${profile}`, `--load-extension=${extension}`, '--no-first-run',
        '--no-default-browser-check', '--use-mock-keychain', '--window-size=500,400', '--window-position=300,250'])
      let end!: () => void
      const exited = new Promise<void>(resolve => { end = resolve })
      return { exited, kill: () => { spawnSync('pkill', ['-f', profile]); end() } }
    },
  })
  const router = new BrowserRouter({ own, relay: () => undefined, parentOf: () => undefined })
  server = new BridgeServer({
    token: TOKEN, toolTimeoutMs: 30_000,
    api: { events: async function* (signal: AbortSignal) { await new Promise(resolve => { signal.addEventListener('abort', resolve) }) } } as never,
    caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60, devTools: { version: 1 }, taintExemptions: { local: true, trusted: true } } as never,
    injectBrowserSnapshot: () => {}, purgeSession: async () => {}, requestHostApproval: async (request) => { process.stderr.write(`${request.reason}\n`); return 'allowed-once' }, routeCall: router.route,
  })
  http.on('upgrade', (req, socket, head) => { server.handleUpgrade(req, socket, head) })
  const call = (name: string, args: Record<string, unknown>): Promise<unknown> => server.requestTool(name, args, new AbortController().signal, 30_000, 's', 'c')
  const rate = async (tab: string): Promise<number> => {
    fps.length = 0
    await pause(4_000)
    const seen = fps.filter(entry => entry.tab === tab).slice(1)
    return seen.reduce((sum, entry) => sum + entry.n, 0) / Math.max(1, seen.length)
  }
  let cover: ReturnType<typeof spawn> | undefined
  try {
    await call('browser_open_tab', { url: `${page}#front` })
    cover = spawn('swift', [fileURLToPath(new URL('fixtures/cover-window.swift', import.meta.url)), '250', '200', '700', '600'], { stdio: 'ignore' })
    // Chrome notices the cover after a few seconds.
    let covered = await rate('front')
    for (let tries = 0; covered > 0 && tries < 8; tries += 1) covered = await rate('front')
    const shot = JSON.stringify(await call('browser_screenshot', {}))
    const front = await rate('front')
    await call('browser_open_tab', { url: `${page}#back`, active: false })
    const idle = await rate('back')
    const shotBack = JSON.stringify(await call('browser_screenshot', {}))
    const back = await rate('back')
    process.stderr.write(`${JSON.stringify({ covered, shot: shot.length, front, idle, shotBack: shotBack.length, back })}\n`)
    expect(covered).toBe(0)
    expect(shot.length).toBeGreaterThan(2_000)
    expect(shotBack.length).toBeGreaterThan(2_000)
    expect(front).toBeGreaterThan(20)
    expect(back).toBeGreaterThan(20)
  } finally {
    cover?.kill()
    await own.stop()
    await server.close()
    http.close()
    pages.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
