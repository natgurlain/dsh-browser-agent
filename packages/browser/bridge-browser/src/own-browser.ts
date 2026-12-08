/**
 * The agent's own browser: a headless Chromium this plugin starts for a
 * conversation, with the extension inside and an empty profile. It runs next
 * to the agent, so it opens `localhost` pages of that machine, draws whether
 * or not anyone looks, and holds no login of the user's.
 *
 * One browser per conversation; its subagents share it. The extension in it
 * connects to the bridge like any other install, so tools, approvals, taint
 * and the audit log are the same code.
 *
 * The browser is driven by its extension only. Chromium's debugging pipe (no
 * port, so no other process can attach) loads the extension, and closing it
 * ends the browser: one whose DSH was killed does not stay behind.
 *
 * Chromium's own sandbox stays on. A build the system does not let sandbox
 * itself is skipped (Ubuntu's AppArmor rule names the builds that may).
 *
 * @module
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { errorMessage } from './host-api.ts'
import { OWN_BROWSER_CLIENT_PREFIX } from './protocol.ts'
import { writeTokenFile } from './token.ts'

/** Manifest key carrying the connection into the loaded copy (mirrors the extension's `own-browser.ts`). */
export const OWN_BROWSER_MANIFEST_KEY = 'dsh_own_browser'

/** Name of the token file inside an unpacked extension. */
const EXTENSION_TOKEN_FILE = 'bridge-token'

/** How long Chromium may take to answer on its pipe. */
const START_TIMEOUT_MS = 20_000

/** How long the extension in a started browser may take to connect. */
const CONNECT_TIMEOUT_MS = 20_000

/** A browser unused this long may make room for another conversation's. */
const REPLACEABLE_IDLE_MS = 2 * 60_000

/** Plugin config of the agent's own browser. */
export interface OwnBrowserSettings {
  /** Let agents use a browser of their own. Defaults to true. */
  enabled: boolean
  /** Chrome or Chromium executable. Empty: found automatically (see {@link browserCandidates}). */
  executable: string
  /** Browsers open at once, one per conversation. Defaults to 6. */
  max: number
  /** Minutes without a browser call after which a conversation's browser is closed. Defaults to 15. */
  idleMinutes: number
}

/** Why a conversation cannot have a browser of its own; the text is for the agent. */
export class OwnBrowserError extends Error {
  override name = 'OwnBrowserError'
}

/** A started browser process. */
export interface BrowserProcess {
  /** Resolves when the process is gone. */
  readonly exited: Promise<void>
  /** End it. */
  kill(): void
}

export interface OwnBrowsersDeps {
  settings: OwnBrowserSettings
  /** Directory for profiles (one subdirectory per started browser, removed when it ends). */
  root: string
  /** The built extension, or undefined when this install has none. */
  extensionDir: () => Promise<string | undefined>
  /** Whether this host can be reached on 127.0.0.1. */
  onLoopback: () => boolean
  /** The bridge's WebSocket address there, or undefined while the host is not listening yet. */
  bridgeUrl: () => string | undefined
  /** The token in force. */
  token: () => string
  /** Whether the extension with this client id is connected. */
  connected: (clientId: string) => boolean
  log: (message: string) => void
  /** Test seams. */
  candidates?: () => Promise<string[]>
  launch?: (executable: string, profile: string, extension: string) => Promise<BrowserProcess>
  now?: () => number
  connectTimeoutMs?: number
}

interface Running {
  clientId: string
  ready: Promise<void>
  process?: BrowserProcess
  directory: string
  /** The installed extension's manifest this browser's copy was made from. */
  manifest?: string
  lastUsed: number
  calls: number
  closed: boolean
}

/** The conversations' own browsers. */
export class OwnBrowsers {
  private readonly running = new Map<string, Running>()
  /** The executable that last started: tried first. */
  private working: string | undefined
  private readonly sweepTimer: NodeJS.Timeout
  private stopped = false

  constructor(private readonly deps: OwnBrowsersDeps) {
    this.sweepTimer = setInterval(() => { this.closeIdle() }, 30_000)
    this.sweepTimer.unref()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Why no browser can be started here, or undefined when one can. */
  async unavailable(): Promise<string | undefined> {
    if (!this.deps.settings.enabled) return 'the agent\'s own browser is turned off in the plugin settings (ownBrowser.enabled)'
    if (!this.deps.onLoopback()) return 'this DSH does not listen on 127.0.0.1'
    if (await this.deps.extensionDir() === undefined) return 'this install of dsh-browser-agent does not contain the built extension'
    if ((await this.candidates()).length === 0) return NO_BROWSER_HINT
    return undefined
  }

  /** Whether the conversation has a browser running. */
  has(conversation: string): boolean {
    return this.running.has(conversation)
  }

  /**
   * The conversation's browser, started when it has none.
   * @returns the client id its extension is connected under.
   * @throws OwnBrowserError when none can be started.
   */
  async open(conversation: string): Promise<string> {
    let entry = this.running.get(conversation)
    // Its extension dropped off (a crash of the extension, a token reset): start over.
    if (entry?.process !== undefined && entry.calls === 0 && !this.deps.connected(entry.clientId)) {
      await this.close(conversation)
      entry = undefined
    }
    // A conversation that keeps working never leaves its browser idle, so an update of the extension would not reach it.
    if (entry !== undefined && await this.outdated(entry) && entry.calls === 0) {
      this.deps.log(`replacing the browser of ${conversation}: the extension was updated`)
      if (this.running.get(conversation) === entry) await this.close(conversation)
      entry = this.running.get(conversation)
    }
    if (entry === undefined) {
      const problem = await this.unavailable()
      if (problem !== undefined) throw new OwnBrowserError(`You cannot have a browser of your own here: ${problem}.`)
      // Another call of this conversation may have started it while this one looked around.
      entry = this.running.get(conversation) ?? this.start(conversation)
    }
    entry.lastUsed = this.now()
    await entry.ready
    return entry.clientId
  }

  /** Whether another build of the extension is installed than the one this browser runs. */
  private async outdated(entry: Running): Promise<boolean> {
    if (entry.process === undefined || entry.manifest === undefined) return false
    const source = await this.deps.extensionDir()
    const installed = source === undefined ? undefined : await readFile(join(source, 'manifest.json'), 'utf8').catch(() => undefined)
    // Unreadable: it is being replaced right now; the next call looks again.
    return installed !== undefined && installed.trim() !== '' && installed !== entry.manifest
  }

  /** Count a call as using the browser until the returned function runs. */
  use(conversation: string): () => void {
    const entry = this.running.get(conversation)
    if (entry === undefined) return () => {}
    entry.calls += 1
    entry.lastUsed = this.now()
    let done = false
    return () => {
      if (done) return
      done = true
      entry.calls -= 1
      entry.lastUsed = this.now()
    }
  }

  /** Close one conversation's browser. */
  async close(conversation: string): Promise<void> {
    const entry = this.running.get(conversation)
    if (entry === undefined) return
    this.running.delete(conversation)
    await this.end(entry)
  }

  /** Close every browser. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map(conversation => this.close(conversation)))
  }

  /** Close every browser and start no more. */
  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.sweepTimer)
    await this.closeAll()
  }

  /** Close browsers that have not been used for `idleMinutes`. */
  closeIdle(): void {
    const limit = this.now() - this.deps.settings.idleMinutes * 60_000
    for (const [conversation, entry] of this.running) {
      if (entry.calls > 0 || entry.lastUsed > limit || entry.process === undefined) continue
      this.deps.log(`closed the browser of ${conversation}: not used for ${String(this.deps.settings.idleMinutes)} minutes`)
      void this.close(conversation)
    }
  }

  private candidates(): Promise<string[]> {
    return this.deps.candidates?.() ?? browserCandidates(this.deps.settings.executable)
  }

  private start(conversation: string): Running {
    if (this.stopped) throw new OwnBrowserError('DSH is closing.')
    if (this.running.size >= this.deps.settings.max) {
      const idle = [...this.running].filter(([, other]) => other.calls === 0 && other.process !== undefined && other.lastUsed <= this.now() - REPLACEABLE_IDLE_MS)
        .sort(([, left], [, right]) => left.lastUsed - right.lastUsed)[0]
      if (idle === undefined) {
        throw new OwnBrowserError(`${String(this.running.size)} conversations are using browsers of their own, which is the limit (ownBrowser.max). Try again when one is done.`)
      }
      void this.close(idle[0])
    }
    const id = randomBytes(12).toString('hex')
    const entry: Running = {
      clientId: `${OWN_BROWSER_CLIENT_PREFIX}${id}`,
      directory: join(this.deps.root, `${String(process.pid)}-${id}`),
      ready: Promise.resolve(),
      lastUsed: this.now(),
      calls: 0,
      closed: false,
    }
    entry.ready = this.bringUp(conversation, entry).catch(async (error: unknown) => {
      if (this.running.get(conversation) === entry) this.running.delete(conversation)
      await this.end(entry)
      throw error instanceof OwnBrowserError ? error : new OwnBrowserError(`Your browser did not start: ${errorMessage(error)}`)
    })
    // A caller that gave up must not leave an unhandled rejection behind.
    entry.ready.catch(() => {})
    this.running.set(conversation, entry)
    return entry
  }

  private async bringUp(conversation: string, entry: Running): Promise<void> {
    const source = await this.deps.extensionDir()
    const bridgeUrl = this.deps.bridgeUrl()
    if (source === undefined || bridgeUrl === undefined) throw new OwnBrowserError('This DSH cannot start a browser.')
    const extension = join(entry.directory, 'extension')
    await mkdir(entry.directory, { recursive: true, mode: 0o700 })
    await cp(source, extension, { recursive: true })
    const manifestFile = join(extension, 'manifest.json')
    entry.manifest = await readFile(manifestFile, 'utf8')
    const manifest = JSON.parse(entry.manifest) as Record<string, unknown>
    await writeFile(manifestFile, JSON.stringify({ ...manifest, [OWN_BROWSER_MANIFEST_KEY]: { bridgeUrl, clientId: entry.clientId } }))
    await writeTokenFile(this.deps.token(), join(extension, EXTENSION_TOKEN_FILE))

    const launch = this.deps.launch ?? launchBrowser
    const candidates = await this.candidates()
    const ordered = this.working !== undefined && candidates.includes(this.working)
      ? [this.working, ...candidates.filter(candidate => candidate !== this.working)]
      : candidates
    const failures: string[] = []
    for (const [index, executable] of ordered.entries()) {
      if (entry.closed) throw new OwnBrowserError('The browser was closed while it started.')
      try {
        entry.process = await launch(executable, join(entry.directory, `profile-${String(index)}`), extension)
        this.working = executable
        break
      } catch (error) {
        failures.push(`${executable}: ${errorMessage(error)}`)
      }
    }
    const browser = entry.process
    if (browser === undefined) throw new OwnBrowserError(`Your browser did not start.\n${failures.join('\n')}\n${NO_BROWSER_HINT}`)
    if (entry.closed) {
      browser.kill()
      throw new OwnBrowserError('The browser was closed while it started.')
    }
    let gone = false
    void browser.exited.then(() => {
      gone = true
      if (this.running.get(conversation) !== entry) return
      this.deps.log(`the browser of ${conversation} ended`)
      void this.close(conversation)
    })
    const deadline = Date.now() + (this.deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS)
    while (!this.deps.connected(entry.clientId)) {
      if (gone) throw new OwnBrowserError('Your browser ended right after it started.')
      if (Date.now() >= deadline) throw new OwnBrowserError('Your browser started, but its extension did not connect.')
      await new Promise(resolve => { setTimeout(resolve, 50) })
    }
    this.deps.log(`started a browser for ${conversation} (${this.working ?? ''})`)
  }

  private async end(entry: Running): Promise<void> {
    if (entry.closed) return
    entry.closed = true
    if (entry.process !== undefined) {
      entry.process.kill()
      await Promise.race([entry.process.exited, new Promise(resolve => { setTimeout(resolve, 5_000).unref() })])
    }
    await rm(entry.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  }
}

/** What to do when no browser can be used. */
const NO_BROWSER_HINT = process.platform === 'linux'
  ? 'no Chrome or Chromium that this system lets run was found. Install one (for example `npx playwright install --with-deps chromium`, or your distribution\'s chromium package) '
    + 'or set ownBrowser.executable. On Ubuntu 23.10 or later a browser outside the system folders also needs an AppArmor rule before it can use its sandbox'
  : 'no Chrome or Chromium was found. Install Google Chrome, or set ownBrowser.executable'

/**
 * Browsers to try, best first: the configured one alone when there is one,
 * else installed Chromium and Chrome, then Playwright's downloads (newest
 * first). Only full browsers: the headless shell has no extensions.
 */
export async function browserCandidates(
  configured: string,
  { platform = process.platform, env = process.env, home = homedir() }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string } = {},
): Promise<string[]> {
  if (configured !== '') return await executable(configured) ? [configured] : []
  const found: string[] = []
  const add = async (path: string): Promise<void> => { if (!found.includes(path) && await executable(path)) found.push(path) }
  if (platform === 'darwin') {
    for (const base of ['/Applications', join(home, 'Applications')]) {
      await add(join(base, 'Google Chrome.app/Contents/MacOS/Google Chrome'))
      await add(join(base, 'Chromium.app/Contents/MacOS/Chromium'))
    }
  } else if (platform === 'win32') {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]) {
      if (base !== undefined) await add(join(base, 'Google/Chrome/Application/chrome.exe'))
    }
  } else {
    for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
      for (const directory of (env.PATH ?? '').split(delimiter)) {
        // A snap's confinement cannot read the profile directory under the DSH home.
        if (directory.startsWith('/') && !directory.startsWith('/snap/')) await add(join(directory, name))
      }
    }
  }
  const configuredCache = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  const cache = configuredCache !== undefined && configuredCache !== '' && configuredCache !== '0' ? configuredCache
    : platform === 'darwin' ? join(home, 'Library/Caches/ms-playwright')
    : platform === 'win32' ? join(env.LOCALAPPDATA ?? join(home, 'AppData/Local'), 'ms-playwright')
    : join(env.XDG_CACHE_HOME ?? join(home, '.cache'), 'ms-playwright')
  const builds = (await readdir(cache).catch(() => [] as string[]))
    .flatMap(name => { const build = /^chromium-(\d+)$/u.exec(name); return build === null ? [] : [{ name, build: Number(build[1]) }] })
    .sort((left, right) => right.build - left.build)
  const inBuild = platform === 'darwin'
    ? ['chrome-mac-arm64', 'chrome-mac-x64', 'chrome-mac'].flatMap(directory => [
        `${directory}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, `${directory}/Chromium.app/Contents/MacOS/Chromium`])
    : platform === 'win32' ? ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']
    : ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-linux-arm64/chrome']
  for (const { name } of builds) for (const path of inBuild) await add(join(cache, name, path))
  return found
}

async function executable(path: string): Promise<boolean> {
  return access(path, constants.X_OK).then(() => true, () => false)
}

/** Whether this Linux machine has a graphics card Chromium can draw with. */
async function hasGpu(): Promise<boolean> {
  for (const device of ['/dev/nvidiactl', '/dev/dri/renderD128']) {
    if (await access(device, constants.R_OK | constants.W_OK).then(() => true, () => false)) return true
  }
  return false
}

/** Chromium's command line. Exported for tests. */
export function browserArguments(profile: string, platform: NodeJS.Platform, gpu: boolean): string[] {
  return [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--window-size=1440,900',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-service-autorun',
    '--disable-default-apps',
    '--disable-sync',
    '--disable-component-update',
    '--disable-background-networking',
    '--disable-breakpad',
    '--disable-search-engine-choice-screen',
    '--mute-audio',
    // The profile is thrown away: nothing for the system's key store.
    '--password-store=basic',
    '--use-mock-keychain',
    // Every page keeps running and drawing, in front or not.
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...(platform !== 'linux' ? [] : gpu
      ? ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist']
      : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    'about:blank',
  ]
}

/** What Chromium gets of this process's environment: no keys of the user's. */
export function browserEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = /^(?:PATH|HOME|USER|LOGNAME|LANG|LANGUAGE|LC_.*|TZ|TMPDIR|TEMP|TMP|XDG_.*|LD_LIBRARY_PATH|FONTCONFIG_.*|(?:https?|no|all)_proxy|SystemRoot|SystemDrive|windir|LOCALAPPDATA|APPDATA|USERPROFILE|ProgramFiles.*|ProgramData|COMSPEC|PATHEXT)$/iu
  return Object.fromEntries(Object.entries(env).filter(([name]) => kept.test(name)))
}

/** Start Chromium and load the extension through its debugging pipe. */
export async function launchBrowser(path: string, profile: string, extension: string): Promise<BrowserProcess> {
  const child: ChildProcess = spawn(path, browserArguments(profile, process.platform, process.platform === 'linux' && await hasGpu()), {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    env: browserEnvironment(process.env),
  })
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString('utf8') })
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => { resolve() })
    child.once('error', () => { resolve() })
  })
  const pipe = child.stdio[3] as Writable | null
  const replies = child.stdio[4] as Readable | null
  let killer: NodeJS.Timeout | undefined
  const kill = (): void => {
    if (child.exitCode !== null || child.signalCode !== null || killer !== undefined) return
    // Closing the pipe ends the browser and all its processes; the signal is for one that hangs.
    pipe?.destroy()
    killer = setTimeout(() => { child.kill('SIGKILL') }, 3_000)
    killer.unref()
  }
  void exited.then(() => { clearTimeout(killer) })
  try {
    if (pipe === null || replies === null) throw new Error('it has no debugging pipe')
    pipe.on('error', () => {})
    replies.on('error', () => {})
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('it did not answer in time')) }, START_TIMEOUT_MS)
      const fail = (message: string): void => {
        clearTimeout(timer)
        reject(new Error(message))
      }
      child.once('error', error => { fail(error.message) })
      child.once('exit', () => {
        fail(/No usable sandbox/u.test(stderr) ? 'this system does not let it use its sandbox' : `it ended at once${lastLine(stderr)}`)
      })
      let buffer = ''
      let loaded = false
      replies.on('data', (chunk: Buffer) => {
        // Nothing is read once the extension is in; the pipe only keeps the browser alive.
        if (loaded) return
        buffer += chunk.toString('utf8')
        for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
          const message = JSON.parse(buffer.slice(0, end)) as { id?: number; error?: { message?: string } }
          buffer = buffer.slice(end + 1)
          if (message.id !== 1) continue
          if (message.error !== undefined) {
            fail(`it did not load the extension: ${message.error.message ?? 'unknown error'}`)
            return
          }
          loaded = true
          clearTimeout(timer)
          resolve()
          return
        }
      })
      pipe.write(`${JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: extension } })}\0`)
    })
  } catch (error) {
    kill()
    throw error
  }
  return { exited, kill }
}

function lastLine(text: string): string {
  const line = text.trim().split('\n').at(-1)?.trim() ?? ''
  return line === '' ? '' : `: ${line.slice(0, 300)}`
}

/** Remove profiles left by a DSH process that is gone (their browsers ended with it). */
export async function removeLeftProfiles(root: string): Promise<void> {
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const pid = Number(/^(\d+)-[0-9a-f]+$/u.exec(name)?.[1])
    if (!Number.isSafeInteger(pid) || pid === process.pid) continue
    try {
      process.kill(pid, 0)
      continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue
    }
    await rm(join(root, name), { recursive: true, force: true }).catch(() => {})
  }
}
