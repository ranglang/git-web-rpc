/**
 * docs/FLOW_DIAGRAM.ts
 * ─────────────────────────────────────────────────────────────
 * 完整数据流示意（可执行的伪代码注释版）
 * 用于说明一次 git.statusMatrix() 调用的完整生命周期
 * ─────────────────────────────────────────────────────────────
 */

// ════════════════════════════════════════════════════════════
// STEP 0: 应用初始化
// ════════════════════════════════════════════════════════════
/*
  // App.tsx
  <GitProvider options={{ endpoint: "/api/git", timeout: 30000 }}>
    <GitStatusPanel dir="/repos/my-project" />
  </GitProvider>

  ↓ GitProvider 内部：
  const git = useMemo(() => createGitProxy(options), [])
       └── new Proxy(Object.create(null), {
             get(target, prop) {
               return (args) => callMethod(prop, args)
             }
           })
*/

// ════════════════════════════════════════════════════════════
// STEP 1: React 组件触发数据获取
// ════════════════════════════════════════════════════════════
/*
  // GitStatusPanel.tsx
  const { data: matrix } = useGitStatusMatrix({ dir: "/repos/my-project" })

  ↓ useGitStatusMatrix 内部：
  useEffect(() => {
    git.statusMatrix({ dir: "/repos/my-project" })
    //  ↑ 属性访问 "statusMatrix" 被 Proxy.get 拦截
  }, [])
*/

// ════════════════════════════════════════════════════════════
// STEP 2: ES Proxy 拦截 & 序列化
// ════════════════════════════════════════════════════════════
/*
  // Proxy.get handler:
  get(target, prop = "statusMatrix") {
    return (args) => callMethod("statusMatrix", args)
                     ↑ 返回闭包，此时不发请求
  }

  // 调用时（useEffect 执行）:
  callMethod("statusMatrix", { dir: "/repos/my-project" })
    ↓
    requestId = "git-rpc-lq3f2k-0-x7y2"
    rpcRequest = {
      method: "statusMatrix",
      args: { dir: "/repos/my-project" },
      requestId: "git-rpc-lq3f2k-0-x7y2",
      progressChannelId: undefined  // 非网络操作，不需要
    }
    ↓
    fetch("/api/git", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rpcRequest)
    })
*/

// ════════════════════════════════════════════════════════════
// STEP 3: HTTP 传输
// ════════════════════════════════════════════════════════════
/*
  POST /api/git  HTTP/1.1
  Content-Type: application/json

  {
    "method": "statusMatrix",
    "args": { "dir": "/repos/my-project" },
    "requestId": "git-rpc-lq3f2k-0-x7y2"
  }
*/

// ════════════════════════════════════════════════════════════
// STEP 4: 服务端接收 & tRPC 风格路由解析
// ════════════════════════════════════════════════════════════
/*
  // httpAdapter.ts → router.handleRequest(body)

  // handleRequest 内部流程（对应 tRPC 的 resolveHTTPResponse）：

  // 4a. 解析 JSON
  rpcRequest = JSON.parse(body)
  // → { method: "statusMatrix", args: {...}, requestId: "..." }

  // 4b. 方法白名单检查（安全）
  if (!ALLOWED_METHODS.has("statusMatrix")) throw 403

  // 4c. 路由查找（Map 查找，O(1)）
  handler = routes.get("statusMatrix")
  // → async (args, ctx) => git.statusMatrix({ fs: ctx.fs, cache, ...args })

  // 4d. 构建 RouterContext（注入 fs）
  ctx = {
    fs: sandboxManager.getSession(sessionId).volume,  // 隔离的 memfs
    onProgress: (event) => sseManager.send(channelId, event),
    onMessage: (msg) => sseManager.send(channelId, msg),
  }

  // 4e. 执行 handler
  data = await handler(args, ctx)
  // → git.statusMatrix({
  //     fs: ctx.fs,     ← 服务端注入！客户端不传
  //     cache: {},      ← 服务端注入！
  //     dir: "/repos/my-project"  ← 来自客户端
  //   })
*/

// ════════════════════════════════════════════════════════════
// STEP 5: isomorphic-git 执行
// ════════════════════════════════════════════════════════════
/*
  git.statusMatrix({
    fs: memfsVolume,  // 内存文件系统
    dir: "/repos/my-project",
    cache: {}
  })
  →
  [
    ["src/App.tsx",      1, 2, 1],  // modified
    ["src/index.ts",     1, 1, 1],  // unmodified
    ["README.md",        1, 2, 2],  // staged
    ["src/newfile.ts",   0, 2, 0],  // untracked
    [".env",             1, 0, 1],  // deleted in workdir
  ]
*/

// ════════════════════════════════════════════════════════════
// STEP 6: 序列化响应
// ════════════════════════════════════════════════════════════
/*
  HTTP/1.1 200 OK
  Content-Type: application/json

  {
    "ok": true,
    "data": [
      ["src/App.tsx",   1, 2, 1],
      ["src/index.ts",  1, 1, 1],
      ["README.md",     1, 2, 2],
      ["src/newfile.ts",0, 2, 0],
      [".env",          1, 0, 1]
    ],
    "requestId": "git-rpc-lq3f2k-0-x7y2",
    "durationMs": 12
  }
*/

// ════════════════════════════════════════════════════════════
// STEP 7: 客户端接收 & React 状态更新
// ════════════════════════════════════════════════════════════
/*
  // Proxy callMethod 收到响应：
  rpcResponse = await response.json()
  // → { ok: true, data: [[...], ...], ... }

  if (!rpcResponse.ok) throw new GitRpcRemoteError(...)
  return rpcResponse.data  // 返回 StatusMatrix

  // useAsync hook 收到 Promise resolve：
  setData(statusMatrix)   // 触发 React re-render
  setLoading(false)

  // GitStatusPanel 重新渲染：
  // matrix = [["src/App.tsx",1,2,1], ...]
  // getStagedFiles(matrix)   → ["README.md"]
  // getModifiedFiles(matrix) → ["src/App.tsx"]
  // getUntrackedFiles(matrix)→ ["src/newfile.ts"]
  // → 渲染文件列表 UI
*/

// ════════════════════════════════════════════════════════════
// STEP 8: SSE 进度流（网络操作专用）
// ════════════════════════════════════════════════════════════
/*
  // git.clone 时额外的 SSE 通道：

  // 客户端（先建立 SSE 连接，再发 RPC 请求）：
  const es = new EventSource("/api/git/events?channel=git-rpc-abc-0-xyz")
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    // msg.type === "progress" → 更新进度条
    // msg.type === "done"     → 关闭 EventSource
  }

  // 服务端推送：
  git.clone({
    fs, http,
    onProgress: (event) => {
      sseManager.send("git-rpc-abc-0-xyz", {
        type: "progress",
        channelId: "git-rpc-abc-0-xyz",
        payload: { phase: "Receiving objects", loaded: 42, total: 100, lengthComputable: true }
      })
      // → SSE frame:
      // data: {"type":"progress","channelId":"...","payload":{"phase":"Receiving objects","loaded":42,"total":100}}
    }
  })
*/

export {}  // 使此文件成为模块
