// Shared types for Git Web RPC (subset needed by client)

export type GitStatusString =
  | "ignored" | "unmodified" | "*modified" | "*deleted" | "*added"
  | "absent" | "modified" | "deleted" | "added"
  | "*unmodified" | "*absent" | "*undeleted" | "*undeletemodified"

export type StatusRow = [string, 0 | 1, 0 | 1 | 2, 0 | 1 | 2 | 3]
export type StatusMatrix = StatusRow[]

export interface CommitAuthor {
  name: string
  email: string
  timestamp: number
  timezoneOffset: number
}

export interface CommitDescription {
  oid: string
  commit: {
    message: string
    tree: string
    parent: string[]
    author: CommitAuthor
    committer: CommitAuthor
  }
  payload: string
}

export interface GitMethodArgs {
  status: { dir: string; filepath: string }
  statusMatrix: { dir: string; filepaths?: string[] }
  log: { dir: string; ref?: string; depth?: number }
  listBranches: { dir: string; remote?: string }
  currentBranch: { dir: string }
  listFiles: { dir: string; ref?: string }
  init: { dir: string; defaultBranch?: string }
  add: { dir: string; filepath: string | string[] }
  remove: { dir: string; filepath: string }
  commit: { dir: string; message: string; author: { name: string; email: string } }
  checkout: { dir: string; ref?: string; filepaths?: string[] }
  branch: { dir: string; ref: string }
  deleteBranch: { dir: string; ref: string }
  clone: { dir: string; url: string; depth?: number; singleBranch?: boolean }
  resetIndex: { dir: string; filepath: string; ref?: string }
}

export interface GitMethodReturns {
  status: GitStatusString
  statusMatrix: StatusMatrix
  log: CommitDescription[]
  listBranches: string[]
  currentBranch: string | void
  listFiles: string[]
  init: void
  add: void
  remove: void
  commit: string
  checkout: void
  branch: void
  deleteBranch: void
  clone: void
  resetIndex: void
}

export type GitMethodName = keyof GitMethodArgs

export interface GitRpcRequest<M extends GitMethodName = GitMethodName> {
  method: M
  args: GitMethodArgs[M]
  requestId: string
}

export type GitRpcResponse<M extends GitMethodName = GitMethodName> =
  | { ok: true; data: GitMethodReturns[M]; requestId: string; durationMs: number }
  | { ok: false; error: { code: string; message: string }; requestId: string; durationMs: number }
