# Git Web RPC — 端到端架构设计文档

## 总体架构

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                          BROWSER (Client Side)                              │
│                                                                             │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │                     React Component Layer                            │   │
│  │                                                                      │   │
│  │   <GitStatus dir="/repo" />   <GitLog />   <GitStaging />            │   │
│  │         │                        │               │                   │   │
│  │         └────────────────────────┴───────────────┘                   │   │
│  │                          useGit() Hook                               │   │
│  └────────────────────────────────┬─────────────────────────────────────┘   │
│                                   │                                         │
│  ┌────────────────────────────────▼─────────────────────────────────────┐   │
│  │                    ES Proxy RPC Client                               │   │
│  │                                                                      │   │
│  │   const git = createGitProxy()                                       │   │
│  │                                                                      │   │
│  │   git.status(args)     ──► Proxy.get("status")                       │   │
│  │   git.log(args)        ──► Proxy.get("log")                          │   │
│  │   git.commit(args)     ──► Proxy.get("commit")                       │   │
│  │                                                                      │   │
│  │   每次方法调用 → 序列化为 { method, args } → HTTP POST               │   │
│  └────────────────────────────────┬─────────────────────────────────────┘   │
│                                   │  HTTP POST /api/git                     │
└───────────────────────────────────┼─────────────────────────────────────────┘
                                    │
                    ╔═══════════════▼══════════════════╗
                    ║   Request Body (JSON over HTTP)  ║
                    ║   {                              ║
                    ║     method: "statusMatrix",      ║
                    ║     args: { dir: "/repo" },      ║
                    ║     requestId: "uuid-xxx"        ║
                    ║   }                              ║
                    ╚═══════════════╤══════════════════╝
                                    │
┌───────────────────────────────────┼─────────────────────────────────────────┐
│                          SERVER (Sandbox Side)                              │
│                                   │                                         │
│  ┌────────────────────────────────▼─────────────────────────────────────┐   │
│  │                   HTTP Router / Request Parser                       │   │
│  │                                                                      │   │
│  │   POST /api/git                                                      │   │
│  │     → parse body: { method, args }                                   │   │
│  │     → validate method whitelist                                      │   │
│  │     → dispatch to GitExecutor                                        │   │
│  └────────────────────────────────┬─────────────────────────────────────┘   │
│                                   │                                         │
│  ┌────────────────────────────────▼─────────────────────────────────────┐   │
│  │                      Git Executor (Sandbox)                          │   │
│  │                                                                      │   │
│  │   import * as git from "isomorphic-git"                              │   │
│  │   import { fs } from "memfs"  // or node:fs                         │   │
│  │                                                                      │   │
│  │   executor.run(method, args)                                         │   │
│  │     → git[method]({ fs, ...args })                                   │   │
│  │     → serialize result → JSON response                               │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────┘
```

## 核心设计原则

### 1. ES Proxy 作为 RPC 透明代理

```
Client 侧的 git 对象实际上是一个 Proxy，
任何属性访问 (git.xxx) 都会被拦截，
返回一个自动发起 HTTP 请求的异步函数，
实现调用者无感知的远程执行。
```

### 2. tRPC 风格的请求解析

参考 tRPC 的 router 设计：
- 方法名作为路由 key
- 参数严格类型校 j

- 


- 响应统一包装 `{ ok, data, error }`

### 3. 三层隔离

```
React UI  ←→  Proxy Client  ←→  HTTP  ←→  Server Router  ←→  Git Executor (isomorphic-git)
  展示层         RPC层          传输层        解析层               执行层
```
