/**
 * jsdom test setup: jsdom has no layout engine, so getBoundingClientRect
 * returns all zeros (which the visibility filter reads as hidden), and it
 * does not implement CSS.escape. Stub both with browser-equivalent behavior.
 *
 * Intervals end with the test that started them: a background that was left
 * awake would go on ticking, and fail the run once `chrome` is gone.
 */

import { afterEach } from 'vitest'

const realSetInterval = globalThis.setInterval
const intervals: Array<ReturnType<typeof setInterval>> = []
globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
  const handle = realSetInterval(...args)
  intervals.push(handle)
  return handle
}) as typeof setInterval
afterEach(() => {
  for (const handle of intervals.splice(0)) clearInterval(handle)
})

const FAKE_RECT: DOMRect = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 200,
  bottom: 40,
  width: 200,
  height: 40,
  toJSON: () => ({}),
}

Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
  configurable: true,
  value: function getBoundingClientRect(this: Element): DOMRect {
    return FAKE_RECT
  },
})

Object.defineProperty(globalThis, 'CSS', {
  configurable: true,
  value: {
    escape(value: string): string {
      return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`)
    },
  },
})
