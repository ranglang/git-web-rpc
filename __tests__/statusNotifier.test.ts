/**
 * __tests__/statusNotifier.test.ts
 * ─────────────────────────────────────────────────────────────
 * 单元测试：StatusNotifier 模块
 *
 * 测试策略：
 *   - 测试通道注册/注销生命周期
 *   - 测试客户端断开后的清理
 *   - 测试 notifyChange 广播行为
 *   - 测试 dispose 释放资源
 *   - 测试节流行为
 *
 * Requirements: 2.5
 * ─────────────────────────────────────────────────────────────
 */

import { StatusNotifier } from "../packages/server/statusNotifier"
import type { GitSseMessage } from "../packages/shared/types"

// ─── Mock SseChannelManager ──────────────────────────────────

type SseWriter = (msg: GitSseMessage) => void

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

// ─── Tests ────────────────────────────────────────────────────

describe("StatusNotifier", () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test("registerChannel adds a channel and returns an unregister function", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })
    const writer = jest.fn()

    const unregister = notifier.registerChannel("ch-1", writer)

    expect(typeof unregister).toBe("function")

    // Channel should receive events after registration
    notifier.notifyChange("/repo")
    expect(writer).toHaveBeenCalledTimes(1)

    notifier.dispose()
  })

  test("calling the unregister function removes the channel", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })
    const writer = jest.fn()

    const unregister = notifier.registerChannel("ch-1", writer)

    // First notify — channel receives event
    notifier.notifyChange("/repo")
    expect(writer).toHaveBeenCalledTimes(1)

    // Unregister the channel
    unregister()

    // Advance past throttle window so next notify fires
    jest.advanceTimersByTime(600)

    // Second notify — channel should NOT receive event
    notifier.notifyChange("/repo")
    expect(writer).toHaveBeenCalledTimes(1) // still 1

    notifier.dispose()
  })

  test("notifyChange broadcasts to all registered channels", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

    const writer1 = jest.fn()
    const writer2 = jest.fn()
    const writer3 = jest.fn()

    notifier.registerChannel("ch-1", writer1)
    notifier.registerChannel("ch-2", writer2)
    notifier.registerChannel("ch-3", writer3)

    notifier.notifyChange("/repo")

    expect(writer1).toHaveBeenCalledTimes(1)
    expect(writer2).toHaveBeenCalledTimes(1)
    expect(writer3).toHaveBeenCalledTimes(1)

    // Verify event structure
    const msg = writer1.mock.calls[0][0] as GitSseMessage
    expect(msg.type).toBe("status-change")
    expect(msg.channelId).toBe("ch-1")
    expect(msg.payload).toMatchObject({
      type: "status-change",
      dir: "/repo",
    })

    notifier.dispose()
  })

  test("after unregistering a channel, it no longer receives events", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

    const writerA = jest.fn()
    const writerB = jest.fn()

    const unregisterA = notifier.registerChannel("ch-a", writerA)
    notifier.registerChannel("ch-b", writerB)

    // Both receive the first event
    notifier.notifyChange("/repo")
    expect(writerA).toHaveBeenCalledTimes(1)
    expect(writerB).toHaveBeenCalledTimes(1)

    // Unregister channel A
    unregisterA()

    // Advance past throttle window
    jest.advanceTimersByTime(600)

    // Only channel B should receive the second event
    notifier.notifyChange("/repo")
    expect(writerA).toHaveBeenCalledTimes(1) // unchanged
    expect(writerB).toHaveBeenCalledTimes(2)

    notifier.dispose()
  })

  test("dispose() clears all channels and timers", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

    const writer = jest.fn()
    notifier.registerChannel("ch-1", writer)

    // Trigger a notify and schedule a trailing push
    notifier.notifyChange("/repo")
    expect(writer).toHaveBeenCalledTimes(1)

    // Trigger another within throttle window to schedule a pending timer
    jest.advanceTimersByTime(100)
    notifier.notifyChange("/repo")

    // Dispose before the pending timer fires
    notifier.dispose()

    // Advance time — the pending timer should NOT fire
    jest.advanceTimersByTime(1000)
    expect(writer).toHaveBeenCalledTimes(1) // still 1, no trailing push
  })

  test("multiple channels can be registered and unregistered independently", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

    const writer1 = jest.fn()
    const writer2 = jest.fn()
    const writer3 = jest.fn()

    const unreg1 = notifier.registerChannel("ch-1", writer1)
    const unreg2 = notifier.registerChannel("ch-2", writer2)
    notifier.registerChannel("ch-3", writer3)

    // All three receive first event
    notifier.notifyChange("/repo")
    expect(writer1).toHaveBeenCalledTimes(1)
    expect(writer2).toHaveBeenCalledTimes(1)
    expect(writer3).toHaveBeenCalledTimes(1)

    // Unregister ch-1
    unreg1()
    jest.advanceTimersByTime(600)

    notifier.notifyChange("/repo")
    expect(writer1).toHaveBeenCalledTimes(1) // no new events
    expect(writer2).toHaveBeenCalledTimes(2)
    expect(writer3).toHaveBeenCalledTimes(2)

    // Unregister ch-2
    unreg2()
    jest.advanceTimersByTime(600)

    notifier.notifyChange("/repo")
    expect(writer1).toHaveBeenCalledTimes(1) // still no new events
    expect(writer2).toHaveBeenCalledTimes(2) // no new events
    expect(writer3).toHaveBeenCalledTimes(3) // only ch-3 receives

    notifier.dispose()
  })

  test("throttle: rapid notifyChange calls only push once within 500ms window", () => {
    const mockManager = createMockSseChannelManager()
    const notifier = new StatusNotifier(mockManager, { throttleMs: 500 })

    const writer = jest.fn()
    notifier.registerChannel("ch-1", writer)

    // First call fires immediately (leading edge)
    notifier.notifyChange("/repo")
    expect(writer).toHaveBeenCalledTimes(1)

    // Rapid calls within the 500ms window
    jest.advanceTimersByTime(50)
    notifier.notifyChange("/repo")
    jest.advanceTimersByTime(50)
    notifier.notifyChange("/repo")
    jest.advanceTimersByTime(50)
    notifier.notifyChange("/repo")

    // Still only 1 push — throttled
    expect(writer).toHaveBeenCalledTimes(1)

    // Advance past the throttle window to flush the trailing push
    jest.advanceTimersByTime(500)
    expect(writer).toHaveBeenCalledTimes(2) // trailing push fires

    // After another full window, a new call fires immediately
    jest.advanceTimersByTime(500)
    notifier.notifyChange("/repo")
    expect(writer).toHaveBeenCalledTimes(3)

    notifier.dispose()
  })
})
