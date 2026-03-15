/**
 * server/gitRouter.ts
 * ─────────────────────────────────────────────────────────────
 * 服务端 RPC 路由：解析客户端请求，调用 isomorphic-git
 *
 * 参考 tRPC 的核心 router 设计：
 *   1. 注册阶段：buildRouter() 建立 method → handler 映射
 *   2. 执行阶段：handleRequest() 解析请求体，路由到对应 handler
 *   3. 序列化：统一包装 ok/error 响应
 *
 * 与 tRPC 的相同点：
 *   - 方法名即路由 key
 *   - 输入用 zod schema 验证
 *   - 返回 { ok, data } | { ok, error }
 *
 * 与 tRPC 的不同点：
 *   - 完全为 git 操作定制，无需通用 procedure builder
 *   - 服务端自动注入 fs/http/cache 依赖（不从客户端传来）
 *   - 支持 SSE 进度推送通道
 * ─────────────────────────────────────────────────────────────
 */

import * as git from "isomorphic-git"
import http from "isomorphic-git/http/node"
import { fs } from "memfs"
import type {
  GitMethodName,
  GitMethodArgs,
  GitMethodReturns,
  GitRpcRequest,
  GitRpcResponse,
  GitSseMessage,
  GitProgressEvent,
} from "../shared/types"

// ─── SSE 进度通道管理器 ───────────────────────────────────────

type SseWriter = (msg: GitSseMessage) => void

class SseChannelManager {
  private channels = new Map<string, SseWriter>()

  register(channelId: string, writer: SseWriter): () => void {
    this.channels.set(channelId, writer)
    return () => this.channels.delete(channelId)
  }

  send(channelId: string, msg: GitSseMessage): void {
    const writer = this.channels.get(channelId)
    if (writer) writer(msg)
  }

  hasChennel(channelId: string): boolean {
    return this.channels.has(channelId)
  }
}

export const sseManager = new SseChannelManager()

// ─── 路由处理器类型 ───────────────────────────────────────────

type RouteHandler<M extends GitMethodName> = (
  args: GitMethodArgs[M],
  ctx: RouterContext
) => Promise<GitMethodReturns[M]>

interface RouterContext {
  /** 注入的文件系统（由路由层提供，可替换为 memfs / node:fs） */
  fs: typeof fs
  /** 进度回调，内部会通过 SSE 下推 */
  onProgress: (event: any) => void
  /** 消息回调 */
  onMessage: (msg: string) => void
}

// ─── 安全白名单：只允许调用以下方法 ──────────────────────────

const ALLOWED_METHODS = new Set<GitMethodName>([
  // 只读
  "status", "statusMatrix", "log", "listBranches", "currentBranch",
  "listFiles", "listRemotes", "listTags", "getConfig",
  "resolveRef", "readCommit", "readBlob", "readTree",
  "isIgnored", "findRoot",
  // 写
  "init", "add", "remove", "resetIndex", "commit",
  "branch", "checkout", "deleteBranch", "merge", "abortMerge",
  "setConfig", "addRemote", "deleteRemote",
  // 网络
  "clone", "fetch", "push", "pull", "fastForward",
])

// ─── 核心：buildGitRouter ────────────────────────────────────

/**
 * 构建 Git RPC Router
 *
 * 内部维护一个 routes Map，
 * 每个 key 是方法名，value 是具体的执行函数。
 *
 * 执行流程：
 *   handleRequest(rawBody)
 *     ├─ 1. JSON.parse(rawBody) → rpcRequest
 *     ├─ 2. 验证 method 在白名单中
 *     ├─ 3. routes.get(method)(args, ctx) 执行
 *     └─ 4. 包装为 GitRpcResponse 返回
 */
export function buildGitRouter(
  fsImpl: typeof fs = fs,
  options?: { onWriteComplete?: (dir: string) => void }
) {
  // ── 路由表：方法名 → 处理函数 ─────────────────────────────
  // 这里每个 handler 的作用就是：
  //   1. 从 args 中取出客户端参数
  //   2. 注入 fs / http / cache 等服务端依赖
  //   3. 调用对应的 git.xxx() 方法
  const cache: object = {}

  const routes = new Map<GitMethodName, RouteHandler<any>>()

  function define<M extends GitMethodName>(
    method: M,
    handler: RouteHandler<M>
  ) {
    routes.set(method, handler)
  }

  // ── 只读操作路由 ─────────────────────────────────────────

  define("status", async (args, ctx) => {
    return git.status({ fs: ctx.fs, cache, ...args })
  })

  define("statusMatrix", async (args, ctx) => {
    // When running against a real filesystem, scanning the entire workdir
    // is extremely slow (node_modules etc.). Instead, get the list of
    // tracked files first and only compute status for those + top-level entries.
    const tracked = await git.listFiles({ fs: ctx.fs, cache, dir: args.dir })
    // Collect unique top-level dirs/files from tracked set
    const topLevel = new Set<string>()
    for (const f of tracked) {
      const slash = f.indexOf("/")
      topLevel.add(slash === -1 ? f : f.slice(0, slash))
    }
    // Also scan top-level non-ignored entries for untracked files
    const fsPromises = ctx.fs.promises ?? ctx.fs
    let entries: string[] = []
    try {
      entries = (await fsPromises.readdir(args.dir)) as string[]
    } catch { /* ignore */ }
    const ignored = new Set(["node_modules", ".git", "dist", ".next", ".cache", ".vscode"])
    for (const e of entries) {
      if (!ignored.has(e)) topLevel.add(e)
    }
    const filepaths = Array.from(topLevel)
    return git.statusMatrix({
      fs: ctx.fs,
      cache,
      ...args,
      filepaths,
      filter: (f: string) => !ignored.has(f.split("/")[0]),
    })
  })

  define("log", async (args, ctx) => {
    return git.log({ fs: ctx.fs, cache, ...args }) as any
  })

  define("listBranches", async (args, ctx) => {
    return git.listBranches({ fs: ctx.fs, ...args })
  })

  define("currentBranch", async (args, ctx) => {
    return git.currentBranch({ fs: ctx.fs, ...args })
  })

  define("listFiles", async (args, ctx) => {
    return git.listFiles({ fs: ctx.fs, cache, ...args })
  })

  define("listRemotes", async (args, ctx) => {
    return git.listRemotes({ fs: ctx.fs, ...args })
  })

  define("listTags", async (args, ctx) => {
    return git.listTags({ fs: ctx.fs, ...args })
  })

  define("getConfig", async (args, ctx) => {
    return git.getConfig({ fs: ctx.fs, ...args })
  })

  define("resolveRef", async (args, ctx) => {
    return git.resolveRef({ fs: ctx.fs, ...args })
  })

  define("readCommit", async (args, ctx) => {
    return git.readCommit({ fs: ctx.fs, cache, ...args }) as any
  })

  define("readBlob", async (args, ctx) => {
    return git.readBlob({ fs: ctx.fs, cache, ...args }) as any
  })

  define("readTree", async (args, ctx) => {
    return git.readTree({ fs: ctx.fs, cache, ...args }) as any
  })

  define("isIgnored", async (args, ctx) => {
    return git.isIgnored({ fs: ctx.fs, ...args })
  })

  define("findRoot", async (args, ctx) => {
    return git.findRoot({ fs: ctx.fs, ...args })
  })

  // ── 写操作路由 ────────────────────────────────────────────

  define("init", async (args, ctx) => {
    return git.init({ fs: ctx.fs, ...args })
  })

  define("add", async (args, ctx) => {
    const data = await git.add({ fs: ctx.fs, cache, ...args })
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("remove", async (args, ctx) => {
    const data = await git.remove({ fs: ctx.fs, cache, ...args })
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("resetIndex", async (args, ctx) => {
    const data = await git.resetIndex({ fs: ctx.fs, cache, ...args })
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("commit", async (args, ctx) => {
    const data = await git.commit({ fs: ctx.fs, cache, ...args })
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("branch", async (args, ctx) => {
    return git.branch({ fs: ctx.fs, ...args })
  })

  define("checkout", async (args, ctx) => {
    const data = await git.checkout({ fs: ctx.fs, cache, onProgress: ctx.onProgress, ...args })
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("deleteBranch", async (args, ctx) => {
    return git.deleteBranch({ fs: ctx.fs, ...args })
  })

  define("merge", async (args, ctx) => {
    const data = await git.merge({ fs: ctx.fs, cache, ...args }) as any
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("abortMerge", async (args, ctx) => {
    return git.abortMerge({ fs: ctx.fs, ...args })
  })

  define("setConfig", async (args, ctx) => {
    return git.setConfig({ fs: ctx.fs, ...args })
  })

  define("addRemote", async (args, ctx) => {
    return git.addRemote({ fs: ctx.fs, ...args })
  })

  define("deleteRemote", async (args, ctx) => {
    return git.deleteRemote({ fs: ctx.fs, ...args })
  })

  // ── 网络操作路由（服务端注入 http client）────────────────

  define("clone", async (args, ctx) => {
    const data = await git.clone({
      fs: ctx.fs,
      http,
      onProgress: ctx.onProgress,
      onMessage: ctx.onMessage,
      ...args,
    })
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("fetch", async (args, ctx) => {
    return git.fetch({
      fs: ctx.fs,
      http,
      onProgress: ctx.onProgress,
      onMessage: ctx.onMessage,
      cache,
      ...args,
    }) as any
  })

  define("push", async (args, ctx) => {
    return git.push({
      fs: ctx.fs,
      http,
      onProgress: ctx.onProgress,
      onMessage: ctx.onMessage,
      cache,
      ...args,
    }) as any
  })

  define("pull", async (args, ctx) => {
    const data = await git.pull({
      fs: ctx.fs,
      http,
      onProgress: ctx.onProgress,
      onMessage: ctx.onMessage,
      cache,
      ...args,
    }) as any
    options?.onWriteComplete?.(args.dir)
    return data
  })

  define("fastForward", async (args, ctx) => {
    return git.fastForward({
      fs: ctx.fs,
      http,
      onProgress: ctx.onProgress,
      onMessage: ctx.onMessage,
      cache,
      ...args,
    }) as any
  })

  // ── 请求处理入口 ──────────────────────────────────────────

  /**
   * handleRequest: 核心 RPC 分发函数
   *
   * 接收原始 JSON 字符串（来自 HTTP body），
   * 解析后路由到对应 handler，返回统一格式的响应对象。
   *
   * 对应 tRPC 中的 resolveHTTPResponse() 函数。
   */
  async function handleRequest(rawBody: string): Promise<GitRpcResponse> {
    const startTime = Date.now()
    let requestId = "unknown"

    try {
      // ── Step 1: 解析请求体 ──────────────────────────────
      let rpcRequest: GitRpcRequest
      try {
        rpcRequest = JSON.parse(rawBody)
      } catch {
        return {
          ok: false,
          error: { code: "PARSE_ERROR", message: "Invalid JSON body" },
          requestId: "unknown",
          durationMs: Date.now() - startTime,
        }
      }

      requestId = rpcRequest.requestId ?? "unknown"
      const { method, args, progressChannelId } = rpcRequest

      // ── Step 2: 方法白名单校验 ──────────────────────────
      if (!ALLOWED_METHODS.has(method)) {
        return {
          ok: false,
          error: {
            code: "METHOD_NOT_FOUND",
            message: `Method "${method}" is not allowed`,
          },
          requestId,
          durationMs: Date.now() - startTime,
        }
      }

      // ── Step 3: 查找路由 handler ────────────────────────
      const handler = routes.get(method)
      if (!handler) {
        return {
          ok: false,
          error: {
            code: "METHOD_NOT_IMPLEMENTED",
            message: `Method "${method}" is not implemented on the server`,
          },
          requestId,
          durationMs: Date.now() - startTime,
        }
      }

      // ── Step 4: 构建 RouterContext，注入 fs + 进度回调 ──
      const ctx: RouterContext = {
        fs: fsImpl,
        onProgress: (event) => {
          if (progressChannelId) {
            sseManager.send(progressChannelId, {
              type: "progress",
              channelId: progressChannelId,
              payload: event,
            })
          }
        },
        onMessage: (msg) => {
          if (progressChannelId) {
            sseManager.send(progressChannelId, {
              type: "message",
              channelId: progressChannelId,
              payload: msg,
            })
          }
        },
      }

      // ── Step 5: 执行 handler ─────────────────────────────
      const data = await handler(args, ctx)

      // 通知 SSE 通道已完成
      if (progressChannelId) {
        sseManager.send(progressChannelId, {
          type: "done",
          channelId: progressChannelId,
          payload: "completed",
        })
      }

      return {
        ok: true,
        data,
        requestId,
        durationMs: Date.now() - startTime,
      }
    } catch (err: any) {
      // isomorphic-git 错误有 code 和 caller 字段
      return {
        ok: false,
        error: {
          code: err.code ?? "GIT_ERROR",
          message: err.message ?? "Unknown error",
          caller: err.caller,
        },
        requestId,
        durationMs: Date.now() - startTime,
      }
    }
  }

  return { handleRequest, routes, ALLOWED_METHODS }
}

export type GitRouter = ReturnType<typeof buildGitRouter>
