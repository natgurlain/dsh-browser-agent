// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeepRendering, KEEP_RENDERING_IDLE_MS } from '../src/background/keep-rendering.ts'
import { withFocusEmulation } from '../src/background/input-actions.ts'

function setup(visibility: string | null | Error = 'hidden', supported = true) {
  const send = vi.fn(async () => ({}))
  const release = vi.fn(async () => undefined)
  const session = { send }
  const acquire = vi.fn(async () => ({ session, release }))
  const read = vi.fn(async () => {
    if (visibility instanceof Error) throw visibility
    return visibility ?? undefined
  })
  return { send, release, session, acquire, read, keep: new KeepRendering({ supported, acquire, visibility: read }) }
}

const emulation = (enabled: boolean) => ['Emulation.setFocusEmulationEnabled', { enabled }]

describe('keep a hidden page rendering', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('turns focus emulation on for a covered window and off once the agent left the tab alone', async () => {
    const { keep, send, release } = setup()
    await keep.ensure({ id: 7, active: true }, 'browser_snapshot')
    expect(keep.holds(7)).toBe(true)
    expect(send.mock.calls).toEqual([emulation(true)])
    await vi.advanceTimersByTimeAsync(KEEP_RENDERING_IDLE_MS - 1)
    await keep.ensure({ id: 7, active: true }, 'browser_click')
    await vi.advanceTimersByTimeAsync(KEEP_RENDERING_IDLE_MS - 1)
    expect(keep.holds(7)).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(keep.holds(7)).toBe(false)
    expect(send.mock.calls).toEqual([emulation(true), emulation(false)])
    expect(release).toHaveBeenCalledWith({ immediate: true })
  })

  it('never attaches to a page the user can see, or one it cannot read', async () => {
    for (const state of ['visible', null, new Error('protected page')]) {
      const { keep, acquire } = setup(state)
      await keep.ensure({ id: 7, active: true }, 'browser_screenshot')
      expect(acquire).not.toHaveBeenCalled()
      expect(keep.holds(7)).toBe(false)
    }
  })

  it('attaches to a background tab only for calls that need it to draw', async () => {
    const { keep, acquire } = setup()
    await keep.ensure({ id: 7, active: false }, 'browser_snapshot')
    expect(acquire).not.toHaveBeenCalled()
    await keep.ensure({ id: 7, active: false }, 'browser_wait')
    expect(acquire).toHaveBeenCalledTimes(1)
  })

  it('attaches once for concurrent calls', async () => {
    const { keep, acquire } = setup()
    await Promise.all([keep.ensure({ id: 7 }, 'browser_wait'), keep.ensure({ id: 7 }, 'browser_screenshot')])
    expect(acquire).toHaveBeenCalledTimes(1)
  })

  it('lets the call go on when the debugger cannot attach, and where there is none', async () => {
    const taken = setup()
    taken.acquire.mockRejectedValueOnce(new Error('DevTools is open'))
    await expect(taken.keep.ensure({ id: 7 }, 'browser_wait')).resolves.toBeUndefined()
    expect(taken.keep.holds(7)).toBe(false)
    const firefox = setup('hidden', false)
    await firefox.keep.ensure({ id: 7 }, 'browser_wait')
    expect(firefox.read).not.toHaveBeenCalled()
  })

  it('looks again after the attachment ended from outside', async () => {
    const { keep, acquire, send } = setup()
    await keep.ensure({ id: 7 }, 'browser_wait')
    keep.detached(7)
    expect(keep.holds(7)).toBe(false)
    await vi.advanceTimersByTimeAsync(KEEP_RENDERING_IDLE_MS)
    expect(send).toHaveBeenCalledTimes(1)
    await keep.ensure({ id: 7 }, 'browser_wait')
    expect(acquire).toHaveBeenCalledTimes(2)
  })

  it('typing does not stop the page drawing', async () => {
    const { keep, send, session } = setup()
    await keep.ensure({ id: 7 }, 'browser_type')
    await withFocusEmulation(session, async () => undefined)
    expect(send.mock.calls).toEqual([emulation(true)])
    keep.detached(7)
    await withFocusEmulation(session, async () => undefined)
    expect(send.mock.calls).toEqual([emulation(true), emulation(true), emulation(false)])
  })
})
