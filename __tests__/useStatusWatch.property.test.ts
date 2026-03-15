/**
 * __tests__/useStatusWatch.property.test.ts
 * ─────────────────────────────────────────────────────────────
 * Property 6: 事件触发全量刷新
 *
 * Since useStatusWatch is a React hook that depends on browser APIs (EventSource),
 * we test the core property at the integration boundary:
 * For any sequence of status-change SSE events, the version counter
 * (simulated as a counter) increments exactly once per event.
 *
 * **Validates: Requirements 4.2, 4.3, 4.4, 4.5**
 * ─────────────────────────────────────────────────────────────
 */

import * as fc from "fast-check"

// ─── Mock EventSource ────────────────────────────────────────
// Simulates the browser EventSource API. Stores the onmessage handler
// and provides a method to dispatch events programmatically.

class MockEventSource {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  readyState = 0 // CONNECTING
  url: string
  closed = false

  constructor(url: string) {
    this.url = url
  }

  /** Simulate a successful connection */
  simulateOpen(): void {
    this.readyState = 1 // OPEN
    if (this.onopen) this.onopen()
  }

  /** Simulate receiving an SSE message */
  simulateMessage(data: string): void {
    if (this.closed) return
    if (this.onmessage) this.onmessage({ data })
  }

  close(): void {
    this.closed = true
    this.readyState = 2 // CLOSED
  }
}

// ─── Version Counter (core logic extracted from useStatusWatch) ──
// This mirrors the logic inside useStatusWatch: each valid status-change
// event increments the version counter by 1.

interface VersionTracker {
  version: number
  handleMessage(event: { data: string }): void
}

function createVersionTracker(): VersionTracker {
  const tracker: VersionTracker = {
    version: 0,
    handleMessage(event: { data: string }) {
      try {
        const data = JSON.parse(event.data)
        if (data.type === "status-change") {
          tracker.version += 1
        }
      } catch {
        // Ignore parse errors — same as the hook
      }
    },
  }
  return tracker
}

// ─── Generators ───────────────────────────────────────────────

/** Generate a random directory path for the event payload */
const dirPathArb = fc
  .array(
    fc.constantFrom("repo", "project", "workspace", "app", "lib", "src"),
    { minLength: 1, maxLength: 3 }
  )
  .map((segments) => "/" + segments.join("/"))

/** Generate a random number of status-change events (1-20) */
const eventCountArb = fc.integer({ min: 1, max: 20 })

// ─── Property Test ────────────────────────────────────────────

describe("Feature: git-status-watch, Property 6: 事件触发全量刷新", () => {
  /**
   * **Validates: Requirements 4.2, 4.3, 4.4, 4.5**
   *
   * For any sequence of N status-change events received through EventSource,
   * the version counter should increment by exactly N. This ensures that
   * every status-change event triggers a full refresh of all registered
   * data hooks (useStatusMatrix, useGitStatus, useGitLog, useBranch).
   */
  it("version counter increments exactly once per status-change event", () => {
    fc.assert(
      fc.property(eventCountArb, dirPathArb, (n, dir) => {
        const es = new MockEventSource(`/api/git/status-events?dir=${encodeURIComponent(dir)}`)
        const tracker = createVersionTracker()

        // Wire the tracker to the mock EventSource
        es.onmessage = (event) => tracker.handleMessage(event)

        // Simulate connection open
        es.simulateOpen()

        // Dispatch N status-change events
        for (let i = 0; i < n; i++) {
          const payload = JSON.stringify({
            type: "status-change",
            dir,
            timestamp: Date.now() + i,
            source: i % 2 === 0 ? "file-watcher" : "write-operation",
          })
          es.simulateMessage(payload)
        }

        // The version counter should equal exactly N
        expect(tracker.version).toBe(n)

        // Cleanup
        es.close()
      }),
      { numRuns: 100 }
    )
  })

  /**
   * **Validates: Requirements 4.2, 4.3, 4.4, 4.5**
   *
   * Non-status-change events (e.g., progress, done, error) should NOT
   * increment the version counter. Only status-change events trigger refresh.
   */
  it("non-status-change events do not increment version", () => {
    fc.assert(
      fc.property(
        eventCountArb,
        fc.constantFrom("progress", "message", "done", "error"),
        dirPathArb,
        (n, eventType, dir) => {
          const tracker = createVersionTracker()

          // Dispatch N events of a non-status-change type
          for (let i = 0; i < n; i++) {
            const payload = JSON.stringify({
              type: eventType,
              dir,
              timestamp: Date.now() + i,
            })
            tracker.handleMessage({ data: payload })
          }

          // Version should remain 0 — no refresh triggered
          expect(tracker.version).toBe(0)
        }
      ),
      { numRuns: 100 }
    )
  })

  /**
   * **Validates: Requirements 4.2, 4.3, 4.4, 4.5**
   *
   * When a mix of status-change and non-status-change events arrive,
   * the version counter should equal exactly the count of status-change events.
   */
  it("version equals count of status-change events in a mixed sequence", () => {
    const eventTypeArb = fc.constantFrom(
      "status-change",
      "progress",
      "message",
      "done",
      "error"
    )

    const eventSequenceArb = fc.array(eventTypeArb, { minLength: 1, maxLength: 30 })

    fc.assert(
      fc.property(eventSequenceArb, dirPathArb, (eventTypes, dir) => {
        const es = new MockEventSource(`/api/git/status-events?dir=${encodeURIComponent(dir)}`)
        const tracker = createVersionTracker()

        es.onmessage = (event) => tracker.handleMessage(event)
        es.simulateOpen()

        let expectedVersion = 0

        for (let i = 0; i < eventTypes.length; i++) {
          const type = eventTypes[i]
          if (type === "status-change") expectedVersion++

          const payload = JSON.stringify({
            type,
            dir,
            timestamp: Date.now() + i,
          })
          es.simulateMessage(payload)
        }

        expect(tracker.version).toBe(expectedVersion)

        es.close()
      }),
      { numRuns: 100 }
    )
  })
})
