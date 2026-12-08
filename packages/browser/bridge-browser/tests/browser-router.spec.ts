import { describe, expect, it, vi } from 'vitest'
import { BrowserChoices, type ChoiceInput } from '../src/browser-choice.ts'
import { BrowserRouter, type UserBrowserRelay } from '../src/browser-router.ts'
import { worksWithoutAsking } from '../src/dsh-permissions.ts'

const LOCAL = 'http://localhost:5173/'
const PUBLIC = 'https://example.com/'

describe('which browser a page opens in', () => {
  const input = (over: Partial<ChoiceInput>): ChoiceInput => ({
    name: 'browser_open_tab', args: { url: LOCAL }, lineage: ['s'], boundToUser: false, userReachable: true, ownAvailable: true, ...over,
  })

  it('takes the agent\'s word, remembers it, and keeps the option from the extension', () => {
    const choices = new BrowserChoices()
    expect(choices.decide(input({ args: { url: LOCAL, browser: 'user' } }))).toEqual({ browser: 'user', args: { url: LOCAL } })
    expect(choices.decide(input({})).browser).toBe('user')
    expect(choices.decide(input({ args: { url: PUBLIC, browser: 'own' } })).browser).toBe('own')
    expect(choices.decide(input({ name: 'browser_click', args: { index: 1 } })).browser).toBe('own')
    expect(choices.decide(input({ args: { url: PUBLIC } })).browser).toBe('own')
  })

  it('without a word: localhost in the own browser, other sites in the user\'s when it can be reached', () => {
    const open = (over: Partial<ChoiceInput>): string => new BrowserChoices().decide(input(over)).browser
    expect(open({})).toBe('own')
    expect(open({ args: { url: PUBLIC } })).toBe('user')
    expect(open({ args: { url: PUBLIC }, userReachable: false })).toBe('own')
    expect(open({ ownAvailable: false })).toBe('user')
    expect(open({ boundToUser: true })).toBe('user')
    expect(open({ name: 'browser_snapshot', args: {} })).toBe('user')
    expect(open({ name: 'browser_snapshot', args: {}, userReachable: false })).toBe('own')
  })

  it('a subagent starts where its parent works and moves only itself', () => {
    const choices = new BrowserChoices()
    choices.decide(input({ lineage: ['parent'], args: { url: LOCAL, browser: 'own' } }))
    const child = { name: 'browser_snapshot', args: {}, lineage: ['child', 'parent'] }
    expect(choices.decide(input(child)).browser).toBe('own')
    choices.decide(input({ ...child, name: 'browser_open_tab', args: { url: PUBLIC, browser: 'user' } }))
    expect(choices.decide(input(child)).browser).toBe('user')
    expect(choices.decide(input({ ...child, lineage: ['parent'] })).browser).toBe('own')
  })
})

describe('BrowserRouter', () => {
  const setup = (relay?: Partial<UserBrowserRelay>, problem?: string) => {
    const running = new Set<string>()
    const own = {
      unavailable: async () => problem, has: (id: string) => running.has(id),
      open: vi.fn(async (id: string) => { running.add(id); return `own-${id}` }), use: () => () => {},
    }
    const router = new BrowserRouter({
      own: own as never, parentOf: id => id === 'child' ? 's' : undefined,
      relay: () => relay === undefined ? undefined : { status: async () => ({ connected: true, ports: [] }), opensLocalPort: async () => false, send: async () => ({ ok: true }), ...relay },
    })
    const route = (name: string, args: Record<string, unknown> = {}, over: object = {}) =>
      router.route({ name, args, sessionId: 's', boundToUser: false, userConnected: false, ...over })
    return { own, route }
  }

  it('starts one browser per conversation, shared with its subagents, and only by opening a page', async () => {
    const { own, route } = setup()
    await expect(route('browser_snapshot')).rejects.toThrow(/browser_open_tab/u)
    expect(await route('browser_open_tab', { url: LOCAL })).toMatchObject({ to: 'own', clientId: 'own-s', note: expect.stringContaining('your own browser') })
    const child = await route('browser_snapshot', {}, { sessionId: 'child' })
    expect(child).toMatchObject({ to: 'own', clientId: 'own-s' })
    expect(child).not.toHaveProperty('note')
    expect(own.open).toHaveBeenLastCalledWith('s')
  })

  it('points to the own browser when the user\'s is not connected', async () => {
    const { route } = setup()
    await expect(route('browser_open_tab', { url: PUBLIC, browser: 'user' })).rejects.toThrow(/browser: "own"/u)
    const closed = setup({ status: async () => ({ connected: false, ports: [], refused: 'not shared with box' }) })
    await expect(closed.route('browser_open_tab', { url: PUBLIC, browser: 'user' })).rejects.toThrow(/not shared with box/u)
    const fresh = setup({ status: async () => ({ connected: false, ports: [] }) })
    expect((await fresh.route('browser_open_tab', { url: PUBLIC })).to).toBe('own')
  })

  it('uses the user\'s browser on the other computer, except for this machine\'s own pages', async () => {
    const { route } = setup({ opensLocalPort: async port => port === 8080 })
    expect(await route('browser_open_tab', { url: PUBLIC, browser: 'user' })).toMatchObject({ to: 'relay', args: { url: PUBLIC } })
    await expect(route('browser_open_tab', { url: LOCAL, browser: 'user' })).rejects.toThrow(/another computer/u)
    expect((await route('browser_open_tab', { url: 'http://localhost:8080/', browser: 'user' })).to).toBe('relay')
    await expect(route('browser_watch')).rejects.toThrow(/another computer/u)
    await expect(route('browser_upload', { paths: ['/etc/hosts'] })).rejects.toThrow(/cannot read this machine's files/u)
    // A browser connected right here comes first.
    expect((await route('browser_open_tab', { url: PUBLIC, browser: 'user' }, { userConnected: true })).to).toBe('user')
  })
})

describe('DSH\'s permission menu', () => {
  const presets = (name: string, spec?: object) => ({
    current: () => name,
    resolve: (asked: string) => { if (spec === undefined || asked !== name) throw new Error('unknown'); return spec },
  })
  it('Auto and Full access work without asking; "never ask" inside a sandbox does not count', () => {
    expect(worksWithoutAsking(presets('auto'), {})).toBe(true)
    expect(worksWithoutAsking(presets('full', { sandbox: 'danger-full-access', approval: 'never' }), {})).toBe(true)
    expect(worksWithoutAsking(presets('child', { sandbox: 'workspace-write', approval: 'never' }), {})).toBe(false)
    expect(worksWithoutAsking(presets('ask', { sandbox: 'danger-full-access', approval: 'on-request' }), {})).toBe(false)
    expect(worksWithoutAsking(presets('custom'), {})).toBe(false)
    expect(worksWithoutAsking(presets('auto'), undefined)).toBe(false)
    expect(worksWithoutAsking(undefined, {})).toBe(false)
  })
})
