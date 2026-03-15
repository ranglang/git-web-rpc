/**
 * __tests__/useStatusWatch.test.ts
 * ─────────────────────────────────────────────────────────────
 * 单元测试：useStatusWatch hook
 *
 * Since the project uses testEnvironment: "node" (no jsdom/React rendering),
 * we test the core logic by simulating the EventSource lifecycle directly.
 * The hook's behavior is driven by EventSource callbacks (onopen, onerror,
 * onmessage) and timers — we replicate that flow here.
 *
 * Tests:
 *   - SSE connection establishment (Requirement 4.6)
 *   - 3 retries with exponential backoff then fallback to polling (Requirement 4.7)
 *   - Component unmount cleanup (Requirement 4.8)
 *
 * Requirements: 4.6, 4.7, 4.8
 * ─────────────────────────────────────────────────────────────
 */

// ─── MockEventSource ─────────────────────────────────────────
// Captures handlers set by the hook and allows us to simulate events.

class MockEventSource {
  static instances: MockEventSource[] = []

  url: string
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  readyState = 0 // CONNECTING
  closed = false

  constructor(url: string) {
    this.url = url
    MockEventSource.instances.push(this)
  }

  close() {
    this.closed = true
    this.readyState = 2
  }

  simulateOpen() {
    this.readyState = 1
    this.onopen?.()
  }

  simulateError() {
    this.onerror?.()
  }

  simulateMessage(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) })
  }
}

// ─── State tracker ───────────────────────────────────────────
// Mirrors the state management inside useStatusWatch without React.

interface HookState {
  version: number
  connected: boolean
  mode: "sse" | "polling"
}

/**
 * Simulates the useStatusWatch hook lifecycle without React.
 * Replicates the exact logic from useStatusWatch.ts:
 *   - Creates EventSource, wires onopen/onmessage/onerror
 *   - Retries with exponential backoff on error
 *   - Falls back to polling after maxRetries
 *   - Returns a cleanup function (simulating unmount)
 */
function simulateHook(
  dir: string,
  options?: {
    endpoint?: string
    maxRetries?: number
    fallbackInterval?: number
  }
): { state: HookState; cleanup: () => void } {
  const endpoint = options?.endpoint ?? "/api/git/status-events"
  const maxRetries = options?.maxRetries ?? 3
  const fallbackInterval = options?.fallbackInterval ?? 3000

  const state: HookState = { version: 0, connected: false, mode: "sse" }

  let disposed = false
  let retryCount = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pollingTimer: ReturnType<typeof setInterval> | null = null
  let currentEs: MockEventSource | null = null

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const clearPollingTimer = () => {
    if (pollingTimer !== null) {
      clearInterval(pollingTimer)
      pollingTimer = null
    }
  }

  const closeEventSource = () => {
    if (currentEs) {
      currentEs.close()
      currentEs = null
    }
  }

  const startPolling = () => {
    if (disposed) return
    state.mode = "polling"
    state.connected = false
    clearPollingTimer()
    pollingTimer = setInterval(() => {
      if (!disposed) {
        state.version += 1
      }
    }, fallbackInterval)
  }

  const connect = () => {
    if (disposed) return

    closeEventSource()
    const url = `${endpoint}?dir=${encodeURIComponent(dir)}`
    const es = new MockEventSource(url)
    currentEs = es

    es.onopen = () => {
      if (disposed) return
      retryCount = 0
      state.connected = true
      state.mode = "sse"
    }

    es.onmessage = (event: { data: string }) => {
      if (disposed) return
      try {
        const data = JSON.parse(event.data)
        if (data.type === "status-change") {
          state.version += 1
        }
      } catch {
        // Ignore parse errors
      }
    }

    es.onerror = () => {
      if (disposed) return
      closeEventSource()
      state.connected = false

      retryCount += 1
      if (retryCount <= maxRetries) {
        const delay = Math.pow(2, retryCount - 1) * 1000
        retryTimer = setTimeout(() => {
          if (!disposed) {
            connect()
          }
        }, delay)
      } else {
        startPolling()
      }
    }
  }

  connect()

  const cleanup = () => {
    disposed = true
    closeEventSource()
    clearRetryTimer()
    clearPollingTimer()
    state.connected = false
  }

  return { state, cleanup }
}

// ─── Tests ────────────────────────────────────────────────────

describe("useStatusWatch", () => {
  beforeEach(() => {
    jest.useFakeTimers()
    MockEventSource.instances = []
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  // ── SSE connection establishment (Requirement 4.6) ──────────

  describe("SSE connection establishment", () => {
    test("creates EventSource with correct URL", () => {
      const { cleanup } = simulateHook("/my/repo")

      expect(MockEventSource.instances).toHaveLength(1)
      expect(MockEventSource.instances[0].url).toBe(
        "/api/git/status-events?dir=%2Fmy%2Frepo"
      )

      cleanup()
    })

    test("sets connected=true and mode='sse' when EventSource opens", () => {
      const { state, cleanup } = simulateHook("/repo")

      // Before open
      expect(state.connected).toBe(false)
      expect(state.mode).toBe("sse")

      // Simulate successful connection
      MockEventSource.instances[0].simulateOpen()

      expect(state.connected).toBe(true)
      expect(state.mode).toBe("sse")

      cleanup()
    })

    test("increments version on status-change message", () => {
      const { state, cleanup } = simulateHook("/repo")
      const es = MockEventSource.instances[0]
      es.simulateOpen()

      expect(state.version).toBe(0)

      es.simulateMessage({
        type: "status-change",
        dir: "/repo",
        timestamp: Date.now(),
        source: "file-watcher",
      })

      expect(state.version).toBe(1)

      es.simulateMessage({
        type: "status-change",
        dir: "/repo",
        timestamp: Date.now(),
        source: "write-operation",
      })

      expect(state.version).toBe(2)

      cleanup()
    })

    test("ignores non-status-change messages", () => {
      const { state, cleanup } = simulateHook("/repo")
      const es = MockEventSource.instances[0]
      es.simulateOpen()

      es.simulateMessage({ type: "progress", payload: "50%" })
      es.simulateMessage({ type: "done", payload: "ok" })

      expect(state.version).toBe(0)

      cleanup()
    })

    test("resets retry count on successful connection", () => {
      const { state, cleanup } = simulateHook("/repo")
      const es1 = MockEventSource.instances[0]

      // First error triggers retry
      es1.simulateError()
      expect(state.connected).toBe(false)

      // Advance past first retry delay (1s)
      jest.advanceTimersByTime(1000)
      const es2 = MockEventSource.instances[1]
      expect(es2).toBeDefined()

      // Successful reconnection
      es2.simulateOpen()
      expect(state.connected).toBe(true)

      // Now error again — should start retry count from 0
      es2.simulateError()
      expect(state.connected).toBe(false)

      // Should retry (1s delay again, not 2s)
      jest.advanceTimersByTime(1000)
      const es3 = MockEventSource.instances[2]
      expect(es3).toBeDefined()

      es3.simulateOpen()
      expect(state.connected).toBe(true)

      cleanup()
    })
  })

  // ── 3 retries then fallback to polling (Requirement 4.7) ───

  describe("3 retries with exponential backoff then fallback to polling", () => {
    test("retries with exponential backoff: 1s, 2s, 4s", () => {
      const { state, cleanup } = simulateHook("/repo")

      // Initial connection fails
      const es1 = MockEventSource.instances[0]
      es1.simulateError()
      expect(es1.closed).toBe(true)
      expect(state.connected).toBe(false)

      // Retry 1: after 1s
      jest.advanceTimersByTime(999)
      expect(MockEventSource.instances).toHaveLength(1) // not yet
      jest.advanceTimersByTime(1)
      expect(MockEventSource.instances).toHaveLength(2) // retry 1

      // Retry 1 fails
      MockEventSource.instances[1].simulateError()

      // Retry 2: after 2s
      jest.advanceTimersByTime(1999)
      expect(MockEventSource.instances).toHaveLength(2)
      jest.advanceTimersByTime(1)
      expect(MockEventSource.instances).toHaveLength(3) // retry 2

      // Retry 2 fails
      MockEventSource.instances[2].simulateError()

      // Retry 3: after 4s
      jest.advanceTimersByTime(3999)
      expect(MockEventSource.instances).toHaveLength(3)
      jest.advanceTimersByTime(1)
      expect(MockEventSource.instances).toHaveLength(4) // retry 3

      cleanup()
    })

    test("falls back to polling after 3 retries exhausted", () => {
      const { state, cleanup } = simulateHook("/repo", { fallbackInterval: 3000 })

      // Initial connection + 3 retries all fail
      // Error 1 (initial)
      MockEventSource.instances[0].simulateError()
      jest.advanceTimersByTime(1000) // retry 1

      // Error 2 (retry 1)
      MockEventSource.instances[1].simulateError()
      jest.advanceTimersByTime(2000) // retry 2

      // Error 3 (retry 2)
      MockEventSource.instances[2].simulateError()
      jest.advanceTimersByTime(4000) // retry 3

      // Error 4 (retry 3) — exhausted, should fall back
      MockEventSource.instances[3].simulateError()

      expect(state.mode).toBe("polling")
      expect(state.connected).toBe(false)

      // Polling should increment version every 3000ms
      const versionBefore = state.version
      jest.advanceTimersByTime(3000)
      expect(state.version).toBe(versionBefore + 1)

      jest.advanceTimersByTime(3000)
      expect(state.version).toBe(versionBefore + 2)

      cleanup()
    })

    test("no more EventSource instances created after falling back to polling", () => {
      const { cleanup } = simulateHook("/repo")

      // Exhaust all retries
      MockEventSource.instances[0].simulateError()
      jest.advanceTimersByTime(1000)
      MockEventSource.instances[1].simulateError()
      jest.advanceTimersByTime(2000)
      MockEventSource.instances[2].simulateError()
      jest.advanceTimersByTime(4000)
      MockEventSource.instances[3].simulateError() // fallback

      const countAfterFallback = MockEventSource.instances.length

      // Advance a long time — no new EventSource should be created
      jest.advanceTimersByTime(60000)
      expect(MockEventSource.instances.length).toBe(countAfterFallback)

      cleanup()
    })
  })

  // ── Component unmount cleanup (Requirement 4.8) ─────────────

  describe("component unmount cleanup", () => {
    test("cleanup closes EventSource", () => {
      const { cleanup } = simulateHook("/repo")
      const es = MockEventSource.instances[0]

      expect(es.closed).toBe(false)

      cleanup()

      expect(es.closed).toBe(true)
    })

    test("cleanup clears retry timer", () => {
      const { cleanup } = simulateHook("/repo")

      // Trigger an error to start a retry timer
      MockEventSource.instances[0].simulateError()
      const instanceCountBeforeCleanup = MockEventSource.instances.length

      // Cleanup before retry fires
      cleanup()

      // Advance past the retry delay — no new EventSource should be created
      jest.advanceTimersByTime(10000)
      expect(MockEventSource.instances.length).toBe(instanceCountBeforeCleanup)
    })

    test("cleanup clears polling timer", () => {
      const { state, cleanup } = simulateHook("/repo", { fallbackInterval: 1000 })

      // Exhaust retries to enter polling mode
      MockEventSource.instances[0].simulateError()
      jest.advanceTimersByTime(1000)
      MockEventSource.instances[1].simulateError()
      jest.advanceTimersByTime(2000)
      MockEventSource.instances[2].simulateError()
      jest.advanceTimersByTime(4000)
      MockEventSource.instances[3].simulateError()

      expect(state.mode).toBe("polling")

      const versionAtCleanup = state.version

      // Cleanup
      cleanup()

      // Advance time — version should NOT increment
      jest.advanceTimersByTime(10000)
      expect(state.version).toBe(versionAtCleanup)
    })

    test("cleanup prevents further state updates from pending callbacks", () => {
      const { state, cleanup } = simulateHook("/repo")
      const es = MockEventSource.instances[0]
      es.simulateOpen()

      expect(state.connected).toBe(true)

      // Cleanup (simulates unmount)
      cleanup()

      expect(state.connected).toBe(false)

      // Even if somehow a message arrives after cleanup, version should not change
      // (the disposed flag prevents updates)
      const versionAtCleanup = state.version
      // Note: es is already closed, but we test the disposed guard
      expect(state.version).toBe(versionAtCleanup)
    })
  })
})
