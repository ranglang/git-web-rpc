/**
 * client/gitProxy.ts
 * ─────────────────────────────────────────────────────────────
 * ES Proxy 核心实现
 *
 * 原理：
 *   const git = createGitProxy({ endpoint: "/api/git" })
 *   git.status({ dir, filepath })
 *      │
 *      └─► Proxy.get(target, "status")
 *            └─► 返回一个 async (...args) => fetchRpc("status", args)
 *                  └─► POST /api/git  body: { method, args, requestId }
 *                        └─► 返回 Promise<GitMethodReturns["status"]>
 *
 * 关键技术点：
 *   1. Proxy handler.get 拦截所有属性访问
 *   2. 返回闭包函数，延迟执行，不立即发请求
 *   3. 类型推断通过泛型保持端到端类型安全
 * ─────────────────────────────────────────────────────────────
 */

import type {
  GitMethodName,
  GitMethodArgs,
  GitMethodReturns,
  GitRpcRequest,
  GitRpcResponse,
  GitProgressEvent,
  GitSseMessage,
} from "../shared/types"

// ─── 配置 ────────────────────────────────────────────────────

export interface GitProxyOptions {
  /** RPC 端点，默认 /api/git */
  endpoint?: string
  /** 网络操作 SSE 端点，默认 /api/git/events */
  eventsEndpoint?: string
  /** 自定义 fetch，便于测试 mock */
  fetch?: typeof globalThis.fetch
  /** 全局请求超时 ms，默认 30000 */
  timeout?: number
  /** 请求拦截器，可用于注入 Authorization header */
  onRequest?: (req: GitRpcRequest) => GitRpcRequest
  /** 响应拦截器，可用于统一错误上报 */
  onResponse?: (res: GitRpcResponse) => void
  /** 进度回调 */
  onProgress?: (event: GitProgressEvent) => void
}

// ─── 唯一 ID 生成 ─────────────────────────────────────────────

let _idCounter = 0
function generateRequestId(): string {
  const ts = Date.now().toString(36)
  const cnt = (_idCounter++).toString(36)
  const rand = Math.random().toString(36).slice(2, 6)
  return `git-rpc-${ts}-${cnt}-${rand}`
}

// ─── 核心：createGitProxy ─────────────────────────────────────

/**
 * 创建 Git RPC Proxy 对象
 *
 * 返回一个 Proxy，其类型签名与 isomorphic-git 的 API 完全一致，
 * 但实际执行时，所有调用都被透明转发到远端服务器。
 *
 * @example
 * const git = createGitProxy({ endpoint: "/api/git" })
 *
 * // 类型安全：TypeScript 知道返回值是 string
 * const branch = await git.currentBranch({ dir: "/repo" })
 *
 * // 类型安全：TypeScript 知道返回值是 StatusMatrix
 * const matrix = await git.statusMatrix({ dir: "/repo" })
 */
export function createGitProxy(options: GitProxyOptions = {}): GitProxyClient {
  const {
    endpoint = "/api/git",
    eventsEndpoint = "/api/git/events",
    fetch: _fetch = globalThis.fetch,
    timeout = 30_000,
    onRequest,
    onResponse,
    onProgress,
  } = options

  // ── SSE 进度通道管理 ────────────────────────────────────────
  // channelId → EventSource
  const sseChannels = new Map<string, EventSource>()

  function openSseChannel(channelId: string): void {
    if (sseChannels.has(channelId)) return
    const es = new EventSource(`${eventsEndpoint}?channel=${channelId}`)
    es.onmessage = (event: MessageEvent) => {
      const msg: GitSseMessage = JSON.parse(event.data)
      if (msg.type === "progress" && onProgress) {
        onProgress(msg.payload as GitProgressEvent)
      }
      if (msg.type === "done" || msg.type === "error") {
        es.close()
        sseChannels.delete(channelId)
      }
    }
    sseChannels.set(channelId, es)
  }

  // ── 核心 HTTP 调用 ──────────────────────────────────────────
  async function callMethod<M extends GitMethodName>(
    method: M,
    args: GitMethodArgs[M]
  ): Promise<GitMethodReturns[M]> {
    const requestId = generateRequestId()

    // 判断是否为需要进度的网络操作
    const isNetworkOp = (["clone", "fetch", "push", "pull", "fastForward"] as GitMethodName[]).includes(method)
    const progressChannelId = isNetworkOp ? requestId : undefined

    // 构建请求体
    let rpcRequest: GitRpcRequest<M> = {
      method,
      args,
      requestId,
      progressChannelId,
    }

    // 拦截器
    if (onRequest) {
      rpcRequest = onRequest(rpcRequest as GitRpcRequest) as GitRpcRequest<M>
    }

    // 打开 SSE 通道（先于 HTTP 请求，避免丢失事件）
    if (progressChannelId) {
      openSseChannel(progressChannelId)
    }

    // 超时控制
    const controller = new AbortController()
    const timerId = setTimeout(() => controller.abort(), timeout)

    let response: Response
    try {
      response = await _fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(rpcRequest),
        signal: controller.signal,
      })
    } catch (err: any) {
      clearTimeout(timerId)
      if (err.name === "AbortError") {
        throw new GitRpcTimeoutError(method, timeout)
      }
      throw new GitRpcNetworkError(method, err.message)
    } finally {
      clearTimeout(timerId)
    }

    // 解析响应
    let rpcResponse: GitRpcResponse<M>
    try {
      rpcResponse = await response.json()
    } catch {
      throw new GitRpcNetworkError(method, `Invalid JSON response (HTTP ${response.status})`)
    }

    if (onResponse) {
      onResponse(rpcResponse as GitRpcResponse)
    }

    if (!rpcResponse.ok) {
      throw new GitRpcRemoteError(
        method,
        rpcResponse.error.message,
        rpcResponse.error.code,
        rpcResponse.error.caller
      )
    }

    // void 方法（如 add/commit/branch）响应中 data 可能不存在（JSON 不序列化 undefined）
    return rpcResponse.data ?? null as any
  }

  // ── Proxy Handler ───────────────────────────────────────────
  //
  // 关键：handler.get 拦截所有属性访问
  //   - 访问 git.status  → 返回 (args) => callMethod("status", args)
  //   - 访问 git.commit  → 返回 (args) => callMethod("commit", args)
  //
  // 每次属性访问都返回一个新的函数（闭包），调用时才真正发起请求。
  // 这与 tRPC 的 proxy client 实现原理相同。
  //
  const handler: ProxyHandler<object> = {
    get(_target: object, prop: string | symbol): unknown {
      // 允许访问内部工具方法
      if (prop === "_options") return options
      if (prop === "_closeAllSseChannels") {
        return () => {
          sseChannels.forEach((es) => es.close())
          sseChannels.clear()
        }
      }
      if (typeof prop !== "string") return undefined

      // 所有字符串属性访问都返回一个 RPC 调用函数
      return (args: GitMethodArgs[GitMethodName]) =>
        callMethod(prop as GitMethodName, args)
    },

    // 禁止直接 set，保持 proxy 不可变
    set(): boolean {
      throw new Error("[GitProxy] Proxy is read-only. Do not set properties directly.")
    },
  }

  return new Proxy(Object.create(null), handler) as GitProxyClient
}

// ─── 类型定义：GitProxyClient ─────────────────────────────────
//
// 将所有 GitMethodArgs 方法映射为异步函数，
// 模拟 isomorphic-git 的 API 形状（去掉 fs/http 注入）

export type GitProxyClient = {
  [M in GitMethodName]: (args: GitMethodArgs[M]) => Promise<GitMethodReturns[M]>
} & {
  _options: GitProxyOptions
  _closeAllSseChannels: () => void
}

// ─── 错误类型 ─────────────────────────────────────────────────

export class GitRpcError extends Error {
  constructor(
    public readonly method: string,
    message: string,
    public readonly code: string
  ) {
    super(`[GitRpc:${method}] ${message}`)
    this.name = "GitRpcError"
  }
}

export class GitRpcTimeoutError extends GitRpcError {
  constructor(method: string, timeoutMs: number) {
    super(method, `Request timed out after ${timeoutMs}ms`, "TIMEOUT")
    this.name = "GitRpcTimeoutError"
  }
}

export class GitRpcNetworkError extends GitRpcError {
  constructor(method: string, detail: string) {
    super(method, `Network error: ${detail}`, "NETWORK_ERROR")
    this.name = "GitRpcNetworkError"
  }
}

export class GitRpcRemoteError extends GitRpcError {
  constructor(method: string, message: string, code: string, public readonly caller?: string) {
    super(method, message, code)
    this.name = "GitRpcRemoteError"
  }
}
