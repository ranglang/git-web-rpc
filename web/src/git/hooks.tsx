import { useState, useEffect, useCallback, useRef, createContext, useContext, useMemo, type ReactNode } from 'react'
import { createGitProxy, type GitProxyClient } from './proxy'
import type { StatusMatrix, CommitDescription, GitStatusString } from './types'
import { useStatusWatch } from './useStatusWatch'

// --- Context ---
const GitCtx = createContext<GitProxyClient | null>(null)

export function GitProvider({ children, endpoint }: { children: ReactNode; endpoint?: string }) {
  const git = useMemo(() => createGitProxy(endpoint), [endpoint])
  return <GitCtx.Provider value={git}>{children}</GitCtx.Provider>
}



function useGit(): GitProxyClient {
  const g = useContext(GitCtx)

  //console
  if (!g) throw new Error('Wrap with <GitProvider>')
  return g
}

// --- Generic async hook ---
interface AsyncState<T> { data: T | null; loading: boolean; error: string | null; refresh: () => void }

function useAsync<T>(fn: () => Promise<T>, deps: unknown[], interval?: number, refreshSignal?: number): AsyncState<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [v, setV] = useState(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const refresh = useCallback(() => setV(n => n + 1), [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fn().then(r => { if (!cancelled && mounted.current) { setData(r); setLoading(false) } })
      .catch(e => { if (!cancelled && mounted.current) { setError(e.message); setLoading(false) } })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, v, refreshSignal])

  useEffect(() => {
    if (!interval) return
    const id = setInterval(refresh, interval)
    return () => clearInterval(id)
  }, [interval, refresh])

  return { data, loading, error, refresh }
}

// --- Mutation hook ---
function useMutation<A, R>(mutator: (a: A) => Promise<R>) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mutate = useCallback(async (args: A) => {
    setLoading(true); setError(null)
    try { const r = await mutator(args); setLoading(false); return r }
    catch (e: unknown) { const msg = e instanceof Error ? e.message : String(e); setError(msg); setLoading(false); throw e }
  }, [mutator])
  return { loading, error, mutate }
}

// --- Specific hooks ---
export function useStatusMatrix(dir: string | null, interval?: number): AsyncState<StatusMatrix> {
  const git = useGit()
  const { version, mode } = useStatusWatch(dir)
  const effectiveInterval = mode === 'sse' ? undefined : interval
  return useAsync(() => dir ? git.statusMatrix({ dir }) : Promise.resolve([] as StatusMatrix), [dir], effectiveInterval, version)
}

export function useGitLog(dir: string | null, depth = 10): AsyncState<CommitDescription[]> {
  const git = useGit()
  const { version, mode } = useStatusWatch(dir)
  return useAsync(() => dir ? git.log({ dir, depth }) : Promise.resolve([]), [dir, depth], undefined, version)
}

export function useBranch(dir: string | null): AsyncState<string | void> {
  const git = useGit()
  const { version, mode } = useStatusWatch(dir)
  return useAsync(() => dir ? git.currentBranch({ dir }) : Promise.resolve(undefined), [dir], undefined, version)
}

export function useBranches(dir: string | null): AsyncState<string[]> {
  const git = useGit()
  return useAsync(() => dir ? git.listBranches({ dir }) : Promise.resolve([]), [dir])
}

export function useListFiles(dir: string | null): AsyncState<string[]> {
  const git = useGit()
  return useAsync(() => dir ? git.listFiles({ dir }) : Promise.resolve([]), [dir])
}

export function useGitStatus(dir: string | null, filepath: string | null): AsyncState<GitStatusString> {
  const git = useGit()
  const { version, mode } = useStatusWatch(dir)
  return useAsync(() => (dir && filepath) ? git.status({ dir, filepath }) : Promise.resolve('absent' as GitStatusString), [dir, filepath], undefined, version)
}

export function useGitInit() {
  const git = useGit()
  return useMutation((args: { dir: string; defaultBranch?: string }) => git.init(args))
}

export function useGitAdd() {
  const git = useGit()
  return useMutation((args: { dir: string; filepath: string | string[] }) => git.add(args))
}

export function useGitCommit() {
  const git = useGit()
  return useMutation((args: { dir: string; message: string; author: { name: string; email: string } }) => git.commit(args))
}

export function useGitCheckout() {
  const git = useGit()
  return useMutation((args: { dir: string; ref: string }) => git.checkout(args))
}

export function useGitClone() {
  const git = useGit()
  return useMutation((args: { dir: string; url: string; depth?: number }) => git.clone(args))
}

export function useGitBranch() {
  const git = useGit()
  return useMutation((args: { dir: string; ref: string }) => git.branch(args))
}

export function useGitResetIndex() {
  const git = useGit()
  return useMutation((args: { dir: string; filepath: string }) => git.resetIndex(args))
}
