/**
 * __tests__/statusNotifier.property.test.ts
 * ─────────────────────────────────────────────────────────────
 * 属性测试：StatusNotifier 模块
 *
 * Property 3: 广播完整性
 * Validates: Requirements 2.3, 2.4
 * ─────────────────────────────────────────────────────────────
 */

import * as fc from "fast-check"
import { StatusNotifier } from "../packages/server/statusNotifier"
import type { GitSseMessage } from "../packages/shared/types"

// ─── Mock SseChannelManager ──────────────────────────────────

type SseWriter = (msg: GitSseMessage) => void

interface MockChannel {
  channelId: string
  writer: jest.Mock
  messages: GitSseMessage[]
}

function createMockSseChannelManager() {
  const channels = new Map<string, SseWriter>()

  return {
    register(channelId: string, writer: SseWriter): () => void {
      channels.set(channelId, writer)
      return () => {
        channels.delete(channelId)
      }
    },
    send(channelId: string, msg: GitSseMessage): void {
      const writer = channels.get(channelId)
      if (writer) writer(msg)
    },
    hasChennel(channelId: string): boolean {
      return channels.has(channelId)
    },
    _channels: channels,
  }
}

// ─── Generators ───────────────────────────────────────────────

/** Generate a random channel ID */
const channelIdArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{2,15}$/)

/** Generate a random directory path */
const dirPathArb = fc
  .array(fc.constantFrom("repo", "project", "workspace", "app", "lib", "src", "packages"), {
    minLength: 1,
    maxLength: 4,
  })
  .map((segments) => "/" + segments.join("/"))

/** Generate a unique set of channel IDs (1-10) */
const channelSetArb = fc
  .uniqueArray(channelIdArb, { minLength: 1, maxLength: 10 })

// ─── Property Tests ───────────────────────────────────────────

describe("Feature: git-status-watch, Property 3: 广播完整性", () => {
  /**
   * **Validates: Requirements 2.3, 2.4**
   *
   * For any set of K registered SSE channels (K >= 1) and any single
   * notifyChange(dir) call, ALL K channels should receive exactly one
   * status-change event containing the correct directory path `dir`.
   */
  it("all registered channels receive exactly one status-change event with correct dir", () => {
    fc.assert(
      fc.property(channelSetArb, dirPathArb, (channelIds, dir) => {
        const mockManager = createMockSseChannelManager()
        const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

        // Track messages received by each channel
        const received: Map<string, GitSseMessage[]> = new Map()

        // Register all channels with mock writers
        const unregisterFns: (() => void)[] = []
        for (const channelId of channelIds) {
          const messages: GitSseMessage[] = []
          received.set(channelId, messages)

          const writer = jest.fn((msg: GitSseMessage) => {
            messages.push(msg)
          })

          const unregister = notifier.registerChannel(channelId, writer)
          unregisterFns.push(unregister)
        }

        // Call notifyChange — first call fires immediately (leading edge of throttle)
        notifier.notifyChange(dir)

        // Verify ALL channels received exactly one event
        for (const channelId of channelIds) {
          const msgs = received.get(channelId)!
          expect(msgs).toHaveLength(1)

          // Verify the event has correct type and dir
          const msg = msgs[0]
          expect(msg.type).toBe("status-change")
          expect(msg.channelId).toBe(channelId)
          expect(msg.payload).toMatchObject({
            type: "status-change",
            dir,
          })
        }

        // Cleanup
        for (const unregister of unregisterFns) {
          unregister()
        }
        notifier.dispose()
      }),
      { numRuns: 100 }
    )
  })
})

// ─── Property 4: 故障通道隔离 ─────────────────────────────────

describe("Feature: git-status-watch, Property 4: 故障通道隔离", () => {
  /**
   * **Validates: Requirements 2.6**
   *
   * For any set of SSE channels, when one channel's writer throws an error,
   * the remaining channels should still receive subsequent status-change events.
   * The faulty channel should be removed after the first broadcast failure.
   */

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it("faulty channel is removed and healthy channels continue receiving events", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(channelIdArb, { minLength: 2, maxLength: 10 }),
        dirPathArb,
        (channelIds, dir) => {
          // Pick a random faulty channel index
          const faultyIndex = Math.floor(Math.random() * channelIds.length)
          const faultyId = channelIds[faultyIndex]

          const mockManager = createMockSseChannelManager()
          const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

          // Track messages received by each channel
          const received = new Map<string, GitSseMessage[]>()
          const unregisterFns: (() => void)[] = []

          for (let i = 0; i < channelIds.length; i++) {
            const channelId = channelIds[i]
            const messages: GitSseMessage[] = []
            received.set(channelId, messages)

            let writer: (msg: GitSseMessage) => void
            if (i === faultyIndex) {
              // Faulty writer: records the message then throws
              writer = (msg: GitSseMessage) => {
                messages.push(msg)
                throw new Error(`Channel ${channelId} write failure`)
              }
            } else {
              // Healthy writer: just records the message
              writer = (msg: GitSseMessage) => {
                messages.push(msg)
              }
            }

            const unregister = notifier.registerChannel(channelId, writer)
            unregisterFns.push(unregister)
          }

          // ── First broadcast: fires immediately (leading edge of throttle)
          notifier.notifyChange(dir)

          // ── Advance timers past the throttle window
          jest.advanceTimersByTime(600)

          // ── Second broadcast: fires immediately since throttle window has passed
          notifier.notifyChange(dir)

          // ── Assertions ──

          // 1. All healthy channels received events from BOTH broadcasts
          for (let i = 0; i < channelIds.length; i++) {
            if (i === faultyIndex) continue
            const channelId = channelIds[i]
            const msgs = received.get(channelId)!
            expect(msgs).toHaveLength(2)

            // Both events should have correct type and dir
            for (const msg of msgs) {
              expect(msg.type).toBe("status-change")
              expect(msg.channelId).toBe(channelId)
              expect(msg.payload).toMatchObject({
                type: "status-change",
                dir,
              })
            }
          }

          // 2. The faulty channel only received the first event (before it threw)
          const faultyMsgs = received.get(faultyId)!
          expect(faultyMsgs).toHaveLength(1)
          expect(faultyMsgs[0].type).toBe("status-change")
          expect(faultyMsgs[0].payload).toMatchObject({
            type: "status-change",
            dir,
          })

          // Cleanup
          for (const unregister of unregisterFns) {
            unregister()
          }
          notifier.dispose()
        }
      ),
      { numRuns: 100 }
    )
  })
})


// ─── Property 7: 推送节流 ─────────────────────────────────────

describe("Feature: git-status-watch, Property 7: 推送节流", () => {
  /**
   * **Validates: Requirements 6.2, 6.3**
   *
   * For any sequence of notifyChange calls on the same directory within
   * random time intervals, the StatusNotifier should push at most one
   * status-change event per 500ms window. That is, consecutive message
   * timestamps should be at least 500ms apart.
   */

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /** Generate a sequence of delays (0-200ms each), length 2-20 */
  const delaySequenceArb = fc.array(fc.integer({ min: 0, max: 200 }), {
    minLength: 2,
    maxLength: 20,
  })

  it("within any 500ms window, at most 1 event is pushed to a channel", () => {
    fc.assert(
      fc.property(delaySequenceArb, dirPathArb, (delays, dir) => {
        const mockManager = createMockSseChannelManager()
        const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

        // Track timestamps when messages are received
        const receivedTimestamps: number[] = []

        const writer = jest.fn((_msg: GitSseMessage) => {
          receivedTimestamps.push(Date.now())
        })

        const unregister = notifier.registerChannel("test-channel", writer)

        // Fire notifyChange calls with the generated delays
        for (const delay of delays) {
          jest.advanceTimersByTime(delay)
          notifier.notifyChange(dir)
        }

        // Advance time well past the throttle window to flush any pending timers
        jest.advanceTimersByTime(1000)

        // Verify: consecutive message timestamps must be at least 500ms apart
        for (let i = 1; i < receivedTimestamps.length; i++) {
          const gap = receivedTimestamps[i] - receivedTimestamps[i - 1]
          expect(gap).toBeGreaterThanOrEqual(500)
        }

        // Also verify we received at least 1 message (the first call always fires)
        expect(receivedTimestamps.length).toBeGreaterThanOrEqual(1)

        // Cleanup
        unregister()
        notifier.dispose()
      }),
      { numRuns: 100 }
    )
  })
})
