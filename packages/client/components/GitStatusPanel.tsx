/**
 * client/components/GitStatusPanel.tsx
 * ─────────────────────────────────────────────────────────────
 * Git 状态面板 React 组件
 *
 * 展示：
 *   - 当前分支
 *   - 暂存区文件列表（staged / modified / deleted）
 *   - 提交操作
 *   - 快速 add / reset 操作
 *
 * 组件完全通过 useGit hooks 与服务端通信，
 * 不直接接触任何 HTTP / git 细节。
 * ─────────────────────────────────────────────────────────────
 */

import React, { useState, useCallback } from "react"
import {
  useGitBranch,
  useGitBranches,
  useGitStatusMatrix,
  useGitLog,
  useGitCommit,
  useGitAdd,
  useGitCheckout,
  useGitClone,
} from "../hooks/useGit"
import type { StatusMatrix } from "../../shared/types"

// ─── StatusMatrix 解析辅助函数 ────────────────────────────────
// 完全参照 next-editor 的 parseStatusMatrix.ts 实现

const FILE = 0, HEAD = 1, WORKDIR = 2, STAGE = 3

function getStagedFiles(matrix: StatusMatrix): string[] {
  return matrix.filter(r => r[STAGE] >= 2).map(r => r[FILE])
}

function getModifiedFiles(matrix: StatusMatrix): string[] {
  return matrix.filter(r => r[HEAD] !== r[WORKDIR] && r[STAGE] < 2).map(r => r[FILE])
}

function getDeletedFiles(matrix: StatusMatrix): string[] {
  return matrix.filter(r => r[WORKDIR] === 0 && r[STAGE] !== 0).map(r => r[FILE])
}

function getUntrackedFiles(matrix: StatusMatrix): string[] {
  return matrix.filter(r => r[HEAD] === 0 && r[WORKDIR] === 2 && r[STAGE] === 0).map(r => r[FILE])
}

// ─── 子组件：文件列表项 ───────────────────────────────────────

interface FileItemProps {
  filepath: string
  badge: string
  badgeColor: string
  action?: { label: string; onClick: () => void }
}

function FileItem({ filepath, badge, badgeColor, action }: FileItemProps) {
  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "4px 8px", borderRadius: 4,
      backgroundColor: "rgba(255,255,255,0.03)",
      marginBottom: 2,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{
          fontSize: 10, fontWeight: 700, padding: "1px 5px",
          borderRadius: 3, backgroundColor: badgeColor, color: "#fff",
          letterSpacing: 0.5,
        }}>
          {badge}
        </span>
        <span style={{ fontSize: 13, color: "#ccc", fontFamily: "monospace" }}>
          {filepath}
        </span>
      </div>
      {action && (
        <button
          onClick={action.onClick}
          style={{
            fontSize: 11, padding: "2px 8px", cursor: "pointer",
            border: "1px solid #555", borderRadius: 3,
            background: "transparent", color: "#aaa",
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}

// ─── 主组件：GitStatusPanel ───────────────────────────────────

interface GitStatusPanelProps {
  /** 仓库根目录，对应 isomorphic-git 的 dir 参数 */
  dir: string
  /** 作者信息（commit 用） */
  author?: { name: string; email: string }
  /** 自动刷新间隔 ms，默认不自动刷新 */
  refreshInterval?: number
}

export function GitStatusPanel({
  dir,
  author = { name: "Anonymous", email: "anon@example.com" },
  refreshInterval,
}: GitStatusPanelProps) {
  const [commitMsg, setCommitMsg] = useState("")
  const [activeTab, setActiveTab] = useState<"staging" | "log" | "branches">("staging")

  // ── 数据获取 ──────────────────────────────────────────────
  const {
    data: matrix,
    loading: matrixLoading,
    error: matrixError,
    refresh: refreshMatrix,
  } = useGitStatusMatrix({ dir }, { refreshInterval })

  const {
    data: branch,
    loading: branchLoading,
    refresh: refreshBranch,
  } = useGitBranch({ dir }, { refreshInterval })

  const {
    data: branches,
  } = useGitBranches({ dir })

  const {
    data: logs,
    loading: logsLoading,
  } = useGitLog({ dir, depth: 30 }, { refreshInterval })

  // ── 写操作 Mutations ──────────────────────────────────────
  const { mutate: add, loading: addLoading } = useGitAdd()
  const { mutate: commit, loading: commitLoading } = useGitCommit()
  const { mutate: checkout, loading: checkoutLoading } = useGitCheckout()

  // ── 操作回调 ──────────────────────────────────────────────

  const handleAdd = useCallback(async (filepath: string) => {
    await add({ dir, filepath })
    refreshMatrix()
  }, [dir, add, refreshMatrix])

  const handleCommit = useCallback(async () => {
    if (!commitMsg.trim()) return
    await commit({ dir, message: commitMsg.trim(), author })
    setCommitMsg("")
    refreshMatrix()
    refreshBranch()
  }, [dir, commitMsg, author, commit, refreshMatrix, refreshBranch])

  const handleCheckout = useCallback(async (ref: string) => {
    await checkout({ dir, ref })
    refreshMatrix()
    refreshBranch()
  }, [dir, checkout, refreshMatrix, refreshBranch])

  // ── 渲染 ──────────────────────────────────────────────────

  const staged = matrix ? getStagedFiles(matrix) : []
  const modified = matrix ? getModifiedFiles(matrix) : []
  const deleted = matrix ? getDeletedFiles(matrix) : []
  const untracked = matrix ? getUntrackedFiles(matrix) : []
  const canCommit = staged.length > 0 || deleted.length > 0

  return (
    <div style={{
      width: 320, fontFamily: "system-ui, sans-serif",
      backgroundColor: "#1e1e1e", color: "#d4d4d4",
      border: "1px solid #333", borderRadius: 8,
      overflow: "hidden",
    }}>
      {/* ── Header ── */}
      <div style={{
        padding: "10px 14px", backgroundColor: "#252526",
        borderBottom: "1px solid #333",
        display: "flex", alignItems: "center", justifyContent: "space-between",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>SOURCE CONTROL</span>
        </div>
        {/* 当前分支 */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: "#569cd6" }}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path d="M5 3.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm0 2.122a2.25 2.25 0 10-1.5 0v.878A2.25 2.25 0 005.75 8.5h1.5v2.128a2.251 2.251 0 101.5 0V8.5h1.5a2.25 2.25 0 002.25-2.25v-.878a2.25 2.25 0 10-1.5 0v.878a.75.75 0 01-.75.75h-4.5A.75.75 0 015 6.25v-.878zm3.75 7.378a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm3-8.75a.75.75 0 11-1.5 0 .75.75 0 011.5 0z" />
          </svg>
          <span>{branchLoading ? "..." : (branch ?? "HEAD detached")}</span>
        </div>
      </div>

      {/* ── Tabs ── */}
      <div style={{ display: "flex", borderBottom: "1px solid #333" }}>
        {(["staging", "log", "branches"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              flex: 1, padding: "6px 0", fontSize: 11,
              border: "none", cursor: "pointer",
              backgroundColor: activeTab === tab ? "#1e1e1e" : "#252526",
              color: activeTab === tab ? "#fff" : "#888",
              borderBottom: activeTab === tab ? "2px solid #569cd6" : "2px solid transparent",
              textTransform: "uppercase", letterSpacing: 0.5,
            }}
          >
            {tab}
          </button>
        ))}
      </div>

      <div style={{ padding: 12, maxHeight: 480, overflowY: "auto" }}>

        {/* ── Staging Tab ── */}
        {activeTab === "staging" && (
          <div>
            {matrixLoading && (
              <div style={{ color: "#888", fontSize: 12, padding: "8px 0" }}>
                Refreshing status...
              </div>
            )}
            {matrixError && (
              <div style={{ color: "#f48771", fontSize: 12 }}>
                Error: {matrixError.message}
              </div>
            )}

            {/* 提交框 */}
            {canCommit && (
              <div style={{ marginBottom: 12 }}>
                <textarea
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  placeholder="Commit message..."
                  rows={2}
                  style={{
                    width: "100%", boxSizing: "border-box",
                    background: "#2d2d2d", border: "1px solid #555",
                    color: "#d4d4d4", borderRadius: 4, padding: "6px 8px",
                    fontSize: 12, resize: "none", outline: "none",
                  }}
                />
                <button
                  onClick={handleCommit}
                  disabled={!commitMsg.trim() || commitLoading}
                  style={{
                    marginTop: 4, width: "100%", padding: "6px 0",
                    backgroundColor: commitMsg.trim() ? "#0e639c" : "#333",
                    color: "#fff", border: "none", borderRadius: 4,
                    cursor: commitMsg.trim() ? "pointer" : "not-allowed",
                    fontSize: 12, fontWeight: 600,
                  }}
                >
                  {commitLoading ? "Committing..." : `✓ Commit (${staged.length + deleted.length} files)`}
                </button>
              </div>
            )}

            {/* Staged */}
            {staged.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 10, color: "#888", marginBottom: 4, letterSpacing: 0.8 }}>
                  STAGED CHANGES ({staged.length})
                </div>
                {staged.map(f => (
                  <FileItem key={f} filepath={f} badge="S" badgeColor="#4CAF50" />
                ))}
              </div>
            )}

            {/* Modified (unstaged) */}
            {modified.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 10, color: "#888", marginBottom: 4, letterSpacing: 0.8 }}>
                  CHANGES ({modified.length})
                </div>
                {modified.map(f => (
                  <FileItem
                    key={f} filepath={f} badge="M" badgeColor="#E9A535"
                    action={{ label: "Stage", onClick: () => handleAdd(f) }}
                  />
                ))}
              </div>
            )}

            {/* Deleted */}
            {deleted.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 10, color: "#888", marginBottom: 4, letterSpacing: 0.8 }}>
                  DELETED ({deleted.length})
                </div>
                {deleted.map(f => (
                  <FileItem
                    key={f} filepath={f} badge="D" badgeColor="#f48771"
                    action={{ label: "Stage Remove", onClick: () => handleAdd(f) }}
                  />
                ))}
              </div>
            )}

            {/* Untracked */}
            {untracked.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 10, color: "#888", marginBottom: 4, letterSpacing: 0.8 }}>
                  UNTRACKED ({untracked.length})
                </div>
                {untracked.map(f => (
                  <FileItem
                    key={f} filepath={f} badge="U" badgeColor="#73c6f5"
                    action={{ label: "Track", onClick: () => handleAdd(f) }}
                  />
                ))}
              </div>
            )}

            {matrix && staged.length === 0 && modified.length === 0 &&
              deleted.length === 0 && untracked.length === 0 && (
              <div style={{ color: "#888", fontSize: 12, textAlign: "center", padding: "20px 0" }}>
                ✓ No changes
              </div>
            )}

            <button
              onClick={refreshMatrix}
              disabled={matrixLoading}
              style={{
                marginTop: 8, width: "100%", padding: "4px 0",
                background: "transparent", border: "1px solid #444",
                color: "#888", borderRadius: 4, fontSize: 11, cursor: "pointer",
              }}
            >
              ↺ Refresh
            </button>
          </div>
        )}

        {/* ── Log Tab ── */}
        {activeTab === "log" && (
          <div>
            {logsLoading && <div style={{ color: "#888", fontSize: 12 }}>Loading commits...</div>}
            {logs?.map(commit => (
              <div key={commit.oid} style={{
                padding: "6px 0", borderBottom: "1px solid #2d2d2d",
              }}>
                <div style={{ fontSize: 11, color: "#569cd6", fontFamily: "monospace" }}>
                  {commit.oid.slice(0, 7)}
                </div>
                <div style={{ fontSize: 12, color: "#d4d4d4", marginTop: 2 }}>
                  {commit.message.split("\n")[0]}
                </div>
                <div style={{ fontSize: 10, color: "#666", marginTop: 2 }}>
                  {commit.author.name} · {new Date(commit.author.timestamp * 1000).toLocaleDateString()}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Branches Tab ── */}
        {activeTab === "branches" && (
          <div>
            {branches?.map(b => (
              <div
                key={b}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between",
                  padding: "5px 6px", borderRadius: 3,
                  backgroundColor: b === branch ? "rgba(86,156,214,0.15)" : "transparent",
                  marginBottom: 1,
                }}
              >
                <span style={{
                  fontSize: 12,
                  color: b === branch ? "#569cd6" : "#ccc",
                  fontWeight: b === branch ? 600 : 400,
                }}>
                  {b === branch ? "● " : "○ "}{b}
                </span>
                {b !== branch && (
                  <button
                    onClick={() => handleCheckout(b)}
                    disabled={checkoutLoading}
                    style={{
                      fontSize: 10, padding: "1px 6px",
                      border: "1px solid #555", borderRadius: 3,
                      background: "transparent", color: "#aaa", cursor: "pointer",
                    }}
                  >
                    switch
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

      </div>
    </div>
  )
}

// ─── GitCloneDialog 组件 ──────────────────────────────────────

interface GitCloneDialogProps {
  onSuccess?: (dir: string) => void
}

export function GitCloneDialog({ onSuccess }: GitCloneDialogProps) {
  const [url, setUrl] = useState("")
  const [dir, setDir] = useState("/repos/myrepo")
  const { loading, error, progress, clone } = useGitClone()

  const handleClone = async () => {
    if (!url || !dir) return
    await clone({ dir, url, depth: 1 })
    onSuccess?.(dir)
  }

  return (
    <div style={{
      padding: 16, backgroundColor: "#252526",
      border: "1px solid #333", borderRadius: 8, width: 360,
    }}>
      <h3 style={{ margin: "0 0 12px", fontSize: 14, color: "#d4d4d4" }}>Clone Repository</h3>

      <input
        value={url}
        onChange={e => setUrl(e.target.value)}
        placeholder="https://github.com/user/repo.git"
        style={{
          width: "100%", boxSizing: "border-box",
          background: "#1e1e1e", border: "1px solid #555",
          color: "#d4d4d4", borderRadius: 4, padding: "6px 8px",
          fontSize: 12, marginBottom: 8, outline: "none",
        }}
      />
      <input
        value={dir}
        onChange={e => setDir(e.target.value)}
        placeholder="/repos/myrepo"
        style={{
          width: "100%", boxSizing: "border-box",
          background: "#1e1e1e", border: "1px solid #555",
          color: "#d4d4d4", borderRadius: 4, padding: "6px 8px",
          fontSize: 12, marginBottom: 12, outline: "none",
        }}
      />

      {/* 进度条 */}
      {progress && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 11, color: "#888", marginBottom: 4 }}>
            {progress.phase} ({progress.loaded}/{progress.total})
          </div>
          <div style={{ background: "#333", borderRadius: 2, height: 4 }}>
            <div style={{
              width: progress.total > 0 ? `${(progress.loaded / progress.total) * 100}%` : "0%",
              height: "100%", background: "#569cd6", borderRadius: 2,
              transition: "width 0.2s",
            }} />
          </div>
        </div>
      )}

      {error && (
        <div style={{ color: "#f48771", fontSize: 12, marginBottom: 8 }}>
          {error.message}
        </div>
      )}

      <button
        onClick={handleClone}
        disabled={loading || !url || !dir}
        style={{
          width: "100%", padding: "8px 0",
          backgroundColor: !loading && url && dir ? "#0e639c" : "#333",
          color: "#fff", border: "none", borderRadius: 4,
          cursor: !loading && url && dir ? "pointer" : "not-allowed",
          fontSize: 13, fontWeight: 600,
        }}
      >
        {loading ? `Cloning... ${progress?.phase ?? ""}` : "Clone"}
      </button>
    </div>
  )
}
