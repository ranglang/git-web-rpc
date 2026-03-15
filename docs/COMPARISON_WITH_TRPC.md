/**
 * docs/COMPARISON_WITH_TRPC.md
 * 
 * 与 tRPC 的设计对比分析
 * ─────────────────────────────────────────────────────────────
 */

# 与 tRPC 的设计对比

## tRPC 如何解析命令（请求）

tRPC 的核心处理流程在 `resolveHTTPResponse()` 中：

```
HTTP Request
  └─ URL 解析: /api/trpc/user.getById
       ├─ path = "user.getById"
       └─ 按 "." 分割 → router key 链: ["user", "getById"]

  └─ Body 解析: { "0": { json: { id: 1 } } }  (batch 格式)

  └─ Router 匹配:
       router.user.getById
         └─ procedure.input(z.object({ id: z.number() }))  # 用 zod 验证
              └─ procedure.query(({ input, ctx }) => ...)   # 执行
```

## 本方案如何解析命令

```
HTTP Request
  └─ URL: POST /api/git  (固定端点，方法名在 body 中)

  └─ Body 解析: { "method": "statusMatrix", "args": {...} }
       ├─ method = "statusMatrix"
       └─ args = { dir: "/repo" }

  └─ Router 匹配:
       routes.get("statusMatrix")
         ├─ ALLOWED_METHODS.has("statusMatrix")  # 白名单检查
         └─ handler(args, ctx)                    # 执行
              └─ git.statusMatrix({ fs: ctx.fs, ...args })
```

## 关键差异对比表

| 维度 | tRPC | 本方案 (Git RPC) |
|------|------|-----------------|
| **路由键** | URL path (`/api/trpc/router.method`) | Body 中的 `method` 字段 |
| **参数验证** | zod schema (通用) | TypeScript 类型 + 白名单 (git 专用) |
| **依赖注入** | `createContext()` 注入 `session/db` | `RouterContext` 注入 `fs/http/cache` |
| **传输格式** | JSON + 支持 batch | JSON (单请求) |
| **流式支持** | subscriptions (WebSocket) | SSE (单向进度推送) |
| **Proxy 客户端** | `createTRPCProxyClient()` | `createGitProxy()` |
| **Proxy 机制** | 递归 Proxy (支持嵌套 router) | 单层 Proxy (git API 是平的) |
| **类型安全** | 端到端 (server → client) | 端到端 (shared/types.ts) |
| **沙箱隔离** | 无（由用户在 context 中实现） | SandboxManager (per-session memfs) |

## tRPC Proxy Client 源码对比

```typescript
// tRPC 的 createTRPCProxyClient 实现（简化）
function createTRPCProxyClient(opts) {
  return new Proxy({}, {
    get(_, key) {
      // 嵌套 Proxy 支持 router.procedure 链式调用
      return new Proxy({}, {
        get(_, method) {
          return (input) => httpRequest({
            path: `${key}.${method}`,  // ← URL path 路由
            body: { "0": { json: input } }
          })
        }
      })
    }
  })
}

// 本方案的 createGitProxy（单层，更简单）
function createGitProxy(opts) {
  return new Proxy({}, {
    get(_, method) {
      return (args) => httpRequest({
        body: { method, args }  // ← body 路由
      })
    }
  })
}
```

## ES Proxy 的核心 get trap

```typescript
// Proxy handler.get 的完整语义：

const handler: ProxyHandler<object> = {
  get(target, prop, receiver) {
    // 每次属性访问都返回一个新函数
    // 这个函数被调用时才真正发起 HTTP 请求
    // 
    // 关键：不是立即执行，而是返回"可调用的描述符"
    // 这与 tRPC 的 createRecursiveProxy 完全相同的思路
    
    return function(args) {
      return callMethod(prop as string, args)
    }
  }
}

// 使用时的类型推导：
const git: GitProxyClient = createGitProxy()
//    ↑ TypeScript 知道每个属性是函数，且参数/返回值类型正确

git.status     // type: (args: { dir: string; filepath: string }) => Promise<GitStatusString>
git.log        // type: (args: { dir: string; depth?: number }) => Promise<CommitDescription[]>
git.commit     // type: (args: { dir: string; message: string; author: {...} }) => Promise<string>
```
