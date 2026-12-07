/**
 * Keeps a page drawing while the agent works on it and the user cannot see it.
 *
 * Chrome stops drawing a page nobody can see: a tab that is not the active
 * one, a minimized window, and on macOS a window fully covered by another
 * app's (the user working in the DSH app is enough). Animation frames stop, a
 * page that starts up in one never finishes, and `captureVisibleTab` fails
 * with "image readback failed".
 *
 * Focus emulation (`Emulation.setFocusEmulationEnabled`) makes Chrome treat
 * the page as visible. It ends with the debugger attachment, so this module
 * holds one for the tab from the first call that finds the page hidden until
 * the agent has left it alone for a while. A page the user can see is never
 * attached to here, so Chrome's "started debugging this browser" bar does not
 * appear over it.
 *
 * @module
 */

import type { CdpClient } from './debugger-session.ts'
import { holdFocusEmulation, releaseFocusEmulation } from './input-actions.ts'

/** How long a tab keeps drawing after the last call on it. */
export const KEEP_RENDERING_IDLE_MS = 60_000

/**
 * Calls whose answer depends on the page drawing. On a background tab of a
 * window the user may be looking at, only these attach: the debugging bar
 * would otherwise appear over the user's page for every read.
 */
const NEEDS_FRAMES: ReadonlySet<string> = new Set(['browser_screenshot', 'browser_wait'])

/** What the dispatcher uses. */
export interface PageRendering {
  /** Make the tab draw if it does not; resolves either way. */
  ensure(tab: { id: number; active?: boolean }, tool: string): Promise<void>
  /** Whether the tab draws only because of this module (its window pixels are then stale or absent). */
  holds(tabId: number): boolean
}

export interface KeepRenderingDeps {
  /** Whether this browser can attach a debugger at all. */
  supported: boolean
  /** Attach for this feature. */
  acquire(tabId: number): Promise<{ session: CdpClient; release(options?: { immediate?: boolean }): Promise<void> }>
  /** `document.visibilityState` of the tab's top page; undefined when it cannot be read. */
  visibility(tabId: number): Promise<string | undefined>
  idleMs?: number
}

interface Hold {
  session: CdpClient
  release(options?: { immediate?: boolean }): Promise<void>
  timer: ReturnType<typeof setTimeout> | undefined
}

export class KeepRendering implements PageRendering {
  private readonly held = new Map<number, Hold>()
  private readonly starting = new Map<number, Promise<void>>()

  constructor(private readonly deps: KeepRenderingDeps) {}

  holds(tabId: number): boolean {
    return this.held.has(tabId)
  }

  async ensure(tab: { id: number; active?: boolean }, tool: string): Promise<void> {
    if (!this.deps.supported) return
    if (this.held.has(tab.id)) {
      this.touch(tab.id)
      return
    }
    if (tab.active === false && !NEEDS_FRAMES.has(tool)) return
    const running = this.starting.get(tab.id)
    if (running !== undefined) return running
    const start = this.start(tab.id).finally(() => { this.starting.delete(tab.id) })
    this.starting.set(tab.id, start)
    return start
  }

  /** The attachment ended (tab closed, kill switch, the user opened DevTools): the next call looks again. */
  detached(tabId: number): void {
    const hold = this.held.get(tabId)
    if (hold === undefined) return
    this.held.delete(tabId)
    if (hold.timer !== undefined) clearTimeout(hold.timer)
    releaseFocusEmulation(hold.session)
  }

  private async start(tabId: number): Promise<void> {
    if (await this.deps.visibility(tabId).catch(() => undefined) !== 'hidden') return
    let lease: Awaited<ReturnType<KeepRenderingDeps['acquire']>>
    try {
      lease = await this.deps.acquire(tabId)
    } catch {
      // DevTools is open on the tab, or the page cannot be debugged: the call goes on as before.
      return
    }
    try {
      holdFocusEmulation(lease.session)
      await lease.session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    } catch {
      releaseFocusEmulation(lease.session)
      await lease.release().catch(() => undefined)
      return
    }
    this.held.set(tabId, { session: lease.session, release: lease.release, timer: undefined })
    this.touch(tabId)
  }

  private touch(tabId: number): void {
    const hold = this.held.get(tabId)
    if (hold === undefined) return
    if (hold.timer !== undefined) clearTimeout(hold.timer)
    hold.timer = setTimeout(() => { void this.stop(tabId, hold) }, this.deps.idleMs ?? KEEP_RENDERING_IDLE_MS)
  }

  private async stop(tabId: number, hold: Hold): Promise<void> {
    if (this.held.get(tabId) !== hold) return
    this.held.delete(tabId)
    releaseFocusEmulation(hold.session)
    await hold.session.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => undefined)
    await hold.release({ immediate: true }).catch(() => undefined)
  }
}
