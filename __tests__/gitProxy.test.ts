/**
 * __tests__/gitProxy.test.ts
 * ─────────────────────────────────────────────────────────────
 * 单元测试：验证 ES Proxy RPC 机制的完整流程
 *
 * 测试策略：
 *   - mock fetch，不真实发起 HTTP 请求
 *   - 验证 Proxy 的 get 拦截行为
 *   - 验证请求序列化格式
 *   - 验证响应反序列化
 *   - 验证错误处理
 * ─────────────────────────────────────────────────────────────
 */

import { createGitProxy, GitRpcRemoteError, GitRpcTimeoutError } from "../packages/client/gitProxy"
import type { GitRpcRequest, GitRpcResponse } from "../packages/shared/types"

// ─── Mock fetch 工厂 ──────────────────────────────────────────

function createMockFetch(responseData: GitRpcResponse) {
  return jest.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve(responseData),
  })
}

// ─── 测试套件 ─────────────────────────────────────────────────

describe("createGitProxy (ES Proxy RPC Client)", () => {

  // ── 基础 Proxy 行为 ────────────────────────────────────────

  test("属性访问返回可调用的异步函数", () => {
    const git = createGitProxy({ fetch: createMockFetch({ ok: true, data: "unmodified", requestId: "x", durationMs: 1 }) })
    // Proxy.get 拦截 → 返回函数
    expect(typeof git.status).toBe("function")
    expect(typeof git.log).toBe("function")
    expect(typeof git.commit).toBe("function")
  })

  test("调用 git.status() 发出正确的 HTTP POST 请求", async () => {
    const mockFetch = createMockFetch({
      ok: true,
      data: "modified",
      requestId: "req-1",
      durationMs: 10,
    })

    const git = createGitProxy({
      endpoint: "/api/git",
      fetch: mockFetch,
    })

    const result = await git.status({ dir: "/repo", filepath: "src/App.tsx" })

    // ① 验证 fetch 被调用
    expect(mockFetch).toHaveBeenCalledTimes(1)

    // ② 验证 URL 和 method
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe("/api/git")
    expect(init.method).toBe("POST")

    // ③ 验证请求体结构
    const body: GitRpcRequest = JSON.parse(init.body)
    expect(body.method).toBe("status")
    expect(body.args).toEqual({ dir: "/repo", filepath: "src/App.tsx" })
    expect(typeof body.requestId).toBe("string")
    expect(body.requestId.startsWith("git-rpc-")).toBe(true)

    // ④ 验证返回值
    expect(result).toBe("modified")
  })

  test("网络操作自动附加 progressChannelId", async () => {
    const mockFetch = createMockFetch({ ok: true, data: undefined, requestId: "r", durationMs: 5 })

    // 替换 EventSource
    ;(global as any).EventSource = class {
      constructor() {}
      close() {}
      set onmessage(_: any) {}
    }

    const git = createGitProxy({ fetch: mockFetch })
    await git.clone({ dir: "/repo", url: "https://github.com/test/test.git" })

    const body: GitRpcRequest = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.progressChannelId).toBeDefined()
    expect(body.progressChannelId).toBe(body.requestId) // clone 用 requestId 作为 channelId
  })

  test("服务端错误被转为 GitRpcRemoteError", async () => {
    const mockFetch = createMockFetch({
      ok: false,
      error: { code: "NotFoundError", message: "Could not find file", caller: "git.status" },
      requestId: "req-err",
      durationMs: 3,
    })

    const git = createGitProxy({ fetch: mockFetch })

    await expect(git.status({ dir: "/repo", filepath: "notexist.ts" }))
      .rejects
      .toThrow(GitRpcRemoteError)
  })

  test("请求超时触发 GitRpcTimeoutError", async () => {
    // fetch 永远不 resolve
    const hangingFetch = jest.fn(() => new Promise(() => {}))

    const git = createGitProxy({
      fetch: hangingFetch as any,
      timeout: 50, // 50ms 超时
    })

    await expect(git.status({ dir: "/repo", filepath: "any.ts" }))
      .rejects
      .toThrow(GitRpcTimeoutError)
  }, 1000)

  test("onRequest 拦截器可以修改请求", async () => {
    const mockFetch = createMockFetch({ ok: true, data: [], requestId: "r", durationMs: 1 })

    const git = createGitProxy({
      fetch: mockFetch,
      onRequest: (req) => ({
        ...req,
        args: { ...req.args, _injected: "from-interceptor" } as any,
      }),
    })

    await git.log({ dir: "/repo" })
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.args._injected).toBe("from-interceptor")
  })

  test("Proxy 是不可变的，直接 set 会抛出", () => {
    const git = createGitProxy()
    expect(() => {
      ;(git as any).status = "hacked"
    }).toThrow()
  })

  test("多个并发调用发出独立 requestId", async () => {
    const mockFetch = createMockFetch({ ok: true, data: "unmodified", requestId: "r", durationMs: 1 })
    const git = createGitProxy({ fetch: mockFetch })

    await Promise.all([
      git.status({ dir: "/repo", filepath: "a.ts" }),
      git.status({ dir: "/repo", filepath: "b.ts" }),
      git.status({ dir: "/repo", filepath: "c.ts" }),
    ])

    const ids = mockFetch.mock.calls.map((call: any) =>
      JSON.parse(call[1].body).requestId
    )
    // 所有 requestId 唯一
    expect(new Set(ids).size).toBe(3)
  })
})

// ─── 路由器测试 ───────────────────────────────────────────────

import { buildGitRouter } from "../packages/server/gitRouter"
import { Volume, createFsFromVolume } from "memfs"
import * as git from "isomorphic-git"

describe("buildGitRouter (Server-side RPC Router)", () => {

  async function setupRepo() {
    const vol = new Volume()
    const fs = createFsFromVolume(vol) as any
    // 初始化仓库
    await git.init({ fs, dir: "/test-repo" })
    await git.setConfig({ fs, dir: "/test-repo", path: "user.name", value: "Test User" })
    await git.setConfig({ fs, dir: "/test-repo", path: "user.email", value: "test@test.com" })
    // 写入文件
    fs.mkdirSync("/test-repo", { recursive: true })
    fs.writeFileSync("/test-repo/hello.txt", "hello world")
    await git.add({ fs, dir: "/test-repo", filepath: "hello.txt" })
    await git.commit({ fs, dir: "/test-repo", message: "init", author: { name: "Test", email: "t@t.com" } })
    return { vol, fs }
  }

  test("handleRequest 正确路由 status 方法", async () => {
    const { fs } = await setupRepo()
    const router = buildGitRouter(fs)

    const response = await router.handleRequest(JSON.stringify({
      method: "status",
      args: { dir: "/test-repo", filepath: "hello.txt" },
      requestId: "test-1",
    }))

    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(response.data).toBe("unmodified")
    }
  })

  test("handleRequest 正确路由 listBranches 方法", async () => {
    const { fs } = await setupRepo()
    const router = buildGitRouter(fs)

    const response = await router.handleRequest(JSON.stringify({
      method: "listBranches",
      args: { dir: "/test-repo" },
      requestId: "test-2",
    }))

    expect(response.ok).toBe(true)
    if (response.ok) {
      expect(Array.isArray(response.data)).toBe(true)
      expect((response.data as string[]).length).toBeGreaterThan(0)
    }
  })

  test("未知方法返回 METHOD_NOT_FOUND 错误", async () => {
    const { fs } = await setupRepo()
    const router = buildGitRouter(fs)

    const response = await router.handleRequest(JSON.stringify({
      method: "execShell",  // 危险方法，不在白名单
      args: { cmd: "rm -rf /" },
      requestId: "test-hack",
    }))

    expect(response.ok).toBe(false)
    if (!response.ok) {
      expect(response.error.code).toBe("METHOD_NOT_FOUND")
    }
  })

  test("无效 JSON 返回 PARSE_ERROR", async () => {
    const { fs } = await setupRepo()
    const router = buildGitRouter(fs)

    const response = await router.handleRequest("this is not json{{{{")

    expect(response.ok).toBe(false)
    if (!response.ok) {
      expect(response.error.code).toBe("PARSE_ERROR")
    }
  })

  test("git 操作异常被正确包装", async () => {
    const { fs } = await setupRepo()
    const router = buildGitRouter(fs)

    const response = await router.handleRequest(JSON.stringify({
      method: "status",
      args: { dir: "/not-a-repo", filepath: "file.txt" },
      requestId: "test-err",
    }))

    expect(response.ok).toBe(false)
    if (!response.ok) {
      expect(typeof response.error.message).toBe("string")
    }
  })

  test("响应包含 durationMs 字段", async () => {
    const { fs } = await setupRepo()
    const router = buildGitRouter(fs)

    const response = await router.handleRequest(JSON.stringify({
      method: "currentBranch",
      args: { dir: "/test-repo" },
      requestId: "test-dur",
    }))

    expect(typeof response.durationMs).toBe("number")
    expect(response.durationMs).toBeGreaterThanOrEqual(0)
  })
})
