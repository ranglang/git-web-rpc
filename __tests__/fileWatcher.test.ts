/**
 * __tests__/fileWatcher.test.ts
 * ─────────────────────────────────────────────────────────────
 * 单元测试：FileWatcher 模块
 *
 * 测试策略：
 *   - 使用 shouldNotify 纯函数测试路径过滤逻辑
 *   - 使用 mock chokidar 测试 watch/unwatch 生命周期
 *   - 测试 chokidar 初始化失败时的回退行为
 *   - 测试 dispose 释放资源
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 6.1
 * ─────────────────────────────────────────────────────────────
 */

import { shouldNotify, FileWatcher } from "../packages/server/fileWatcher"

// ─── shouldNotify 纯函数测试 ──────────────────────────────────

describe("shouldNotify", () => {
  test("allows normal file paths", () => {
    expect(shouldNotify("src/index.ts")).toBe(true)
    expect(shouldNotify("README.md")).toBe(true)
    expect(shouldNotify("lib/utils/helper.js")).toBe(true)
  })

  test("blocks .git internal paths", () => {
    expect(shouldNotify(".git/objects/abc123")).toBe(false)
    expect(shouldNotify(".git/refs/heads/main")).toBe(false)
    expect(shouldNotify(".git/HEAD")).toBe(false)
    expect(shouldNotify(".git/config")).toBe(false)
  })

  test("allows .git/index", () => {
    expect(shouldNotify(".git/index")).toBe(true)
  })

  test("blocks node_modules paths", () => {
    expect(shouldNotify("node_modules/lodash/index.js")).toBe(false)
  })

  test("blocks dist paths", () => {
    expect(shouldNotify("dist/bundle.js")).toBe(false)
  })

  test("blocks .next paths", () => {
    expect(shouldNotify(".next/cache/webpack")).toBe(false)
  })

  test("blocks .cache paths", () => {
    expect(shouldNotify(".cache/some-file")).toBe(false)
  })

  test("blocks extra ignored directories", () => {
    expect(shouldNotify("build/output.js", ["build"])).toBe(false)
    expect(shouldNotify("coverage/lcov.info", ["coverage"])).toBe(false)
  })

  test("allows paths that look similar to ignored dirs but aren't", () => {
    expect(shouldNotify("src/node_modules_helper.ts")).toBe(true)
    expect(shouldNotify("my-dist/file.js")).toBe(true)
  })

  test("handles empty path", () => {
    expect(shouldNotify("")).toBe(false)
  })

  test("handles backslash paths (Windows)", () => {
    expect(shouldNotify(".git\\objects\\abc")).toBe(false)
    expect(shouldNotify(".git\\index")).toBe(true)
    expect(shouldNotify("node_modules\\lodash\\index.js")).toBe(false)
    expect(shouldNotify("src\\index.ts")).toBe(true)
  })
})

// ─── FileWatcher 类测试 ──────────────────────────────────────

// Mock chokidar for controlled testing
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

// Get mock references
const chokidarMock = jest.requireMock("chokidar")

describe("FileWatcher", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    chokidarMock._mockWatcher._handlers.clear()
    chokidarMock._mockWatcher.close.mockResolvedValue(undefined)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test("watch() creates a chokidar watcher for the directory", () => {
    const fw = new FileWatcher()
    const onChange = jest.fn()
    fw.watch("/repo", onChange)

    expect(chokidarMock.default.watch).toHaveBeenCalledWith(
      "/repo",
      expect.objectContaining({
        persistent: true,
        ignoreInitial: true,
      })
    )
  })

  test("watch() returns an unwatch function that closes the watcher", () => {
    const fw = new FileWatcher()
    const onChange = jest.fn()
    const unwatch = fw.watch("/repo", onChange)

    expect(typeof unwatch).toBe("function")
    unwatch()

    expect(chokidarMock._mockWatcher.close).toHaveBeenCalled()
  })

  test("file change triggers debounced onChange callback", () => {
    const fw = new FileWatcher()
    const onChange = jest.fn()
    fw.watch("/repo", onChange)

    // Simulate a file change
    chokidarMock._mockWatcher._emit("change", "/repo/src/index.ts")

    // Should not fire immediately
    expect(onChange).not.toHaveBeenCalled()

    // Advance past debounce window
    jest.advanceTimersByTime(300)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  test("multiple changes within debounce window trigger only one callback", () => {
    const fw = new FileWatcher()
    const onChange = jest.fn()
    fw.watch("/repo", onChange)

    // Simulate rapid file changes
    chokidarMock._mockWatcher._emit("change", "/repo/src/a.ts")
    jest.advanceTimersByTime(100)
    chokidarMock._mockWatcher._emit("change", "/repo/src/b.ts")
    jest.advanceTimersByTime(100)
    chokidarMock._mockWatcher._emit("add", "/repo/src/c.ts")

    // Still within debounce window from last event
    expect(onChange).not.toHaveBeenCalled()

    // Advance past debounce from last event
    jest.advanceTimersByTime(300)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  test("dispose() closes all watchers and clears timers", () => {
    const fw = new FileWatcher()
    fw.watch("/repo1", jest.fn())

    fw.dispose()

    expect(chokidarMock._mockWatcher.close).toHaveBeenCalled()
  })

  test("chokidar init failure enters no-watch mode", () => {
    // Make chokidar.watch throw
    chokidarMock.default.watch.mockImplementationOnce(() => {
      throw new Error("Permission denied")
    })

    const consoleSpy = jest.spyOn(console, "error").mockImplementation()
    const fw = new FileWatcher()
    const onChange = jest.fn()
    const unwatch = fw.watch("/restricted", onChange)

    // Should log error
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("[FileWatcher] Failed to initialize"),
      expect.any(Error)
    )

    // unwatch should be a no-op function
    expect(typeof unwatch).toBe("function")
    unwatch() // should not throw

    consoleSpy.mockRestore()
  })

  test("custom debounceMs is respected", () => {
    const fw = new FileWatcher({ debounceMs: 500 })
    const onChange = jest.fn()
    fw.watch("/repo", onChange)

    chokidarMock._mockWatcher._emit("change", "/repo/file.ts")

    jest.advanceTimersByTime(300)
    expect(onChange).not.toHaveBeenCalled()

    jest.advanceTimersByTime(200)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  test("ignored file paths do not trigger onChange", () => {
    const fw = new FileWatcher()
    const onChange = jest.fn()
    fw.watch("/repo", onChange)

    // Simulate change in .git directory (not index)
    chokidarMock._mockWatcher._emit("change", "/repo/.git/HEAD")

    jest.advanceTimersByTime(300)
    expect(onChange).not.toHaveBeenCalled()
  })

  test(".git/index change triggers onChange", () => {
    const fw = new FileWatcher()
    const onChange = jest.fn()
    fw.watch("/repo", onChange)

    chokidarMock._mockWatcher._emit("change", "/repo/.git/index")

    jest.advanceTimersByTime(300)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
