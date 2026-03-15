/**
 * __tests__/fileWatcher.property.test.ts
 * ─────────────────────────────────────────────────────────────
 * 属性测试：FileWatcher 模块
 *
 * Property 1: 文件路径过滤正确性
 * Validates: Requirements 1.2, 1.3
 * ─────────────────────────────────────────────────────────────
 */

import * as fc from "fast-check"

// Mock chokidar for both pure function tests and FileWatcher class tests
jest.mock("chokidar", () => {
  const handlers = new Map<string, Function>()
  const mockWatcher: any = {
    on: jest.fn((event: string, handler: Function): any => {
      handlers.set(event, handler)
      return mockWatcher
    }),
    close: jest.fn().mockResolvedValue(undefined),
    _handlers: handlers,
    _emit: (event: string, ...args: any[]) => {
      const handler = handlers.get(event)
      if (handler) handler(...args)
    },
  }

  return {
    __esModule: true,
    default: {
      watch: jest.fn(() => mockWatcher),
    },
    _mockWatcher: mockWatcher,
  }
})

import { shouldNotify, FileWatcher } from "../packages/server/fileWatcher"

// Get mock references for FileWatcher class tests
const chokidarMock = jest.requireMock("chokidar")

// ─── 常量 ─────────────────────────────────────────────────────

const IGNORED_DIRS = ["node_modules", "dist", ".next", ".cache"]
const NORMAL_SEGMENTS = ["src", "lib", "utils", "components", "app", "pages", "api", "config", "test", "docs"]
const FILE_NAMES = ["index.ts", "main.js", "helper.tsx", "utils.py", "README.md", "config.json", "style.css"]

// ─── Oracle / 参考实现 ────────────────────────────────────────

/**
 * Reference implementation of shouldNotify for property testing.
 * This mirrors the expected behavior described in the requirements.
 */
function oracleShouldNotify(relativePath: string, extraIgnored: string[] = []): boolean {
  const normalized = relativePath.replace(/\\/g, "/")
  const segments = normalized.split("/").filter(Boolean)

  if (segments.length === 0) return false

  // .git directory: block everything except .git/index
  if (segments[0] === ".git") {
    return segments.length === 2 && segments[1] === "index"
  }

  // Check ignored directories (first segment only)
  const allIgnored = [...IGNORED_DIRS, ...extraIgnored]
  if (allIgnored.includes(segments[0])) {
    return false
  }

  return true
}

// ─── Generators ───────────────────────────────────────────────

/** Generate a random path segment (safe directory/file name) */
const segmentArb = fc.oneof(
  fc.constantFrom(...NORMAL_SEGMENTS),
  fc.constantFrom(...IGNORED_DIRS),
  fc.constant(".git"),
  fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,15}$/)
)

/** Generate a random file path with 1-5 segments */
const filePathArb = fc
  .array(segmentArb, { minLength: 1, maxLength: 5 })
  .map((segments) => segments.join("/"))

/** Generate paths that start with .git (to test .git filtering) */
const gitDirPathArb = fc.oneof(
  fc.constant(".git/index"),
  fc.constant(".git/HEAD"),
  fc.constant(".git/config"),
  fc.constant(".git/objects/abc123"),
  fc.constant(".git/refs/heads/main"),
  fc
    .array(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,10}$/), { minLength: 1, maxLength: 3 })
    .map((segs) => ".git/" + segs.join("/"))
)

/** Generate paths that start with an ignored directory */
const ignoredDirPathArb = fc
  .tuple(
    fc.constantFrom(...IGNORED_DIRS),
    fc.array(fc.constantFrom(...FILE_NAMES, ...NORMAL_SEGMENTS), { minLength: 1, maxLength: 3 })
  )
  .map(([dir, rest]) => [dir, ...rest].join("/"))

/** Generate normal (non-ignored) paths */
const normalPathArb = fc
  .array(fc.constantFrom(...NORMAL_SEGMENTS, ...FILE_NAMES), { minLength: 1, maxLength: 4 })
  .map((segments) => segments.join("/"))

/** Generate extra ignored directory names */
const extraIgnoredArb = fc.array(
  fc.constantFrom("build", "coverage", "out", "tmp", ".turbo"),
  { minLength: 0, maxLength: 3 }
)

// ─── Property Tests ───────────────────────────────────────────

describe("Feature: git-status-watch, Property 1: 文件路径过滤正确性", () => {
  /**
   * **Validates: Requirements 1.2, 1.3**
   *
   * For any randomly generated file path, shouldNotify must return
   * the same result as the oracle reference implementation.
   */
  it("shouldNotify matches oracle for arbitrary file paths", () => {
    fc.assert(
      fc.property(
        fc.oneof(filePathArb, gitDirPathArb, ignoredDirPathArb, normalPathArb),
        extraIgnoredArb,
        (path, extraIgnored) => {
          const actual = shouldNotify(path, extraIgnored)
          const expected = oracleShouldNotify(path, extraIgnored)
          expect(actual).toBe(expected)
        }
      ),
      { numRuns: 100 }
    )
  })

  /**
   * **Validates: Requirements 1.2**
   *
   * .git internal paths (except .git/index) are always blocked.
   */
  it(".git/index is always allowed, other .git paths are blocked", () => {
    fc.assert(
      fc.property(gitDirPathArb, (gitPath) => {
        const result = shouldNotify(gitPath)
        if (gitPath === ".git/index") {
          expect(result).toBe(true)
        } else {
          expect(result).toBe(false)
        }
      }),
      { numRuns: 100 }
    )
  })

  /**
   * **Validates: Requirements 1.3**
   *
   * Paths starting with any ignored directory are always blocked.
   */
  it("paths under ignored directories are always blocked", () => {
    fc.assert(
      fc.property(ignoredDirPathArb, (ignoredPath) => {
        expect(shouldNotify(ignoredPath)).toBe(false)
      }),
      { numRuns: 100 }
    )
  })

  /**
   * **Validates: Requirements 1.2, 1.3**
   *
   * Normal paths (not starting with .git or ignored dirs) are always allowed.
   */
  it("normal paths are always allowed", () => {
    fc.assert(
      fc.property(normalPathArb, (normalPath) => {
        expect(shouldNotify(normalPath)).toBe(true)
      }),
      { numRuns: 100 }
    )
  })

  /**
   * **Validates: Requirements 1.2, 1.3**
   *
   * Empty paths always return false.
   */
  it("empty paths return false", () => {
    expect(shouldNotify("")).toBe(false)
  })
})


// ─── Property 2: 防抖合并 ─────────────────────────────────────

describe("Feature: git-status-watch, Property 2: 防抖合并", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    chokidarMock._mockWatcher._handlers.clear()
    chokidarMock._mockWatcher.close.mockResolvedValue(undefined)
    chokidarMock._mockWatcher.on.mockImplementation(
      (event: string, handler: Function) => {
        chokidarMock._mockWatcher._handlers.set(event, handler)
        return chokidarMock._mockWatcher
      }
    )
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /**
   * **Validates: Requirements 1.4, 6.1**
   *
   * For any sequence of N (N >= 1) file change events occurring within
   * a 300ms debounce window, FileWatcher should trigger exactly one
   * onChange callback.
   */
  it("N events within a 300ms window trigger exactly 1 onChange callback", () => {
    fc.assert(
      fc.property(
        // Number of events: 1 to 20
        fc.integer({ min: 1, max: 20 }),
        // Delays between events, each 0-50ms so they all fit within 300ms
        fc.array(fc.integer({ min: 0, max: 50 }), { minLength: 0, maxLength: 19 }),
        (numEvents, delays) => {
          // Reset mocks for each run
          jest.clearAllTimers()
          chokidarMock._mockWatcher._handlers.clear()
          chokidarMock._mockWatcher.on.mockImplementation(
            (event: string, handler: Function) => {
              chokidarMock._mockWatcher._handlers.set(event, handler)
              return chokidarMock._mockWatcher
            }
          )

          const onChange = jest.fn()
          const debounceMs = 300
          const fw = new FileWatcher({ debounceMs })
          fw.watch("/repo", onChange)

          // Emit numEvents file change events with small delays between them
          for (let i = 0; i < numEvents; i++) {
            chokidarMock._mockWatcher._emit("change", `/repo/src/file${i}.ts`)
            // Advance by a small delay (within debounce window) before next event
            if (i < numEvents - 1 && i < delays.length) {
              jest.advanceTimersByTime(delays[i])
            }
          }

          // At this point, onChange should NOT have been called yet
          // (still within debounce window from last event)
          expect(onChange).not.toHaveBeenCalled()

          // Advance past the debounce window from the last event
          jest.advanceTimersByTime(debounceMs + 1)

          // Exactly one callback should have fired
          expect(onChange).toHaveBeenCalledTimes(1)

          // Cleanup
          fw.dispose()
        }
      ),
      { numRuns: 100 }
    )
  })
})


// ─── Property 8: 文件变更触发回调 ─────────────────────────────

describe("Feature: git-status-watch, Property 8: 文件变更触发回调", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    chokidarMock._mockWatcher._handlers.clear()
    chokidarMock._mockWatcher.close.mockResolvedValue(undefined)
    chokidarMock._mockWatcher.on.mockImplementation(
      (event: string, handler: Function) => {
        chokidarMock._mockWatcher._handlers.set(event, handler)
        return chokidarMock._mockWatcher
      }
    )
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /**
   * **Validates: Requirements 1.1**
   *
   * For any non-ignored file path and any change type (add, change, unlink),
   * when the event is emitted through chokidar, after the debounce window
   * the onChange callback should be called exactly once.
   */
  it("any non-ignored file change (add/change/unlink) triggers onChange after debounce", () => {
    fc.assert(
      fc.property(
        // Generate a random non-ignored file path from normal segments and file names
        fc.tuple(
          fc.array(fc.constantFrom(...NORMAL_SEGMENTS), { minLength: 0, maxLength: 3 }),
          fc.constantFrom(...FILE_NAMES)
        ).map(([dirs, file]) => [...dirs, file].join("/")),
        // Randomly pick an event type
        fc.constantFrom("add", "change", "unlink"),
        (relativePath, eventType) => {
          // Reset for each run
          jest.clearAllTimers()
          chokidarMock._mockWatcher._handlers.clear()
          chokidarMock._mockWatcher.on.mockImplementation(
            (event: string, handler: Function) => {
              chokidarMock._mockWatcher._handlers.set(event, handler)
              return chokidarMock._mockWatcher
            }
          )

          const onChange = jest.fn()
          const debounceMs = 300
          const fw = new FileWatcher({ debounceMs })
          fw.watch("/repo", onChange)

          // Emit the file change event with an absolute path
          const absolutePath = `/repo/${relativePath}`
          chokidarMock._mockWatcher._emit(eventType, absolutePath)

          // Before debounce window: onChange should NOT have been called
          expect(onChange).not.toHaveBeenCalled()

          // Advance past the debounce window
          jest.advanceTimersByTime(debounceMs + 1)

          // onChange should have been called exactly once
          expect(onChange).toHaveBeenCalledTimes(1)

          // Cleanup
          fw.dispose()
        }
      ),
      { numRuns: 100 }
    )
  })
})
