/**
 * example/nextjs/app/api/git/route.ts
 * ─────────────────────────────────────────────────────────────
 * Next.js App Router 集成示例
 * ─────────────────────────────────────────────────────────────
 */

// 使用 memfs 作为文件系统（可替换为 node:fs 操作真实磁盘）
import { Volume, createFsFromVolume } from "memfs"
import { createNextAppRouteHandler } from "../../../../packages/server/httpAdapter"

// 共享 volume（生产中应使用 SandboxManager 实现 per-session 隔离）
const vol = new Volume()
const fsImpl = createFsFromVolume(vol) as any

const { POST, GET } = createNextAppRouteHandler({ fsImpl })
export { POST, GET }

// ─────────────────────────────────────────────────────────────

/**
 * example/nextjs/app/page.tsx
 * ─────────────────────────────────────────────────────────────
 * Next.js 页面：使用 GitStatusPanel 组件
 * ─────────────────────────────────────────────────────────────
 */

// "use client"
//
// import { GitProvider } from "../../../packages/client/hooks/useGit"
// import { GitStatusPanel, GitCloneDialog } from "../../../packages/client/components/GitStatusPanel"
//
// export default function GitPage() {
//   return (
//     <GitProvider options={{ endpoint: "/api/git" }}>
//       <div style={{ padding: 24, display: "flex", gap: 24 }}>
//         <GitCloneDialog onSuccess={(dir) => console.log("Cloned to", dir)} />
//         <GitStatusPanel dir="/repos/my-project" refreshInterval={5000} />
//       </div>
//     </GitProvider>
//   )
// }

// ─────────────────────────────────────────────────────────────

/**
 * example/standalone-server/index.ts
 * ─────────────────────────────────────────────────────────────
 * 独立 Node.js HTTP 服务器示例
 * ─────────────────────────────────────────────────────────────
 */

// import { createServer } from "http"
// import { createNodeHttpAdapter } from "../../packages/server/httpAdapter"
// import { SandboxManager, createSandboxMiddleware } from "../../packages/server/gitSandbox"
//
// const manager = new SandboxManager({
//   maxSessions: 50,
//   idleTimeoutMs: 30 * 60 * 1000,
//   onPersist: async (sessionId, json) => {
//     // 持久化到 Redis / 数据库
//     await redis.set(`git:session:${sessionId}`, JSON.stringify(json))
//   },
//   onRestore: async (sessionId) => {
//     // 从 Redis 恢复
//     const data = await redis.get(`git:session:${sessionId}`)
//     return data ? JSON.parse(data) : null
//   },
// })
//
// const server = createServer(async (req, res) => {
//   // 提取 session
//   const sessionId = req.headers["x-git-session-id"] as string ?? "default"
//
//   if (req.method === "POST" && req.url === "/api/git") {
//     const chunks: Buffer[] = []
//     req.on("data", c => chunks.push(c))
//     req.on("end", async () => {
//       const body = Buffer.concat(chunks).toString()
//       const response = await manager.handleSessionRequest(sessionId, body)
//       res.writeHead(200, { "Content-Type": "application/json" })
//       res.end(JSON.stringify(response))
//     })
//     return
//   }
//
//   // GET /api/git/stats → 查看沙箱状态
//   if (req.method === "GET" && req.url === "/api/git/stats") {
//     res.writeHead(200, { "Content-Type": "application/json" })
//     res.end(JSON.stringify(manager.stats()))
//     return
//   }
//
//   res.writeHead(404)
//   res.end()
// })
//
// server.listen(3001, () => {
//   console.log("Git RPC server with sandbox isolation on :3001")
// })

export {}
