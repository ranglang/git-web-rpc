import type { GitMethodName, GitMethodArgs, GitMethodReturns, GitRpcRequest, GitRpcResponse } from './types'

let _id = 0
const genId = () => `rpc-${Date.now().toString(36)}-${(_id++).toString(36)}`

export type GitProxyClient = {
  [M in GitMethodName]: (args: GitMethodArgs[M]) => Promise<GitMethodReturns[M]>
}

export function createGitProxy(endpoint = '/api/git'): GitProxyClient {
  async function call<M extends GitMethodName>(method: M, args: GitMethodArgs[M]): Promise<GitMethodReturns[M]> {
    const req: GitRpcRequest<M> = { method, args, requestId: genId() }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
    const rpc: GitRpcResponse<M> = await res.json()
    if (!rpc.ok) throw new Error(`[${rpc.error.code}] ${rpc.error.message}`)
    return rpc.data
  }

  return new Proxy(Object.create(null), {
    get: (_t, prop: string) => (args: GitMethodArgs[GitMethodName]) => call(prop as GitMethodName, args),
  }) as GitProxyClient
}
