// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { needsNoCard, ownBrowserConfig, ownBrowserSettings } from '../src/background/own-browser.ts'
import { ApprovalCoordinator } from '../src/background/approval-coordinator.ts'
import { hostApprovalReason } from '../src/background/approval-notifications.ts'

const ENTRY = { bridgeUrl: 'ws://127.0.0.1:4100/ext/bridge', clientId: 'own-0123456789abcdef' }

describe('the agent\'s own browser', () => {
  it('is recognized by its manifest entry only, on loopback only', () => {
    expect(ownBrowserConfig({ name: 'x', dsh_own_browser: ENTRY })).toEqual(ENTRY)
    expect(ownBrowserConfig({ name: 'x' })).toBeUndefined()
    expect(ownBrowserConfig({ dsh_own_browser: { ...ENTRY, bridgeUrl: 'ws://evil.example/ext/bridge' } })).toBeUndefined()
    expect(ownBrowserConfig({ dsh_own_browser: { ...ENTRY, clientId: 'chrome-0123456789' } })).toBeUndefined()
  })

  it('dials the bridge that started it', () => {
    expect(ownBrowserSettings({ bridgeUrl: 'ws://other', token: 't', sharePageContent: 'ask' }, ENTRY))
      .toMatchObject({ bridgeUrl: ENTRY.bridgeUrl, token: '', sharePageContent: 'auto' })
  })

  it('shows no card for its own tabs and its own machine\'s pages, and one for everything else', () => {
    const action = { action: 'browser_click', origins: ['http://localhost:5173'] }
    expect(needsNoCard(action)).toBe(true)
    expect(needsNoCard({ action: 'browser_list_tabs', origins: [] })).toBe(true)
    expect(needsNoCard({ ...action, origins: ['http://localhost:5173', 'https://example.com'] })).toBe(false)
    expect(needsNoCard({ ...action, origins: [] })).toBe(false)
    expect(needsNoCard({ ...action, forced: true })).toBe(false)
    expect(needsNoCard({ ...action, perCallOnly: true })).toBe(false)
    expect(needsNoCard({ action: 'browser_list_tabs', origins: [], forced: true })).toBe(false)
  })

  it('lets DSH answer every card, since no side panel ever opens there', async () => {
    const forced = { kind: 'action', action: 'browser_click', summary: 'Click', origins: ['https://example.com'], canTrust: false, forced: true, binding: 'b'.repeat(64) } as never
    expect(hostApprovalReason({ ...forced as object, id: '1' } as never)).toBeUndefined()
    expect(hostApprovalReason({ ...forced as object, id: '1' } as never, true)).toContain('agent\'s own browser')
    const ids: string[] = []
    const callbacks = { deliver: () => false, notify: () => {}, clearNotification: () => {}, resolved: () => {}, background: ({ request }: { request: { id: string } }) => { ids.push(request.id) } }
    const own = new ApprovalCoordinator(callbacks, 1000, () => 1000, Date.now, true)
    const allowed = own.request(forced, new AbortController().signal, 1)
    expect(own.respondRemote(ids[0]!, 'b'.repeat(64), 'allow-once')).toBe(true)
    expect(await allowed).toEqual({ status: 'decision', decision: 'allow-once' })
    const nobody = own.request(forced, new AbortController().signal, 1)
    own.unanswerable(ids[1]!)
    expect(await nobody).toEqual({ status: 'unavailable' })
    const user = new ApprovalCoordinator(callbacks, 1000, () => 1000)
    void user.request(forced, new AbortController().signal, 1)
    expect(user.respondRemote(ids[2]!, 'b'.repeat(64), 'allow-once')).toBe(false)
    user.cancelAll()
  })
})
