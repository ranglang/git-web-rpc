/**
 * shared/types.ts
 * ─────────────────────────────────────────────────────────────
 * 客户端 / 服务端共享类型定义
 * 完全对齐 isomorphic-git 的 API 签名，并去除 fs/http 注入字段
 * (服务端会自动注入)
 * ─────────────────────────────────────────────────────────────
 */

// ─── Git 状态字符串 (来自 isomorphic-git 文档) ───────────────
export type GitStatusString =
  | "ignored"
  | "unmodified"
  | "*modified"
  | "*deleted"
  | "*added"
  | "absent"
  | "modified"
  | "deleted"
  | "added"
  | "*unmodified"
  | "*absent"
  | "*undeleted"
  | "*undeletemodified"

// ─── statusMatrix 行 ─────────────────────────────────────────
export type Filename = string
export type HeadStatus = 0 | 1
export type WorkdirStatus = 0 | 1 | 2
export type StageStatus = 0 | 1 | 2 | 3
export type StatusRow = [Filename, HeadStatus, WorkdirStatus, StageStatus]
export type StatusMatrix = StatusRow[]

// ─── Commit 描述 ──────────────────────────────────────────────
export interface CommitAuthor {
  name: string
  email: string
  timestamp: number
  timezoneOffset: number
}

export interface CommitDescription {
  oid: string
  message: string
  tree: string
  parent: string[]
  author: CommitAuthor
  committer: CommitAuthor
  gpgsig?: string
}

// ─── isomorphic-git 所有可代理的方法入参定义 ─────────────────
// 注意: fs / http / cache / onProgress 等由服务端注入，客户端无需传
export interface GitMethodArgs {
  // ── 只读查询 ──────────────────────────────────────────────
  status: {
    dir: string
    gitdir?: string
    filepath: string
  }
  statusMatrix: {
    dir: string
    gitdir?: string
    filepaths?: string[]
    filter?: never // 函数不能序列化，禁止
  }
  log: {
    dir: string
    gitdir?: string
    ref?: string
    depth?: number
    since?: Date
    force?: boolean
    follow?: boolean
  }
  listBranches: {
    dir: string
    gitdir?: string
    remote?: string
  }
  currentBranch: {
    dir: string
    gitdir?: string
    fullname?: boolean
    test?: boolean
  }
  listFiles: {
    dir: string
    gitdir?: string
    ref?: string
  }
  listRemotes: {
    dir: string
    gitdir?: string
  }
  listTags: {
    dir: string
    gitdir?: string
  }
  getConfig: {
    dir: string
    gitdir?: string
    path: string
  }
  resolveRef: {
    dir: string
    gitdir?: string
    ref: string
    depth?: number
  }
  readCommit: {
    dir: string
    gitdir?: string
    oid: string
  }
  readBlob: {
    dir: string
    gitdir?: string
    oid: string
    filepath?: string
  }
  readTree: {
    dir: string
    gitdir?: string
    oid: string
    filepath?: string
  }
  isIgnored: {
    dir: string
    gitdir?: string
    filepath: string
  }
  findRoot: {
    filepath: string
  }
  // ── 写操作 ─────────────────────────────────────────────────
  init: {
    dir: string
    gitdir?: string
    defaultBranch?: string
    bare?: boolean
    object?: boolean
  }
  add: {
    dir: string
    gitdir?: string
    filepath: string | string[]
  }
  remove: {
    dir: string
    gitdir?: string
    filepath: string
  }
  resetIndex: {
    dir: string
    gitdir?: string
    filepath: string
    ref?: string
  }
  commit: {
    dir: string
    gitdir?: string
    message: string
    author: { name: string; email: string; timestamp?: number }
    committer?: { name: string; email: string }
    amend?: boolean
    dryRun?: boolean
    noUpdateBranch?: boolean
    ref?: string
    parent?: string[]
    tree?: string
  }
  branch: {
    dir: string
    gitdir?: string
    ref: string
    object?: string
    checkout?: boolean
    push?: boolean
    remote?: string
    force?: boolean
  }
  checkout: {
    dir: string
    gitdir?: string
    ref?: string
    filepaths?: string[]
    remote?: string
    noCheckout?: boolean
    noUpdateHead?: boolean
    dryRun?: boolean
    force?: boolean
  }
  deleteBranch: {
    dir: string
    gitdir?: string
    ref: string
    remote?: string
    remoteRef?: string
  }
  merge: {
    dir: string
    gitdir?: string
    ours?: string
    theirs: string
    fastForwardOnly?: boolean
    dryRun?: boolean
    noUpdateBranch?: boolean
    message?: string
    author?: { name: string; email: string }
    committer?: { name: string; email: string }
  }
  abortMerge: {
    dir: string
    gitdir?: string
    commit?: string
  }
  setConfig: {
    dir: string
    gitdir?: string
    path: string
    value: string | number | boolean | undefined
    append?: boolean
  }
  addRemote: {
    dir: string
    gitdir?: string
    remote: string
    url: string
    force?: boolean
  }
  deleteRemote: {
    dir: string
    gitdir?: string
    remote: string
  }
  // ── 网络操作 (服务端执行, 服务端注入 http client) ────────────
  clone: {
    dir: string
    gitdir?: string
    url: string
    corsProxy?: string
    ref?: string
    singleBranch?: boolean
    noCheckout?: boolean
    noTags?: boolean
    remote?: string
    depth?: number
    headers?: Record<string, string>
    // token 由服务端从会话中获取，不在此传输
  }
  fetch: {
    dir: string
    gitdir?: string
    url?: string
    remote?: string
    ref?: string
    remoteRef?: string
    depth?: number
    singleBranch?: boolean
    noTags?: boolean
    headers?: Record<string, string>
  }
  push: {
    dir: string
    gitdir?: string
    url?: string
    remote?: string
    ref?: string
    remoteRef?: string
    force?: boolean
    delete?: boolean
    headers?: Record<string, string>
  }
  pull: {
    dir: string
    gitdir?: string
    url?: string
    remote?: string
    ref?: string
    remoteRef?: string
    headers?: Record<string, string>
    author: { name: string; email: string }
  }
  fastForward: {
    dir: string
    gitdir?: string
    ref?: string
    url?: string
    remote?: string
    remoteRef?: string
    headers?: Record<string, string>
  }
}

// ─── 所有可调用方法名 ─────────────────────────────────────────
export type GitMethodName = keyof GitMethodArgs

// ─── 方法返回值类型映射 ───────────────────────────────────────
export interface GitMethodReturns {
  status: GitStatusString
  statusMatrix: StatusMatrix
  log: CommitDescription[]
  listBranches: string[]
  currentBranch: string | void
  listFiles: string[]
  listRemotes: Array<{ remote: string; url: string }>
  listTags: string[]
  getConfig: string | void
  resolveRef: string
  readCommit: { oid: string; commit: CommitDescription; payload: string }
  readBlob: { oid: string; blob: Uint8Array }
  readTree: { oid: string; tree: Array<{ mode: string; path: string; oid: string; type?: string }> }
  isIgnored: boolean
  findRoot: string
  init: void
  add: void
  remove: void
  resetIndex: void
  commit: string
  branch: void
  checkout: void
  deleteBranch: void
  merge: { oid: string; alreadyMerged: boolean; fastForward: boolean; mergeCommit: boolean; tree: string }
  abortMerge: void
  setConfig: void
  addRemote: void
  deleteRemote: void
  clone: void
  fetch: { fetchHead: string | null; fetchHeadDescription: string; headers: Record<string, string> }
  push: { ok: string[] | null; errors: string[] | null; headers: Record<string, string> }
  pull: void
  fastForward: void
}

// ─── RPC 传输层结构 ───────────────────────────────────────────

/** 客户端发送给服务端的 RPC 请求体 */
export interface GitRpcRequest<M extends GitMethodName = GitMethodName> {
  /** 方法名，对应 isomorphic-git 的函数名 */
  method: M
  /** 方法入参 (已去除 fs/http 等由服务端注入的字段) */
  args: GitMethodArgs[M]
  /** 客户端唯一请求 ID，用于幂等性追踪 */
  requestId: string
  /** 可选的进度回调通道 ID (配合 SSE 使用) */
  progressChannelId?: string
}

/** 服务端返回的 RPC 响应体 */
export type GitRpcResponse<M extends GitMethodName = GitMethodName> =
  | {
      ok: true
      data: GitMethodReturns[M]
      requestId: string
      durationMs: number
    }
  | {
      ok: false
      error: {
        code: string
        message: string
        caller?: string
      }
      requestId: string
      durationMs: number
    }

// ─── Progress 事件 (通过 SSE 下行推送) ────────────────────────
export interface GitProgressEvent {
  phase: string
  loaded: number
  total: number
  lengthComputable: boolean
}

/** Git 状态变更 SSE 事件 */
export interface GitStatusChangeEvent {
  /** 事件类型 */
  type: 'status-change'
  /** 发生变更的 git 工作目录路径 */
  dir: string
  /** 事件时间戳 (Unix ms) */
  timestamp: number
  /** 变更来源 */
  source: 'file-watcher' | 'write-operation'
}

export interface GitSseMessage {
  type: "progress" | "message" | "done" | "error" | "status-change"
  channelId: string
  payload: GitProgressEvent | string | GitStatusChangeEvent
}
