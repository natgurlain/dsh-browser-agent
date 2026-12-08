import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { browserArguments, browserCandidates, browserEnvironment, OwnBrowsers, removeLeftProfiles, type OwnBrowsersDeps } from '../src/own-browser.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'own-'))
  await mkdir(join(root, 'ext'))
  await writeFile(join(root, 'ext/manifest.json'), JSON.stringify({ name: 'DSH', key: 'k' }))
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('OwnBrowsers', () => {
  const setup = (over: Partial<OwnBrowsersDeps> = {}) => {
    const state = { now: 1_000_000, launched: [] as { executable: string; extension: string; end: () => void; killed: boolean }[], connected: new Set<string>() }
    const own = new OwnBrowsers({
      settings: { enabled: true, executable: '', max: 2, idleMinutes: 15 },
      root: join(root, 'run'), extensionDir: async () => join(root, 'ext'), onLoopback: () => true,
      bridgeUrl: () => 'ws://127.0.0.1:4100/ext/bridge', token: () => 'secret-token', connected: id => state.connected.has(id),
      log: () => {}, now: () => state.now, candidates: async () => ['/newest', '/older'], connectTimeoutMs: 300,
      launch: async (executable, _profile, extension) => {
        const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8')) as { dsh_own_browser: { clientId: string } }
        state.connected.add(manifest.dsh_own_browser.clientId)
        let end!: () => void
        const exited = new Promise<void>(resolve => { end = resolve })
        const entry = { executable, extension, end, killed: false }
        state.launched.push(entry)
        return { exited, kill: () => { entry.killed = true; end() } }
      },
      ...over,
    })
    return { own, state }
  }

  it('starts one browser per conversation with a private copy of the extension, and removes it after', async () => {
    const { own, state } = setup()
    const [first, second] = await Promise.all([own.open('a'), own.open('a')])
    expect(first).toBe(second)
    expect(first).toMatch(/^own-[0-9a-f]{24}$/u)
    expect(state.launched).toHaveLength(1)
    const { extension } = state.launched[0]!
    expect(JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'))).toEqual({
      name: 'DSH', key: 'k', dsh_own_browser: { bridgeUrl: 'ws://127.0.0.1:4100/ext/bridge', clientId: first },
    })
    expect((await readFile(join(extension, 'bridge-token'), 'utf8')).trim()).toBe('secret-token')
    if (process.platform !== 'win32') expect((await stat(join(extension, 'bridge-token'))).mode & 0o077).toBe(0)
    expect(await own.open('b')).not.toBe(first)
    await own.stop()
    expect(state.launched.every(entry => entry.killed)).toBe(true)
    expect(await readdir(join(root, 'run'))).toEqual([])
    await expect(own.open('c')).rejects.toThrow(/closing/u)
  })

  it('tries the next browser when one does not start, and starts with that one afterwards', async () => {
    const tried: string[] = []
    const { own } = setup()
    const launch = (own as unknown as { deps: OwnBrowsersDeps }).deps.launch!
    ;(own as unknown as { deps: OwnBrowsersDeps }).deps.launch = async (executable, profile, extension) => {
      tried.push(executable)
      if (executable === '/newest') throw new Error('this system does not let it use its sandbox')
      return launch(executable, profile, extension)
    }
    await own.open('a')
    await own.open('b')
    expect(tried).toEqual(['/newest', '/older', '/older'])
    await own.stop()
  })

  it('says why when none starts, and leaves nothing behind', async () => {
    const { own } = setup({ launch: async () => { throw new Error('this system does not let it use its sandbox') } })
    await expect(own.open('a')).rejects.toThrow(/\/newest: this system does not let it use its sandbox/u)
    expect(own.has('a')).toBe(false)
    expect(await readdir(join(root, 'run'))).toEqual([])
    await expect(setup({ candidates: async () => [] }).own.open('a')).rejects.toThrow(/Chrome/u)
    await expect(setup({ extensionDir: async () => undefined }).own.open('a')).rejects.toThrow(/extension/u)
    await expect(setup({ connected: () => false }).own.open('a')).rejects.toThrow(/did not connect/u)
  })

  it('closes a browser that is not used, makes room for another, and never one in use', async () => {
    const { own, state } = setup()
    await own.open('a')
    await own.open('b')
    await expect(own.open('c')).rejects.toThrow(/limit/u)
    const done = own.use('a')
    state.now += 3 * 60_000
    await own.open('c')
    expect([own.has('a'), own.has('b'), own.has('c')]).toEqual([true, false, true])
    state.now += 16 * 60_000
    own.closeIdle()
    expect([own.has('a'), own.has('c')]).toEqual([true, false])
    done()
    state.now += 16 * 60_000
    own.closeIdle()
    expect(own.has('a')).toBe(false)
    await own.stop()
  })

  it('forgets a browser that ended, and starts a new one when its extension is gone', async () => {
    const { own, state } = setup()
    await own.open('a')
    state.launched[0]!.end()
    await new Promise(resolve => { setTimeout(resolve, 20) })
    expect(own.has('a')).toBe(false)
    const second = await own.open('a')
    state.connected.delete(second)
    expect(await own.open('a')).not.toBe(second)
    await own.stop()
  })
})

describe('an updated extension', () => {
  it('replaces a busy conversation\'s browser at its next call, not during one', async () => {
    const launched: string[] = []
    const connected = new Set<string>()
    const own = new OwnBrowsers({
      settings: { enabled: true, executable: '', max: 2, idleMinutes: 15 },
      root: join(root, 'run'), extensionDir: async () => join(root, 'ext'), onLoopback: () => true,
      bridgeUrl: () => 'ws://127.0.0.1:4100/ext/bridge', token: () => 't', connected: id => connected.has(id),
      log: () => {}, candidates: async () => ['/chrome'], connectTimeoutMs: 300,
      launch: async (_executable, _profile, extension) => {
        const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8')) as { version?: string; dsh_own_browser: { clientId: string } }
        connected.add(manifest.dsh_own_browser.clientId)
        launched.push(manifest.version ?? 'none')
        let end!: () => void
        const exited = new Promise<void>(resolve => { end = resolve })
        return { exited, kill: () => { end() } }
      },
    })
    const first = await own.open('a')
    expect(await own.open('a')).toBe(first)
    const done = own.use('a')
    await writeFile(join(root, 'ext/manifest.json'), JSON.stringify({ name: 'DSH', key: 'k', version: '2' }))
    expect(await own.open('a')).toBe(first)
    done()
    const [second, same] = await Promise.all([own.open('a'), own.open('a')])
    expect(second).not.toBe(first)
    expect(same).toBe(second)
    expect(launched).toEqual(['none', '2'])
    // Half-written while it is being installed: kept.
    await writeFile(join(root, 'ext/manifest.json'), '')
    expect(await own.open('a')).toBe(second)
    await own.stop()
  })
})

describe('finding a browser', () => {
  const place = async (path: string): Promise<string> => {
    const file = join(root, path)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, '')
    await chmod(file, 0o755)
    return file
  }
  it.skipIf(process.platform === 'win32')('prefers an installed one, then Playwright\'s newest full build; never a snap or the headless shell', async () => {
    const system = await place('bin/chromium')
    const old = await place('.cache/ms-playwright/chromium-999/chrome-linux64/chrome')
    const recent = await place('.cache/ms-playwright/chromium-1208/chrome-linux64/chrome')
    await place('.cache/ms-playwright/chromium_headless_shell-1300/chrome-linux64/chrome')
    const env = { PATH: `${join(root, 'bin')}:/snap/bin:relative` }
    expect(await browserCandidates('', { platform: 'linux', env, home: root })).toEqual([system, recent, old])
    expect(await browserCandidates(old, { platform: 'linux', env, home: root })).toEqual([old])
    expect(await browserCandidates(join(root, 'missing'), { platform: 'linux', env, home: root })).toEqual([])
  })

  it('keeps Chromium\'s sandbox on, opens no debugging port, and hands over no keys', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const flags = browserArguments('/p', platform, true)
      expect(flags).not.toContain('--no-sandbox')
      expect(flags.some(flag => flag.startsWith('--remote-debugging-port'))).toBe(false)
    }
    expect(browserEnvironment({ PATH: '/bin', HOME: '/h', LC_ALL: 'C', DEEPSEEK_API_KEY: 'x', SSH_AUTH_SOCK: '/s', GITHUB_TOKEN: 'x' }))
      .toEqual({ PATH: '/bin', HOME: '/h', LC_ALL: 'C' })
  })

  it('removes profiles of a DSH that is gone, and no others', async () => {
    await mkdir(join(root, 'run/99999999-abc'), { recursive: true })
    await mkdir(join(root, `run/${String(process.pid)}-abc`))
    await mkdir(join(root, 'run/notes'))
    await removeLeftProfiles(join(root, 'run'))
    expect((await readdir(join(root, 'run'))).sort()).toEqual([`${String(process.pid)}-abc`, 'notes'].sort())
  })
})
