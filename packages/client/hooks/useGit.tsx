/**
 * client/hooks/useGit.ts
 * ─────────────────────────────────────────────────────────────
 * React Hook 层：封装 GitProxy，提供响应式 git 状态
 *
 * 设计思路：
 *   - useGit() 返回 git proxy 实例 + 常用预封装状态
 *   - useGitStatus()  → 自动轮询/订阅文件状态
 *   - useGitLog()     → 提交历史
 *   - useGitBranch()  → 当前分支
 *   - useGitStaging() → 暂存区矩阵
 *
 * 所有 hook 内部使用同一个 singleton GitProxy 实例，
 * 避免重复创建连接。
 * ─────────────────────────────────────────────────────────────
 */

import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
  useContext,
  createContext,
  useMemo,
  type ReactNode,
} from "react"
import { createGitProxy, type GitProxyClient, type GitProxyOptions } from "../gitProxy"
import type {
  GitStatusString,
  StatusMatrix,
  CommitDescription,
  GitProgressEvent,
} from "../../shared/types"

// ─── Context ─────────────────────────────────────────────────

interface GitContextValue {
  git: GitProxyClient
  options: GitProxyOptions
}

const GitContext = createContext<GitContextValue | null>(null)

/** Provider：在应用根部注入 git proxy 配置 */
export function GitProvider({
  children,
  options = {},
}: {
  children: ReactNode
  options?: GitProxyOptions
}): JSX.Element {
  // useMemo 保证整个生命周期只创建一次 proxy
  const git = useMemo(() => createGitProxy(options), [])

  // 清理 SSE 通道
  useEffect(() => {
    return () => {
      git._closeAllSseChannels()
    }
  }, [git])

  return (
    <GitContext.Provider value={{ git, options }}>
      {children}
    </GitContext.Provider>
  )
}

/** 获取 git proxy 实例 */
export function useGitProxy(): GitProxyClient {
  const ctx = useContext(GitContext)
  if (!ctx) {
    throw new Error("[useGitProxy] Must be used inside <GitProvider>")
  }
  return ctx.git
}

// ─── 通用 async 数据 hook ─────────────────────────────────────

interface AsyncState<T> {
  data: T | null
  loading: boolean
  error: Error | null
  refresh: () => void
}

function useAsync<T>(
  fetcher: () => Promise<T>,
  deps: React.DependencyList,
  options: { refreshInterval?: number } = {}
): AsyncState<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [version, setVersion] = useState(0)
  const mountedRef = useRef(true)

  const refresh = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    fetcher()
      .then((result) => {
        if (!cancelled && mountedRef.current) {
          setData(result)
          setLoading(false)
        }
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current) {
          setError(err)
          setLoading(false)
        }
      })

    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version])

  // 轮询
  useEffect(() => {
    if (!options.refreshInterval) return
    const id = setInterval(refresh, options.refreshInterval)
    return () => clearInterval(id)
  }, [options.refreshInterval, refresh])

  return { data, loading, error, refresh }
}

// ─── useGitStatus ─────────────────────────────────────────────

/**
 * 获取单个文件的 git 状态
 * @example
 * const { data: status } = useGitStatus({ dir: "/repo", filepath: "src/App.tsx" })
 * // status → "modified" | "unmodified" | "*added" | ...
 */
export function useGitStatus(
  args: { dir: string; filepath: string } | null,
  opts: { refreshInterval?: number } = {}
): AsyncState<GitStatusString> {
  const git = useGitProxy()
  return useAsync(
    () => {
      if (!args) return Promise.resolve(null as any)
      return git.status(args)
    },
    [args?.dir, args?.filepath],
    opts
  )
}

// ─── useGitStatusMatrix ───────────────────────────────────────

/**
 * 获取整个仓库的状态矩阵（用于 Staging 面板）
 * 每行格式: [filename, headStatus, workdirStatus, stageStatus]
 *
 * @example
 * const { data: matrix } = useGitStatusMatrix({ dir: "/repo" })
 */
export function useGitStatusMatrix(
  args: { dir: string; filepaths?: string[] } | null,
  opts: { refreshInterval?: number } = {}
): AsyncState<StatusMatrix> {
  const git = useGitProxy()
  return useAsync(
    () => {
      if (!args) return Promise.resolve(null as any)
      return git.statusMatrix(args)
    },
    [args?.dir, JSON.stringify(args?.filepaths)],
    opts
  )
}

// ─── useGitLog ────────────────────────────────────────────────

/**
 * 获取提交历史
 * @example
 * const { data: commits } = useGitLog({ dir: "/repo", depth: 20 })
 */
export function useGitLog(
  args: { dir: string; ref?: string; depth?: number } | null,
  opts: { refreshInterval?: number } = {}
): AsyncState<CommitDescription[]> {
  const git = useGitProxy()
  return useAsync(
    () => {
      if (!args) return Promise.resolve(null as any)
      return git.log(args)
    },
    [args?.dir, args?.ref, args?.depth],
    opts
  )
}

// ─── useGitBranch ─────────────────────────────────────────────

/**
 * 获取当前分支名
 * @example
 * const { data: branch } = useGitBranch({ dir: "/repo" })
 * // branch → "main"
 */
export function useGitBranch(
  args: { dir: string } | null,
  opts: { refreshInterval?: number } = {}
): AsyncState<string | void> {
  const git = useGitProxy()
  return useAsync(
    () => {
      if (!args) return Promise.resolve(null as any)
      return git.currentBranch(args)
    },
    [args?.dir],
    opts
  )
}

// ─── useGitBranches ───────────────────────────────────────────

export function useGitBranches(
  args: { dir: string; remote?: string } | null
): AsyncState<string[]> {
  const git = useGitProxy()
  return useAsync(
    () => {
      if (!args) return Promise.resolve(null as any)
      return git.listBranches(args)
    },
    [args?.dir, args?.remote]
  )
}

// ─── useGitMutation：通用写操作 hook ──────────────────────────

interface MutationState<TArgs, TData> {
  loading: boolean
  error: Error | null
  data: TData | null
  mutate: (args: TArgs) => Promise<TData>
}

function useMutation<TArgs, TData>(
  mutator: (args: TArgs) => Promise<TData>
): MutationState<TArgs, TData> {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [data, setData] = useState<TData | null>(null)

  const mutate = useCallback(
    async (args: TArgs): Promise<TData> => {
      setLoading(true)
      setError(null)
      try {
        const result = await mutator(args)
        setData(result)
        return result
      } catch (err: any) {
        setError(err)
        throw err
      } finally {
        setLoading(false)
      }
    },
    [mutator]
  )

  return { loading, error, data, mutate }
}

// ─── useGitCommit ─────────────────────────────────────────────

export function useGitCommit() {
  const git = useGitProxy()
  return useMutation((args: {
    dir: string
    message: string
    author: { name: string; email: string }
  }) => git.commit(args))
}

// ─── useGitAdd ────────────────────────────────────────────────

export function useGitAdd() {
  const git = useGitProxy()
  return useMutation((args: { dir: string; filepath: string | string[] }) =>
    git.add(args)
  )
}

// ─── useGitCheckout ───────────────────────────────────────────

export function useGitCheckout() {
  const git = useGitProxy()
  return useMutation((args: { dir: string; ref: string }) =>
    git.checkout(args)
  )
}

// ─── useGitClone（带进度） ────────────────────────────────────

interface CloneState {
  loading: boolean
  error: Error | null
  progress: GitProgressEvent | null
  clone: (args: { dir: string; url: string; depth?: number }) => Promise<void>
}

export function useGitClone(onProgress?: (p: GitProgressEvent) => void): CloneState {
  const git = useGitProxy()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [progress, setProgress] = useState<GitProgressEvent | null>(null)

  // 挂载进度监听
  const ctx = useContext(GitContext)
  const optionsRef = useRef(ctx?.options)
  useEffect(() => {
    optionsRef.current = ctx?.options
  })

  const clone = useCallback(
    async (args: { dir: string; url: string; depth?: number }) => {
      setLoading(true)
      setError(null)
      setProgress(null)
      try {
        await git.clone(args)
      } catch (err: any) {
        setError(err)
        throw err
      } finally {
        setLoading(false)
      }
    },
    [git]
  )

  return { loading, error, progress, clone }
}
