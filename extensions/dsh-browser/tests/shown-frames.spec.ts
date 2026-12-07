// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { listTabFrames } from '../src/background/frames.ts'

afterEach(() => { vi.unstubAllGlobals() })

it('leaves out the pages Chrome only prepared or kept in the tab', async () => {
  const frame = (frameId: number, url: string, documentLifecycle?: string, parentFrameId = -1): object => ({ frameId, parentFrameId, documentId: url, url, documentLifecycle })
  vi.stubGlobal('chrome', { webNavigation: { getAllFrames: async () => [
    frame(7, 'https://www.google.com/search/warmup.html', 'prerender'),
    frame(0, 'http://localhost:5173/', 'active'),
    frame(3, 'http://localhost:5173/inner', undefined, 0),
    frame(9, 'https://before.example/', 'cached'),
  ] } })
  expect((await listTabFrames(1, undefined)).map((each) => each.url)).toEqual(['http://localhost:5173/', 'http://localhost:5173/inner'])
})
