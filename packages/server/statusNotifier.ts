/**
 * server/statusNotifier.ts
 * ─────────────────────────────────────────────────────────────
 * SSE 状态变更推送控制器
 *
 * 职责：
 *   - 管理专用的 status-change SSE 推送通道
 *   - 对同一目录的推送进行 500ms 节流
 *   - 合并写操作通知与文件监听通知
 *   - 推送失败时移除对应通道，不影响其他通道
 * ─────────────────────────────────────────────────────────────
 */

import type { GitSseMessage, GitStatusChangeEvent } from "../shared/types"

// ─── Duck-typed interface matching SseChannelManager shape ───

type SseWriter = (msg: GitSseMessage) => void

interface ISseChannelManager {
  register(channelId: string, writer: SseWriter): () => void
  send(channelId: string, msg: GitSseMessage): void
  hasChennel(channelId: string): boolean
}

// ─── 节流状态 ─────────────────────────────────────────────────

interface ThrottleState {
  /** 上次推送时间 */
  lastPushTime: number
  /** 待推送定时器 */
  pendingTimer: ReturnType<typeof setTimeout> | null
}

// ─── StatusNotifier ───────────────────────────────────────────

export interface StatusNotifierOptions {
  /** SSE 推送节流间隔，默认 500ms */
  throttleMs?: number
}

export class StatusNotifier {
  private sseManager: ISseChannelManager
  private throttleMs: number
  private channels = new Map<string, SseWriter>()
  private throttleMap = new Map<string, ThrottleState>()

  constructor(sseManager: ISseChannelManager, options?: StatusNotifierOptions) {
    this.sseManager = sseManager
    this.throttleMs = options?.throttleMs ?? 500
  }

  /**
   * 注册一个状态变更推送通道，返回取消函数
   */
  registerChannel(channelId: string, writer: SseWriter): () => void {
    this.channels.set(channelId, writer)
    // Also register with the underlying SseChannelManager
    const unregisterFromManager = this.sseManager.register(channelId, writer)

    return () => {
      this.channels.delete(channelId)
      unregisterFromManager()
    }
  }

  /**
   * 通知某个目录发生了状态变更
   * 对同一目录进行 500ms 节流，合并写操作与文件监听通知
   */
  notifyChange(dir: string): void {
    const now = Date.now()
    let state = this.throttleMap.get(dir)

    if (!state) {
      state = { lastPushTime: 0, pendingTimer: null }
      this.throttleMap.set(dir, state)
    }

    const elapsed = now - state.lastPushTime

    if (elapsed >= this.throttleMs) {
      // Enough time has passed — push immediately
      state.lastPushTime = now
      if (state.pendingTimer !== null) {
        clearTimeout(state.pendingTimer)
        state.pendingTimer = null
      }
      this.broadcast(dir)
    } else if (state.pendingTimer === null) {
      // Schedule a trailing push for the remaining time
      const remaining = this.throttleMs - elapsed
      state.pendingTimer = setTimeout(() => {
        state!.lastPushTime = Date.now()
        state!.pendingTimer = null
        this.broadcast(dir)
      }, remaining)
    }
    // If a pending timer already exists, this call is merged (no-op)
  }

  /**
   * 释放所有资源：清除定时器和通道
   */
  dispose(): void {
    // Clear all throttle timers
    for (const state of this.throttleMap.values()) {
      if (state.pendingTimer !== null) {
        clearTimeout(state.pendingTimer)
      }
    }
    this.throttleMap.clear()
    this.channels.clear()
  }

  /**
   * 向所有已注册通道广播 status-change 事件
   * 推送失败时移除对应通道，不影响其他通道
   */
  private broadcast(dir: string): void {
    const event: GitStatusChangeEvent = {
      type: "status-change",
      dir,
      timestamp: Date.now(),
      source: "file-watcher",
    }

    // Snapshot channel entries to avoid mutation during iteration
    const entries = Array.from(this.channels.entries())

    for (const [channelId, writer] of entries) {
      try {
        const msg: GitSseMessage = {
          type: "status-change",
          channelId,
          payload: event,
        }
        writer(msg)
      } catch {
        // Push failed — remove the broken channel silently
        this.channels.delete(channelId)
      }
    }
  }
}
