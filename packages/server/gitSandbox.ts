/**
 * server/gitSandbox.ts
 * ─────────────────────────────────────────────────────────────
 * Git 沙箱：为每个用户会话提供隔离的虚拟文件系统
 *
 * 使用 memfs (内存文件系统) 作为 isomorphic-git 的 fs 实现，
 * 每个 sessionId 对应一个独立的 memfs volume。
 *
 * 架构：
 *   SandboxManager
 *     ├─ sessions: Map<sessionId, GitSandbox>
 *     │     ├─ volume: memfs IFS
 *     │     └─ router: GitRouter (绑定此 volume)
 *     └─ handleSessionRequest(sessionId, body) → GitRpcResponse
 *
 * 与 tRPC 对比：
 *   tRPC 通过 context 注入用户会话信息（如 session.user）
 *   本方案通过 sandbox 实例注入 fs 实现（隔离文件系统）
 *   本质都是"依赖注入 + 请求上下文"。
 * ─────────────────────────────────────────────────────────────
 */

import { Volume, createFsFromVolume } from "memfs"
import { buildGitRouter, type GitRouter } from "./gitRouter"
import type { GitRpcResponse } from "../shared/types"

// ─── 单个沙箱实例 ─────────────────────────────────────────────

export interface GitSandbox {
  sessionId: string
  /** memfs volume（可序列化/持久化） */
  volume: InstanceType<typeof Volume>
  /** 绑定此 volume 的 git 路由器 */
  router: GitRouter
  createdAt: number
  lastActiveAt: number
}

// ─── 沙箱管理器 ───────────────────────────────────────────────

interface SandboxManagerOptions {
  /** 最大并发沙箱数，默认 100 */
  maxSessions?: number
  /** 沙箱空闲超时 ms，默认 30 分钟 */
  idleTimeoutMs?: number
  /** 持久化钩子：沙箱数据变化时回调 */
  onPersist?: (sessionId: string, volumeJson: object) => Promise<void>
  /** 恢复钩子：加载已持久化的 volume */
  onRestore?: (sessionId: string) => Promise<object | null>
}

export class SandboxManager {
  private sessions = new Map<string, GitSandbox>()
  private options: Required<SandboxManagerOptions>

  constructor(options: SandboxManagerOptions = {}) {
    this.options = {
      maxSessions: options.maxSessions ?? 100,
      idleTimeoutMs: options.idleTimeoutMs ?? 30 * 60 * 1000,
      onPersist: options.onPersist ?? (async () => {}),
      onRestore: options.onRestore ?? (async () => null),
    }

    // 定期清理空闲沙箱
    setInterval(() => this.evictIdleSessions(), 60_000)
  }

  // ── 获取/创建沙箱 ──────────────────────────────────────────

  async getOrCreate(sessionId: string): Promise<GitSandbox> {
    // 已存在
    const existing = this.sessions.get(sessionId)
    if (existing) {
      existing.lastActiveAt = Date.now()
      return existing
    }

    // 容量限制
    if (this.sessions.size >= this.options.maxSessions) {
      this.evictOldestSession()
    }

    // 尝试从持久化存储恢复
    let volumeJson = await this.options.onRestore(sessionId)
    const volume = Volume.fromJSON((volumeJson ?? {}) as Record<string, string>)
    const fs = createFsFromVolume(volume) as any

    const router = buildGitRouter(fs)
    const sandbox: GitSandbox = {
      sessionId,
      volume,
      router,
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    }

    this.sessions.set(sessionId, sandbox)
    return sandbox
  }

  // ── 处理 RPC 请求（绑定到指定沙箱）─────────────────────────

  /**
   * 核心入口：根据 sessionId 找到沙箱，转发 RPC 请求
   *
   * 调用路径：
   *   HTTP Request
   *     → 提取 sessionId（从 cookie / header）
   *     → SandboxManager.handleSessionRequest(sessionId, body)
   *       → sandbox.router.handleRequest(body)
   *         → git[method]({ fs: sandbox.volume, ...args })
   */
  async handleSessionRequest(
    sessionId: string,
    body: string
  ): Promise<GitRpcResponse> {
    const sandbox = await this.getOrCreate(sessionId)
    sandbox.lastActiveAt = Date.now()

    const response = await sandbox.router.handleRequest(body)

    // 写操作后异步持久化
    if (response.ok) {
      this.persistAsync(sandbox)
    }

    return response
  }

  // ── 持久化 ────────────────────────────────────────────────

  private async persistAsync(sandbox: GitSandbox) {
    try {
      const json = sandbox.volume.toJSON()
      await this.options.onPersist(sandbox.sessionId, json)
    } catch (err) {
      console.error(`[Sandbox] Failed to persist session ${sandbox.sessionId}:`, err)
    }
  }

  // ── 清理 ──────────────────────────────────────────────────

  private evictIdleSessions() {
    const now = Date.now()
    for (const [id, sandbox] of this.sessions) {
      if (now - sandbox.lastActiveAt > this.options.idleTimeoutMs) {
        console.log(`[Sandbox] Evicting idle session: ${id}`)
        this.sessions.delete(id)
      }
    }
  }

  private evictOldestSession() {
    let oldest: [string, GitSandbox] | null = null
    for (const entry of this.sessions) {
      if (!oldest || entry[1].lastActiveAt < oldest[1].lastActiveAt) {
        oldest = entry
      }
    }
    if (oldest) {
      console.log(`[Sandbox] Evicting oldest session: ${oldest[0]}`)
      this.sessions.delete(oldest[0])
    }
  }

  // ── 调试 ──────────────────────────────────────────────────

  stats() {
    return {
      activeSessions: this.sessions.size,
      sessions: Array.from(this.sessions.entries()).map(([id, s]) => ({
        id,
        createdAt: new Date(s.createdAt).toISOString(),
        lastActiveAt: new Date(s.lastActiveAt).toISOString(),
        files: Object.keys(s.volume.toJSON()).length,
      })),
    }
  }
}

// ─── 与 HTTP 适配器集成 ───────────────────────────────────────

/**
 * 创建带沙箱隔离的 Express 中间件
 *
 * SessionId 从以下位置提取（优先级递减）：
 *   1. Cookie: git-session-id
 *   2. Header: X-Git-Session-Id
 *   3. 自动生成（匿名会话）
 *
 * @example
 * ```ts
 * import express from "express"
 * import { createSandboxMiddleware } from "./gitSandbox"
 *
 * const app = express()
 * app.use("/api/git", createSandboxMiddleware())
 * ```
 */
export function createSandboxMiddleware(
  manager: SandboxManager = new SandboxManager()
) {
  return async function sandboxMiddleware(req: any, res: any, next: any) {
    if (req.method !== "POST") {
      next()
      return
    }

    // 提取 sessionId
    const sessionId =
      req.cookies?.["git-session-id"] ??
      req.headers["x-git-session-id"] ??
      `anon-${Date.now()}`

    const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body)
    const response = await manager.handleSessionRequest(sessionId, body)
    res.json(response)
  }
}
