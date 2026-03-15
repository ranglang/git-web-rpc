/**
 * server/httpAdapter.ts
 * ─────────────────────────────────────────────────────────────
 * HTTP 适配层：将 gitRouter 挂载到具体的 HTTP 框架
 *
 * 支持：
 *   - Node.js 原生 http.IncomingMessage / http.ServerResponse
 *   - Express / Fastify 中间件风格
 *   - Next.js App Router (Request → Response)
 *   - SSE 端点 (GET /api/git/events?channel=xxx)
 *
 * 核心职责：
 *   1. 读取 HTTP 请求体
 *   2. 调用 router.handleRequest()
 *   3. 序列化响应为 JSON
 *   4. 处理 SSE 长连接
 * ─────────────────────────────────────────────────────────────
 */

import { createServer, type IncomingMessage, type ServerResponse } from "http"
import * as git from "isomorphic-git"
import { buildGitRouter, sseManager } from "./gitRouter"
import { fs } from "memfs"
import { FileWatcher } from "./fileWatcher"
import { StatusNotifier } from "./statusNotifier"

// ─── 工具：读取请求体 ────────────────────────────────────────

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

// ─── 1. Node.js 原生适配器 ────────────────────────────────────

/**
 * createNodeHttpAdapter
 *
 * 创建一个 Node.js http.createServer 兼容的请求处理器
 *
 * @example
 * ```ts
 * import { createServer } from "http"
 * import { createNodeHttpAdapter } from "./httpAdapter"
 *
 * const handler = createNodeHttpAdapter()
 * createServer(handler).listen(3001)
 * ```
 */
export function createNodeHttpAdapter(options: { fsImpl?: typeof fs } = {}) {
  const fileWatcher = new FileWatcher()
  const statusNotifier = new StatusNotifier(sseManager)
  const router = buildGitRouter(options.fsImpl ?? fs, {
    onWriteComplete: (dir: string) => statusNotifier.notifyChange(dir),
  })
  const fsImpl = options.fsImpl ?? fs
  const cache: object = {}

  // ── Helper: flatten a git tree recursively into { path → oid } ──
  async function flattenTree(dir: string, treeOid: string): Promise<Map<string, string>> {
    const result = new Map<string, string>()
    async function walk(oid: string, prefix: string) {
      const { tree } = await git.readTree({ fs: fsImpl, cache, dir, oid })
      for (const entry of tree) {
        const fullPath = prefix ? `${prefix}/${entry.path}` : entry.path
        if (entry.type === "blob" || !entry.type) {
          result.set(fullPath, entry.oid)
        } else if (entry.type === "tree") {
          await walk(entry.oid, fullPath)
        }
      }
    }
    await walk(treeOid, "")
    return result
  }

  // ── Helper: detect binary / unreadable files ──
  const SKIP_EXTENSIONS = new Set([
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".svg", ".webp",
    ".woff", ".woff2", ".ttf", ".eot", ".otf",
    ".zip", ".tar", ".gz", ".bz2", ".7z", ".rar",
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt",
    ".mp3", ".mp4", ".avi", ".mov", ".wav", ".flac",
    ".exe", ".dll", ".so", ".dylib", ".bin",
    ".lock", ".map",
  ])
  const MAX_BLOB_SIZE = 100_000 // 100KB

  function shouldSkipFile(filepath: string): boolean {
    const ext = filepath.slice(filepath.lastIndexOf(".")).toLowerCase()
    return SKIP_EXTENSIONS.has(ext)
  }

  function isBinary(buf: Uint8Array): boolean {
    const len = Math.min(buf.length, 8000)
    for (let i = 0; i < len; i++) {
      if (buf[i] === 0) return true
    }
    return false
  }

  return async function handler(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`)

    // ── CORS headers ─────────────────────────────────────
    res.setHeader("Access-Control-Allow-Origin", "*")
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
    res.setHeader("Access-Control-Allow-Headers", "Content-Type")

    if (req.method === "OPTIONS") {
      res.writeHead(204)
      res.end()
      return
    }

    // ── SSE 端点: GET /api/git/status-events?dir=xxx ───
    if (req.method === "GET" && url.pathname === "/api/git/status-events") {
      const dir = url.searchParams.get("dir")
      const channelId = `status-${Date.now()}-${Math.random().toString(36).slice(2)}`

      // 设置 SSE headers
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      })
      res.flushHeaders?.()

      // 注册通道到 StatusNotifier
      const unregisterChannel = statusNotifier.registerChannel(channelId, (msg) => {
        res.write(`data: ${JSON.stringify(msg)}\n\n`)
      })

      // 如果提供了目录，启动文件监听
      let unwatchDir: (() => void) | null = null
      if (dir) {
        unwatchDir = fileWatcher.watch(dir, () => {
          statusNotifier.notifyChange(dir)
        })
      }

      // 客户端断开时清理
      req.on("close", () => {
        unregisterChannel()
        unwatchDir?.()
        res.end()
      })

      // 发送初始心跳
      res.write(`: connected channel=${channelId}\n\n`)
      return
    }

    // ── SSE 端点: GET /api/git/events?channel=xxx ────────
    if (req.method === "GET" && url.pathname === "/api/git/events") {
      const channelId = url.searchParams.get("channel")
      if (!channelId) {
        res.writeHead(400, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: "Missing channel parameter" }))
        return
      }

      // 设置 SSE headers
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no", // nginx 反代时禁止缓冲
      })
      res.flushHeaders?.()

      // 注册 SSE 写入函数
      const unregister = sseManager.register(channelId, (msg) => {
        res.write(`data: ${JSON.stringify(msg)}\n\n`)
      })

      // 客户端断开时清理
      req.on("close", () => {
        unregister()
        res.end()
      })

      // 发送初始心跳
      res.write(`: connected channel=${channelId}\n\n`)
      return
    }

    // ── RPC 端点: POST /api/git ──────────────────────────
    if (req.method === "POST" && url.pathname === "/api/git") {
      const body = await readBody(req)
      const rpcResponse = await router.handleRequest(body)

      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(rpcResponse))
      return
    }

    // ── Custom: POST /api/git/commit-files ─────────────────
    // Returns list of files changed in a commit (vs its parent)
    if (req.method === "POST" && url.pathname === "/api/git/commit-files") {
      const body = await readBody(req)
      try {
        const { dir, oid } = JSON.parse(body)
        const commitData = await git.readCommit({ fs: fsImpl, cache, dir, oid })
        const commitTree = commitData.commit.tree
        const parentOid = commitData.commit.parent[0] // undefined for root commit

        const currentFiles = await flattenTree(dir, commitTree)
        const parentFiles = parentOid
          ? await flattenTree(dir, (await git.readCommit({ fs: fsImpl, cache, dir, oid: parentOid })).commit.tree)
          : new Map<string, string>()

        const changes: Array<{ filepath: string; type: "added" | "modified" | "deleted"; skipped: boolean }> = []

        // Added or modified
        for (const [path, blobOid] of currentFiles) {
          const parentBlobOid = parentFiles.get(path)
          if (!parentBlobOid) {
            changes.push({ filepath: path, type: "added", skipped: shouldSkipFile(path) })
          } else if (parentBlobOid !== blobOid) {
            changes.push({ filepath: path, type: "modified", skipped: shouldSkipFile(path) })
          }
        }
        // Deleted
        for (const [path] of parentFiles) {
          if (!currentFiles.has(path)) {
            changes.push({ filepath: path, type: "deleted", skipped: shouldSkipFile(path) })
          }
        }

        changes.sort((a, b) => a.filepath.localeCompare(b.filepath))
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, data: changes }))
      } catch (err: any) {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: err.message }))
      }
      return
    }

    // ── Custom: POST /api/git/file-diff ──────────────────
    // Returns old/new content for a file in a commit
    if (req.method === "POST" && url.pathname === "/api/git/file-diff") {
      const body = await readBody(req)
      try {
        const { dir, oid, filepath } = JSON.parse(body)
        const commitData = await git.readCommit({ fs: fsImpl, cache, dir, oid })
        const parentOid = commitData.commit.parent[0]

        async function readBlobContent(treeOid: string, fpath: string): Promise<string | null> {
          try {
            const { blob } = await git.readBlob({ fs: fsImpl, cache, dir, oid: treeOid, filepath: fpath })
            if (blob.length > MAX_BLOB_SIZE) return "[File too large to display]"
            if (isBinary(blob)) return "[Binary file]"
            return new TextDecoder().decode(blob)
          } catch {
            return null
          }
        }

        const newContent = await readBlobContent(oid, filepath)
        const oldContent = parentOid ? await readBlobContent(parentOid, filepath) : null

        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, data: { oldContent, newContent } }))
      } catch (err: any) {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: err.message }))
      }
      return
    }

    // ── Custom: POST /api/git/working-diff ──────────────
    // Returns diff of a file in the working tree vs HEAD
    if (req.method === "POST" && url.pathname === "/api/git/working-diff") {
      const body = await readBody(req)
      try {
        const { dir, filepath } = JSON.parse(body)

        // Read current working tree content from the real filesystem
        let workingContent: string | null = null
        try {
          const fullPath = `${dir}/${filepath}`
          const buf = await (fsImpl.promises ?? fsImpl).readFile(fullPath)
          const raw = buf instanceof Uint8Array ? buf : new Uint8Array(Buffer.from(buf as any))
          if (raw.length > MAX_BLOB_SIZE) {
            workingContent = "[File too large to display]"
          } else if (isBinary(raw)) {
            workingContent = "[Binary file]"
          } else {
            workingContent = new TextDecoder().decode(raw)
          }
        } catch {
          workingContent = null // file deleted or unreadable
        }

        // Read HEAD version via isomorphic-git
        let headContent: string | null = null
        try {
          const headOid = await git.resolveRef({ fs: fsImpl, dir, ref: "HEAD" })
          const { blob } = await git.readBlob({ fs: fsImpl, cache, dir, oid: headOid, filepath })
          if (blob.length > MAX_BLOB_SIZE) {
            headContent = "[File too large to display]"
          } else if (isBinary(blob)) {
            headContent = "[Binary file]"
          } else {
            headContent = new TextDecoder().decode(blob)
          }
        } catch {
          headContent = null // new file, not in HEAD
        }

        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, data: { oldContent: headContent, newContent: workingContent } }))
      } catch (err: any) {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: err.message }))
      }
      return
    }

    // ── 404 ───────────────────────────────────────────────
    res.writeHead(404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: "Not found" }))
  }
}

// ─── 2. Express 中间件适配器 ─────────────────────────────────

/**
 * createExpressMiddleware
 *
 * @example
 * ```ts
 * import express from "express"
 * import { createExpressMiddleware } from "./httpAdapter"
 *
 * const app = express()
 * app.use("/api/git", createExpressMiddleware())
 * ```
 */
export function createExpressMiddleware(options: { fsImpl?: typeof fs } = {}) {
  const router = buildGitRouter(options.fsImpl ?? fs)

  return async function middleware(req: any, res: any, next: any) {
    const isGitRpc = req.path === "/" && req.method === "POST"
    const isGitSse = req.path === "/events" && req.method === "GET"

    if (isGitSse) {
      const channelId = req.query.channel
      if (!channelId) {
        res.status(400).json({ error: "Missing channel" })
        return
      }
      res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      })
      res.flushHeaders()

      const unregister = sseManager.register(channelId, (msg) => {
        res.write(`data: ${JSON.stringify(msg)}\n\n`)
      })
      req.on("close", () => { unregister(); res.end() })
      res.write(`: connected channel=${channelId}\n\n`)
      return
    }

    if (isGitRpc) {
      // Express 通常已有 body parser，直接取 req.body
      const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body)
      const rpcResponse = await router.handleRequest(body)
      res.json(rpcResponse)
      return
    }

    next()
  }
}

// ─── 3. Next.js App Router 适配器 ───────────────────────────

/**
 * createNextAppRouteHandler
 *
 * 用于 Next.js 13+ App Router 的 route.ts 文件
 *
 * @example
 * ```ts
 * // app/api/git/route.ts
 * import { createNextAppRouteHandler } from "@/server/httpAdapter"
 * export const { POST, GET } = createNextAppRouteHandler()
 * ```
 */
export function createNextAppRouteHandler(options: { fsImpl?: typeof fs } = {}) {
  const router = buildGitRouter(options.fsImpl ?? fs)

  const POST = async (request: Request): Promise<Response> => {
    const body = await request.text()
    const rpcResponse = await router.handleRequest(body)
    return new Response(JSON.stringify(rpcResponse), {
      headers: { "Content-Type": "application/json" },
    })
  }

  const GET = (request: Request): Response => {
    const url = new URL(request.url)
    const channelId = url.searchParams.get("channel")
    if (!channelId) {
      return new Response("Missing channel", { status: 400 })
    }

    // Web Streams API SSE
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const unregister = sseManager.register(channelId, (msg) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(msg)}\n\n`))
        })
        // 连接关闭时清理（Next.js 会在请求中止时关闭 stream）
        request.signal.addEventListener("abort", () => {
          unregister()
          controller.close()
        })
        controller.enqueue(encoder.encode(`: connected channel=${channelId}\n\n`))
      },
    })

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    })
  }

  return { POST, GET }
}

// ─── 4. 独立启动（开发服务器） ───────────────────────────────

/**
 * 直接运行此文件时，启动一个独立的 git rpc 服务器
 *
 * @example
 * ```bash
 * npx ts-node server/httpAdapter.ts
 * # → Git RPC server running on http://localhost:3001
 * ```
 */
if (require.main === module) {
  const PORT = parseInt(process.env.PORT ?? "3001", 10)
  // Use real node:fs to access the actual filesystem
  const nodeFs = require("fs")
  const handler = createNodeHttpAdapter({ fsImpl: nodeFs })
  const server = createServer(handler)

  server.listen(PORT, () => {
    console.log(`✅ Git RPC server running on http://localhost:${PORT}`)
    console.log(`   POST /api/git              → RPC endpoint`)
    console.log(`   GET  /api/git/events        → SSE progress stream`)
    console.log(`   GET  /api/git/status-events → SSE status change stream`)
  })
}
