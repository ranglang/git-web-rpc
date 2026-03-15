/**
 * server/fileWatcher.ts
 * ─────────────────────────────────────────────────────────────
 * 基于 chokidar 的文件系统变更监听模块
 *
 * 职责：
 *   - 监听 git 工作目录的文件新增、修改、删除事件
 *   - 忽略 .git（index 文件除外）、node_modules、dist、.next、.cache
 *   - 对文件变更事件进行防抖处理（默认 300ms）
 *   - chokidar 初始化失败时记录错误日志，进入无监听模式
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 6.1
 * ─────────────────────────────────────────────────────────────
 */

import chokidar, { type FSWatcher } from "chokidar"
import * as path from "path"

// ─── 配置接口 ─────────────────────────────────────────────────

export interface FileWatcherOptions {
  /** 防抖延迟，默认 300ms */
  debounceMs?: number
  /** 额外忽略的 glob 模式 */
  extraIgnored?: string[]
}

// ─── 内部状态 ─────────────────────────────────────────────────

interface WatcherEntry {
  /** chokidar FSWatcher 实例 */
  watcher: FSWatcher
  /** 防抖定时器 */
  debounceTimer: NodeJS.Timeout | null
  /** 变更回调 */
  onChange: () => void
}

// ─── 默认忽略目录 ─────────────────────────────────────────────

const DEFAULT_IGNORED_DIRS = ["node_modules", "dist", ".next", ".cache"]

// ─── 路径过滤辅助函数（导出供属性测试使用）─────────────────────

/**
 * shouldNotify - 判断给定的相对路径是否应触发变更通知
 *
 * 规则：
 *   - .git 目录内部的文件一律忽略，除了 .git/index
 *   - node_modules、dist、.next、.cache 目录内的文件忽略
 *   - 其他路径均应通知
 *
 * @param relativePath 相对于监听根目录的文件路径
 * @param extraIgnored 额外忽略的目录名列表
 */
export function shouldNotify(
  relativePath: string,
  extraIgnored: string[] = []
): boolean {
  // Normalize to forward slashes for consistent handling
  const normalized = relativePath.replace(/\\/g, "/")
  const segments = normalized.split("/").filter(Boolean)

  if (segments.length === 0) return false

  // Check .git directory: allow .git/index, block everything else
  if (segments[0] === ".git") {
    // Allow .git/index specifically
    if (segments.length === 2 && segments[1] === "index") {
      return true
    }
    return false
  }

  // Check default ignored directories
  const allIgnored = [...DEFAULT_IGNORED_DIRS, ...extraIgnored]
  if (allIgnored.includes(segments[0])) {
    return false
  }

  return true
}

// ─── FileWatcher 类 ───────────────────────────────────────────

export class FileWatcher {
  private readonly debounceMs: number
  private readonly extraIgnored: string[]
  private readonly watchers = new Map<string, WatcherEntry>()

  constructor(options?: FileWatcherOptions) {
    this.debounceMs = options?.debounceMs ?? 300
    this.extraIgnored = options?.extraIgnored ?? []
  }

  /**
   * 注册目录监听
   *
   * @param dir 要监听的目录路径
   * @param onChange 文件变更时的回调（经过防抖处理）
   * @returns 取消监听的函数
   */
  watch(dir: string, onChange: () => void): () => void {
    // If already watching this dir, close old watcher first
    const existing = this.watchers.get(dir)
    if (existing) {
      if (existing.debounceTimer) clearTimeout(existing.debounceTimer)
      existing.watcher.close().catch(() => {})
      this.watchers.delete(dir)
    }

    try {
      const ignoredPatterns = this.buildIgnoredPatterns(dir)

      const watcher = chokidar.watch(dir, {
        ignored: ignoredPatterns,
        persistent: true,
        ignoreInitial: true,
        // Don't follow symlinks to avoid infinite loops
        followSymlinks: false,
      })

      const entry: WatcherEntry = {
        watcher,
        debounceTimer: null,
        onChange,
      }

      // Debounced handler for file change events
      const debouncedNotify = () => {
        if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
        entry.debounceTimer = setTimeout(() => {
          entry.debounceTimer = null
          onChange()
        }, this.debounceMs)
      }

      // Custom filter: chokidar's ignored handles most cases,
      // but we also need to allow .git/index through
      const handleEvent = (filePath: string) => {
        const relativePath = path.relative(dir, filePath)
        if (shouldNotify(relativePath, this.extraIgnored)) {
          debouncedNotify()
        }
      }

      watcher
        .on("add", handleEvent)
        .on("change", handleEvent)
        .on("unlink", handleEvent)
        .on("error", (error) => {
          console.error(`[FileWatcher] Runtime error watching ${dir}:`, error)
        })

      this.watchers.set(dir, entry)

      // Return unwatch function
      return () => {
        const e = this.watchers.get(dir)
        if (e && e === entry) {
          if (e.debounceTimer) clearTimeout(e.debounceTimer)
          e.watcher.close().catch(() => {})
          this.watchers.delete(dir)
        }
      }
    } catch (error) {
      // chokidar initialization failure: log and enter no-watch mode
      console.error(`[FileWatcher] Failed to initialize watcher for ${dir}:`, error)
      return () => {} // no-op unwatch
    }
  }

  /**
   * 释放所有 watcher 资源
   */
  dispose(): void {
    for (const [dir, entry] of this.watchers) {
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
      entry.watcher.close().catch(() => {})
    }
    this.watchers.clear()
  }

  /**
   * Build chokidar ignored patterns
   *
   * We ignore:
   *   - .git directory (but NOT .git/index — handled in handleEvent filter)
   *   - node_modules, dist, .next, .cache
   *   - any extra ignored patterns from options
   */
  private buildIgnoredPatterns(dir: string): Array<string | RegExp> {
    const patterns: Array<string | RegExp> = []

    // Ignore .git internals except index (we'll filter in handleEvent)
    // Use a regex that matches .git paths but not .git/index
    patterns.push(/(^|[/\\])\.git[/\\](?!index$)/)

    // Ignore common build artifact directories
    for (const ignored of DEFAULT_IGNORED_DIRS) {
      patterns.push(new RegExp(`(^|[/\\\\])${ignored}[/\\\\]`))
    }

    // Extra ignored patterns
    for (const extra of this.extraIgnored) {
      patterns.push(new RegExp(`(^|[/\\\\])${extra}[/\\\\]`))
    }

    return patterns
  }
}
