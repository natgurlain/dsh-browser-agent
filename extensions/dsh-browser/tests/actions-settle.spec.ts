// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listenForLeaving, runAction, waitForPageSettled, type PageSettlePolicy } from '../src/content/actions.ts'
import type { ElementIds } from '../src/content/ids.ts'

const POLICY: PageSettlePolicy = {
  minimumMs: 20,
  quietMs: 20,
  maxAfterReadyMs: 60,
  timeoutMs: 100,
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('waitForPageSettled', () => {
  it('returns as soon as the minimum quiet window completes', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    let resolved = false
    const pending = waitForPageSettled(POLICY).then((value) => {
      resolved = true
      return value
    })

    await vi.advanceTimersByTimeAsync(19)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toBe(true)
  })

  it('extends the quiet window when the DOM changes', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    let resolved = false
    const pending = waitForPageSettled(POLICY).then((value) => {
      resolved = true
      return value
    })
    setTimeout(() => { document.body.setAttribute('data-state', 'updated') }, 15)

    await vi.advanceTimersByTimeAsync(34)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toBe(true)
  })

  it('uses the post-readiness cap on continuously changing pages', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    let tick = 0
    const mutations = setInterval(() => {
      tick += 1
      document.body.setAttribute('data-tick', String(tick))
    }, 10)
    const pending = waitForPageSettled(POLICY)

    await vi.advanceTimersByTimeAsync(60)
    clearInterval(mutations)
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toBe(true)
  })
})

describe('a page that is being replaced', () => {
  const click = async (): Promise<{ text: string }> => {
    const button = document.createElement('button')
    button.textContent = 'Save'
    document.body.append(button)
    button.id = 'save'
    button.scrollIntoView = () => {}
    return runAction('browser_click', { selector: '#save' }, { ids: {} as ElementIds, budget: { maxItems: 50, maxForms: 10, maxChars: 4_000 } }).finally(() => { button.remove() })
  }

  it('is waited for after a click, and the result says so when it never arrives', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    let text: string | undefined
    const pending = click().then((result) => { text = result.text })
    await vi.advanceTimersByTimeAsync(20)
    window.dispatchEvent(new Event('beforeunload'))
    // Long after the page went quiet: no claim that nothing happened.
    await vi.advanceTimersByTimeAsync(4_500)
    expect(text).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    await pending
    expect(text).toMatch(/none has arrived after 5 s.*Do not repeat the action/u)
    // The next action is not held up by it.
    const next = click()
    await vi.advanceTimersByTimeAsync(300)
    expect((await next).text).toMatch(/^Clicked button \(#save\)\.$/u)
  })

  it('does not hold up a wait the agent asked for, and is listened for only around actions', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    const removed = vi.spyOn(window, 'removeEventListener')
    listenForLeaving()
    window.dispatchEvent(new Event('beforeunload'))
    const pending = waitForPageSettled(POLICY, false)
    await vi.advanceTimersByTimeAsync(25)
    await expect(pending).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(removed).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  })
})

describe('navigation action responses', () => {
  it('answers a link click before starting a potentially unloading navigation', async () => {
    vi.useFakeTimers()
    const link = document.createElement('a')
    link.href = 'https://example.com/next'
    link.scrollIntoView = vi.fn()
    const dispatch = vi.spyOn(link, 'dispatchEvent').mockReturnValue(true)
    const ids = { elementByIndex: vi.fn(() => link) } as unknown as ElementIds

    await expect(runAction('browser_click', { index: 1 }, {
      ids,
      budget: { maxItems: 20, maxForms: 10, maxChars: 2_000 },
    })).resolves.toMatchObject({
      text: expect.stringContaining('Clicked link [1]'),
      navigationPending: true,
    })
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'click' }))
  })

  it('does not wait for a replacement document when a link opens a new tab', async () => {
    vi.useFakeTimers()
    const link = document.createElement('a')
    link.href = 'https://example.com/next'
    link.target = '_blank'
    link.scrollIntoView = vi.fn()
    link.click = vi.fn()
    const ids = { elementByIndex: vi.fn(() => link) } as unknown as ElementIds

    await expect(runAction('browser_click', { index: 1 }, {
      ids,
      budget: { maxItems: 20, maxForms: 10, maxChars: 2_000 },
    })).resolves.toEqual({ text: expect.stringContaining('outside the controlled frame') })

    await vi.advanceTimersByTimeAsync(0)
    expect(link.click).toHaveBeenCalledOnce()
  })

  it('preserves native referrer policy without waiting for a guaranteed navigation', async () => {
    vi.useFakeTimers()
    const link = document.createElement('a')
    link.href = 'https://example.com/private'
    link.rel = 'noreferrer'
    link.scrollIntoView = vi.fn()
    link.click = vi.fn()
    const ids = { elementByIndex: vi.fn(() => link) } as unknown as ElementIds

    const result = await runAction('browser_click', { index: 1 }, {
      ids,
      budget: { maxItems: 20, maxForms: 10, maxChars: 2_000 },
    })

    expect(result.text).toContain('native browser activation')
    expect(result.navigationPending).toBeUndefined()

    await vi.advanceTimersByTimeAsync(0)
    expect(link.click).toHaveBeenCalledOnce()
  })

  it('preserves hyperlink auditing without entering the replacement-document wait', async () => {
    vi.useFakeTimers()
    const link = document.createElement('a')
    link.href = 'https://example.com/next'
    link.setAttribute('ping', 'https://audit.example/link')
    link.scrollIntoView = vi.fn()
    link.click = vi.fn()
    const dispatch = vi.spyOn(link, 'dispatchEvent')
    const ids = { elementByIndex: vi.fn(() => link) } as unknown as ElementIds

    const result = await runAction('browser_click', { index: 1 }, {
      ids,
      budget: { maxItems: 20, maxForms: 10, maxChars: 2_000 },
    })

    expect(result.navigationPending).toBeUndefined()
    expect(dispatch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(link.click).toHaveBeenCalledOnce()
  })
})
