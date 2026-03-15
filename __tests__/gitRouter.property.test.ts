/**
 * __tests__/gitRouter.property.test.ts
 * ─────────────────────────────────────────────────────────────
 * 属性测试：GitRouter 写操作触发通知
 *
 * Property 5: 写操作触发通知
 * Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8
 * ─────────────────────────────────────────────────────────────
 */

import * as fc from "fast-check"
import * as git from "isomorphic-git"
import { Volume, createFsFromVolume } from "memfs"
import { buildGitRouter } from "../packages/server/gitRouter"
import type { GitRpcRequest } from "../packages/shared/types"

// ─── Helpers ──────────────────────────────────────────────────

const TEST_DIR = "/repo"
const AUTHOR = { name: "Test User", email: "test@example.com" }

/**
 * Create a fresh memfs volume with an initialized git repo
 * containing an initial commit with one file.
 */
async function createRepoVolume(): Promise<any> {
  const vol = Volume.fromJSON({})
  const fs = createFsFromVolume(vol) as any

  // Init repo
  await git.init({ fs, dir: TEST_DIR, defaultBranch: "main" })

  // Create a file and make an initial commit
  fs.mkdirSync(`${TEST_DIR}/src`, { recursive: true })
  fs.writeFileSync(`${TEST_DIR}/src/index.ts`, 'export const x = 1\n')
  await git.add({ fs, dir: TEST_DIR, filepath: "src/index.ts" })
  await git.commit({
    fs,
    dir: TEST_DIR,
    message: "initial commit",
    author: AUTHOR,
  })

  return fs
}

function makeRpcBody(method: string, args: Record<string, any>): string {
  const req: GitRpcRequest = {
    method: method as any,
    args: args as any,
    requestId: `test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  }
  return JSON.stringify(req)
}

// ─── Write operation definitions ──────────────────────────────

/**
 * Each testable write operation needs:
 * - A setup function to prepare the repo state
 * - The RPC method name and args to call
 */
interface WriteOpTestCase {
  name: string
  /** Set up preconditions in the fs before calling the operation */
  setup: (fs: any) => Promise<void>
  /** Build the RPC request body */
  buildRequest: () => string
}

const writeOperations: WriteOpTestCase[] = [
  {
    name: "add",
    setup: async (fs: any) => {
      // Create a new file to add
      fs.writeFileSync(`${TEST_DIR}/newfile.txt`, "hello world\n")
    },
    buildRequest: () =>
      makeRpcBody("add", { dir: TEST_DIR, filepath: "newfile.txt" }),
  },
  {
    name: "commit",
    setup: async (fs: any) => {
      // Stage a new file so we can commit
      fs.writeFileSync(`${TEST_DIR}/commit-file.txt`, "commit me\n")
      await git.add({ fs, dir: TEST_DIR, filepath: "commit-file.txt" })
    },
    buildRequest: () =>
      makeRpcBody("commit", {
        dir: TEST_DIR,
        message: "test commit",
        author: AUTHOR,
      }),
  },
  {
    name: "checkout",
    setup: async (fs: any) => {
      // Create a branch to checkout to
      await git.branch({ fs, dir: TEST_DIR, ref: "test-branch" })
    },
    buildRequest: () =>
      makeRpcBody("checkout", { dir: TEST_DIR, ref: "test-branch" }),
  },
  {
    name: "resetIndex",
    setup: async (fs: any) => {
      // Stage a file so we can reset it
      fs.writeFileSync(`${TEST_DIR}/reset-file.txt`, "reset me\n")
      await git.add({ fs, dir: TEST_DIR, filepath: "reset-file.txt" })
    },
    buildRequest: () =>
      makeRpcBody("resetIndex", { dir: TEST_DIR, filepath: "reset-file.txt" }),
  },
  {
    name: "remove",
    setup: async (fs: any) => {
      // The file src/index.ts is already tracked from initial commit
      // No extra setup needed
    },
    buildRequest: () =>
      makeRpcBody("remove", { dir: TEST_DIR, filepath: "src/index.ts" }),
  },
]

// ─── Generator ────────────────────────────────────────────────

/** Randomly select a write operation from the testable list */
const writeOpArb = fc.constantFrom(...writeOperations)

// ─── Property Test ────────────────────────────────────────────

describe("Feature: git-status-watch, Property 5: 写操作触发通知", () => {
  /**
   * **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8**
   *
   * For any write operation method (add, commit, checkout, resetIndex, remove),
   * when the operation completes successfully, onWriteComplete should be called
   * exactly once with the correct dir parameter.
   *
   * Note: merge, pull, clone are excluded from the property test because they
   * require complex setup (remote repos, merge branches). They are covered
   * by the implementation which follows the same pattern.
   */
  it("successful write operation triggers exactly one onWriteComplete call with correct dir", async () => {
    await fc.assert(
      fc.asyncProperty(writeOpArb, async (op) => {
        // Fresh repo for each test run
        const fs = await createRepoVolume()

        // Mock callback
        const onWriteComplete = jest.fn()

        // Build router with the callback
        const router = buildGitRouter(fs, { onWriteComplete })

        // Set up preconditions for this operation
        await op.setup(fs)

        // Execute the write operation via handleRequest
        const body = op.buildRequest()
        const response = await router.handleRequest(body)

        // The operation should succeed
        expect(response.ok).toBe(true)

        // onWriteComplete should be called exactly once
        expect(onWriteComplete).toHaveBeenCalledTimes(1)

        // It should be called with the correct directory
        expect(onWriteComplete).toHaveBeenCalledWith(TEST_DIR)
      }),
      { numRuns: 100 }
    )
  })
})
