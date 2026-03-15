import { useState, useCallback, useEffect, type JSX } from 'react'
import {
  GitProvider,
  useGitInit, useGitAdd, useGitCommit, useGitClone,
  useStatusMatrix, useGitLog, useBranch, useBranches, useListFiles,
  useGitCheckout, useGitBranch, useGitResetIndex,
} from './git/hooks'
import type { StatusMatrix, CommitDescription } from './git/types'
import './App.css'

const DIR = '/Users/rang/codespace/git-web-rpc'

// --- Status matrix helpers ---
const FILE = 0, HEAD = 1, WORKDIR = 2, STAGE = 3
const staged = (m: StatusMatrix) => m.filter(r => r[STAGE] >= 2).map(r => r[FILE])
const modified = (m: StatusMatrix) => m.filter(r => r[HEAD] !== r[WORKDIR] && r[STAGE] < 2).map(r => r[FILE])
const untracked = (m: StatusMatrix) => m.filter(r => r[HEAD] === 0 && r[WORKDIR] === 2 && r[STAGE] === 0).map(r => r[FILE])

function GitApp() {
  const [dir, setDir] = useState(DIR)
  const [initialized, setInitialized] = useState(true)

  // Queries
  const matrix = useStatusMatrix(initialized ? dir : null, 3000)
  const log = useGitLog(initialized ? dir : null, 20)
  const branch = useBranch(initialized ? dir : null)
  const branches = useBranches(initialized ? dir : null)
  const files = useListFiles(initialized ? dir : null)

  // Mutations
  const init = useGitInit()
  const add = useGitAdd()
  const commit = useGitCommit()
  const clone = useGitClone()
  const checkout = useGitCheckout()
  const createBranch = useGitBranch()
  const resetIndex = useGitResetIndex()

  // State for forms
  const [commitMsg, setCommitMsg] = useState('')
  const [authorName, setAuthorName] = useState('Dev')
  const [authorEmail, setAuthorEmail] = useState('dev@example.com')
  const [cloneUrl, setCloneUrl] = useState('')
  const [newBranchName, setNewBranchName] = useState('')
  const [activeTab, setActiveTab] = useState<'status' | 'log' | 'files' | 'clone'>('status')

  const refreshAll = useCallback(() => {
    matrix.refresh(); log.refresh(); branch.refresh(); branches.refresh(); files.refresh()
  }, [matrix, log, branch, branches, files])

  const handleInit = async () => {
    try {
      await init.mutate({ dir })
      setInitialized(true)
      refreshAll()
    } catch { /* error shown in UI */ }
  }

  const handleClone = async () => {
    if (!cloneUrl) return
    try {
      await clone.mutate({ dir, url: cloneUrl, depth: 10 })
      setInitialized(true)
      refreshAll()
    } catch { /* error shown in UI */ }
  }

  const handleAdd = async (filepath: string) => {
    await add.mutate({ dir, filepath })
    matrix.refresh()
  }

  const handleResetIndex = async (filepath: string) => {
    await resetIndex.mutate({ dir, filepath })
    matrix.refresh()
  }

  const handleCommit = async () => {
    if (!commitMsg) return
    try {
      await commit.mutate({ dir, message: commitMsg, author: { name: authorName, email: authorEmail } })
      setCommitMsg('')
      refreshAll()
    } catch { /* error shown in UI */ }
  }

  const handleCheckout = async (ref: string) => {
    await checkout.mutate({ dir, ref })
    refreshAll()
  }

  const handleCreateBranch = async () => {
    if (!newBranchName) return
    await createBranch.mutate({ dir, ref: newBranchName })
    setNewBranchName('')
    branches.refresh()
  }

  return (
    <div className="app">
      <header className="header">
        <h1>🔀 Git Web RPC</h1>
        <div className="header-info">
          {branch.data ? <span className="branch-badge">⎇ {String(branch.data)}</span> : null}
          <span className="dir-badge">{dir}</span>
        </div>
      </header>

      {!initialized ? (
        <InitPanel
          dir={dir} setDir={setDir}
          onInit={handleInit} initLoading={init.loading} initError={init.error}
          cloneUrl={cloneUrl} setCloneUrl={setCloneUrl}
          onClone={handleClone} cloneLoading={clone.loading} cloneError={clone.error}
        />
      ) : (
        <>
          <nav className="tabs">
            {(['status', 'log', 'files', 'clone'] as const).map(t => (
              <button key={t} className={`tab ${activeTab === t ? 'active' : ''}`} onClick={() => setActiveTab(t)}>
                {t === 'status' ? '📋 Status' : t === 'log' ? '📜 Log' : t === 'files' ? '📁 Files' : '📦 Clone'}
              </button>
            ))}
          </nav>

          {activeTab === 'status' && (
            <StatusPanel
              matrix={matrix.data} loading={matrix.loading} error={matrix.error}
              onAdd={handleAdd} onReset={handleResetIndex} onRefresh={matrix.refresh}
              commitMsg={commitMsg} setCommitMsg={setCommitMsg}
              authorName={authorName} setAuthorName={setAuthorName}
              authorEmail={authorEmail} setAuthorEmail={setAuthorEmail}
              onCommit={handleCommit} commitLoading={commit.loading} commitError={commit.error}
              branches={branches.data ?? []} currentBranch={branch.data ?? ''}
              onCheckout={handleCheckout}
              newBranchName={newBranchName} setNewBranchName={setNewBranchName}
              onCreateBranch={handleCreateBranch}
              dir={dir}
            />
          )}
          {activeTab === 'log' && <LogPanel commits={log.data} loading={log.loading} error={log.error} onRefresh={log.refresh} dir={dir} />}
          {activeTab === 'files' && <FilesPanel files={files.data} loading={files.loading} error={files.error} onRefresh={files.refresh} />}
          {activeTab === 'clone' && (
            <ClonePanel
              cloneUrl={cloneUrl} setCloneUrl={setCloneUrl}
              dir={dir} setDir={setDir}
              onClone={handleClone} loading={clone.loading} error={clone.error}
            />
          )}
        </>
      )}
    </div>
  )
}

// --- Init Panel ---
function InitPanel({ dir, setDir, onInit, initLoading, initError, cloneUrl, setCloneUrl, onClone, cloneLoading, cloneError }: {
  dir: string; setDir: (s: string) => void
  onInit: () => void; initLoading: boolean; initError: string | null
  cloneUrl: string; setCloneUrl: (s: string) => void
  onClone: () => void; cloneLoading: boolean; cloneError: string | null
}) {
  return (
    <div className="panel init-panel">
      <h2>Get Started</h2>
      <div className="form-group">
        <label>Directory</label>
        <input value={dir} onChange={e => setDir(e.target.value)} placeholder="/repo" />
      </div>
      <div className="init-actions">
        <div className="card">
          <h3>Initialize New Repo</h3>
          <button onClick={onInit} disabled={initLoading} className="btn primary">
            {initLoading ? 'Initializing...' : '🆕 git init'}
          </button>
          {initError && <p className="error">{initError}</p>}
        </div>
        <div className="card">
          <h3>Clone Existing Repo</h3>
          <input value={cloneUrl} onChange={e => setCloneUrl(e.target.value)} placeholder="https://github.com/user/repo.git" />
          <button onClick={onClone} disabled={cloneLoading || !cloneUrl} className="btn primary">
            {cloneLoading ? 'Cloning...' : '📦 git clone'}
          </button>
          {cloneError && <p className="error">{cloneError}</p>}
        </div>
      </div>
    </div>
  )
}

// --- Status Panel ---
function StatusPanel({ matrix, loading, error, onAdd, onReset, onRefresh,
  commitMsg, setCommitMsg, authorName, setAuthorName, authorEmail, setAuthorEmail,
  onCommit, commitLoading, commitError,
  branches, currentBranch, onCheckout, newBranchName, setNewBranchName, onCreateBranch, dir,
}: {
  matrix: StatusMatrix | null; loading: boolean; error: string | null
  onAdd: (f: string) => void; onReset: (f: string) => void; onRefresh: () => void
  commitMsg: string; setCommitMsg: (s: string) => void
  authorName: string; setAuthorName: (s: string) => void
  authorEmail: string; setAuthorEmail: (s: string) => void
  onCommit: () => void; commitLoading: boolean; commitError: string | null
  branches: string[]; currentBranch: string
  onCheckout: (ref: string) => void
  newBranchName: string; setNewBranchName: (s: string) => void
  onCreateBranch: () => void
  dir: string
}) {
  const stagedFiles = matrix ? staged(matrix) : []
  const modifiedFiles = matrix ? modified(matrix) : []
  const untrackedFiles = matrix ? untracked(matrix) : []

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Working Tree</h2>
        <button onClick={onRefresh} className="btn small">🔄 Refresh</button>
      </div>

      {loading && !matrix && <p className="muted">Loading...</p>}
      {error && <p className="error">{error}</p>}

      {/* Branches */}
      <div className="section">
        <h3>Branches</h3>
        <div className="branch-list">
          {branches.map(b => (
            <button key={b} className={`branch-item ${b === currentBranch ? 'current' : ''}`}
              onClick={() => b !== currentBranch && onCheckout(b)}>
              {b === currentBranch ? '● ' : '○ '}{b}
            </button>
          ))}
        </div>
        <div className="inline-form">
          <input value={newBranchName} onChange={e => setNewBranchName(e.target.value)} placeholder="new-branch" />
          <button onClick={onCreateBranch} disabled={!newBranchName} className="btn small">+ Branch</button>
        </div>
      </div>

      {/* Staged */}
      <FileSection title="Staged" files={stagedFiles} badge="S" color="#2ea043"
        action={{ label: 'Unstage', onClick: onReset }} dir={dir} />

      {/* Modified */}
      <FileSection title="Modified" files={modifiedFiles} badge="M" color="#d29922"
        action={{ label: 'Stage', onClick: onAdd }} dir={dir} />

      {/* Untracked */}
      <FileSection title="Untracked" files={untrackedFiles} badge="U" color="#8b949e"
        action={{ label: 'Stage', onClick: onAdd }} dir={dir} />

      {/* Commit form */}
      {stagedFiles.length > 0 && (
        <div className="section commit-section">
          <h3>Commit</h3>
          <div className="inline-form">
            <input value={authorName} onChange={e => setAuthorName(e.target.value)} placeholder="Name" style={{ width: 120 }} />
            <input value={authorEmail} onChange={e => setAuthorEmail(e.target.value)} placeholder="Email" style={{ width: 180 }} />
          </div>
          <div className="inline-form">
            <input value={commitMsg} onChange={e => setCommitMsg(e.target.value)} placeholder="Commit message..."
              onKeyDown={e => e.key === 'Enter' && onCommit()} style={{ flex: 1 }} />
            <button onClick={onCommit} disabled={commitLoading || !commitMsg} className="btn primary">
              {commitLoading ? '...' : '✓ Commit'}
            </button>
          </div>
          {commitError && <p className="error">{commitError}</p>}
        </div>
      )}
    </div>
  )
}

// --- Working tree diff viewer ---
function WorkingDiffView({ dir, filepath }: { dir: string; filepath: string }) {
  const [diff, setDiff] = useState<FileDiff | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    setError(null)
    fetch('/api/git/working-diff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, filepath }),
    })
      .then(r => r.json())
      .then(res => {
        if (res.ok) setDiff(res.data)
        else setError(res.error)
        setLoading(false)
      })
      .catch(e => { setError(e.message); setLoading(false) })
  }, [dir, filepath])

  if (loading) return <div className="diff-panel"><p className="muted">Loading diff...</p></div>
  if (error) return <div className="diff-panel"><p className="error">{error}</p></div>
  if (!diff) return null

  const oldLines = (diff.oldContent ?? '').split('\n')
  const newLines = (diff.newContent ?? '').split('\n')

  // New file (untracked or added)
  if (!diff.oldContent) {
    return (
      <div className="diff-panel">
        <pre className="diff-content">
          {newLines.map((line, i) => (
            <div key={i} className="diff-line diff-add">
              <span className="diff-ln">{i + 1}</span>
              <span className="diff-sign">+</span>
              <span>{line}</span>
            </div>
          ))}
        </pre>
      </div>
    )
  }

  // Deleted file
  if (!diff.newContent) {
    return (
      <div className="diff-panel">
        <pre className="diff-content">
          {oldLines.map((line, i) => (
            <div key={i} className="diff-line diff-del">
              <span className="diff-ln">{i + 1}</span>
              <span className="diff-sign">-</span>
              <span>{line}</span>
            </div>
          ))}
        </pre>
      </div>
    )
  }

  // Modified
  return (
    <div className="diff-panel">
      <pre className="diff-content">
        {renderSimpleDiff(oldLines, newLines)}
      </pre>
    </div>
  )
}

// --- File Section (clickable for diff) ---
function FileSection({ title, files, badge, color, action, dir }: {
  title: string; files: string[]; badge: string; color: string
  action: { label: string; onClick: (f: string) => void }
  dir: string
}) {
  const [expandedFile, setExpandedFile] = useState<string | null>(null)

  if (files.length === 0) return null
  return (
    <div className="section">
      <h3>{title} ({files.length})</h3>
      <div className="file-list">
        {files.map(f => (
          <div key={f}>
            <div className="file-item clickable" onClick={() => setExpandedFile(expandedFile === f ? null : f)}>
              <span className="file-badge" style={{ backgroundColor: color }}>{badge}</span>
              <span className="file-name">{f}</span>
              <span className="expand-hint">{expandedFile === f ? '▼' : '▶'}</span>
              <button onClick={e => { e.stopPropagation(); action.onClick(f) }} className="btn tiny">{action.label}</button>
            </div>
            {expandedFile === f && <WorkingDiffView dir={dir} filepath={f} />}
          </div>
        ))}
      </div>
    </div>
  )
}

// --- Commit file change types ---
interface FileChange {
  filepath: string
  type: "added" | "modified" | "deleted"
  skipped: boolean
}

interface FileDiff {
  oldContent: string | null
  newContent: string | null
}

// --- Log Panel with expandable file changes ---
function LogPanel({ commits, loading, error, onRefresh, dir }: {
  commits: CommitDescription[] | null; loading: boolean; error: string | null; onRefresh: () => void; dir: string
}) {
  const [expandedOid, setExpandedOid] = useState<string | null>(null)

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Commit History</h2>
        <button onClick={onRefresh} className="btn small">🔄</button>
      </div>
      {loading && !commits && <p className="muted">Loading...</p>}
      {error && <p className="error">{error}</p>}
      {commits && commits.length === 0 && <p className="muted">No commits yet</p>}
      <div className="commit-list">
        {commits?.map(c => (
          <div key={c.oid}>
            <div
              className={`commit-item clickable ${expandedOid === c.oid ? 'expanded' : ''}`}
              onClick={() => setExpandedOid(expandedOid === c.oid ? null : c.oid)}
            >
              <div className="commit-oid">{c.oid.slice(0, 7)}</div>
              <div className="commit-msg">
                {expandedOid === c.oid ? '▼' : '▶'} {c.commit.message.trim()}
              </div>
              <div className="commit-meta">
                {c.commit.author.name} · {new Date(c.commit.author.timestamp * 1000).toLocaleString()}
              </div>
            </div>
            {expandedOid === c.oid && <CommitFileChanges dir={dir} oid={c.oid} />}
          </div>
        ))}
      </div>
    </div>
  )
}

// --- File changes for a single commit ---
function CommitFileChanges({ dir, oid }: { dir: string; oid: string }) {
  const [changes, setChanges] = useState<FileChange[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expandedFile, setExpandedFile] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    setError(null)
    fetch('/api/git/commit-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, oid }),
    })
      .then(r => r.json())
      .then(res => {
        if (res.ok) setChanges(res.data)
        else setError(res.error)
        setLoading(false)
      })
      .catch(e => { setError(e.message); setLoading(false) })
  }, [dir, oid])

  if (loading) return <div className="changes-panel"><p className="muted">Loading file changes...</p></div>
  if (error) return <div className="changes-panel"><p className="error">{error}</p></div>
  if (!changes || changes.length === 0) return <div className="changes-panel"><p className="muted">No file changes</p></div>

  const typeColor = { added: '#2ea043', modified: '#d29922', deleted: '#f85149' }
  const typeLabel = { added: 'A', modified: 'M', deleted: 'D' }

  return (
    <div className="changes-panel">
      <div className="changes-header">{changes.length} file{changes.length > 1 ? 's' : ''} changed</div>
      {changes.map(f => (
        <div key={f.filepath}>
          <div
            className="change-item clickable"
            onClick={() => !f.skipped && setExpandedFile(expandedFile === f.filepath ? null : f.filepath)}
          >
            <span className="file-badge" style={{ backgroundColor: typeColor[f.type] }}>{typeLabel[f.type]}</span>
            <span className="file-name">{f.filepath}</span>
            {f.skipped && <span className="skip-badge">skipped</span>}
            {!f.skipped && <span className="expand-hint">{expandedFile === f.filepath ? '▼' : '▶'}</span>}
          </div>
          {expandedFile === f.filepath && !f.skipped && (
            <FileDiffView dir={dir} oid={oid} filepath={f.filepath} changeType={f.type} />
          )}
        </div>
      ))}
    </div>
  )
}

// --- Inline diff viewer ---
function FileDiffView({ dir, oid, filepath, changeType }: { dir: string; oid: string; filepath: string; changeType: string }) {
  const [diff, setDiff] = useState<FileDiff | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    fetch('/api/git/file-diff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, oid, filepath }),
    })
      .then(r => r.json())
      .then(res => {
        if (res.ok) setDiff(res.data)
        else setError(res.error)
        setLoading(false)
      })
      .catch(e => { setError(e.message); setLoading(false) })
  }, [dir, oid, filepath])

  if (loading) return <div className="diff-panel"><p className="muted">Loading diff...</p></div>
  if (error) return <div className="diff-panel"><p className="error">{error}</p></div>
  if (!diff) return null

  const oldLines = (diff.oldContent ?? '').split('\n')
  const newLines = (diff.newContent ?? '').split('\n')

  // Simple line-by-line diff
  if (changeType === 'added') {
    return (
      <div className="diff-panel">
        <pre className="diff-content">
          {newLines.map((line, i) => (
            <div key={i} className="diff-line diff-add">
              <span className="diff-ln">{i + 1}</span>
              <span className="diff-sign">+</span>
              <span>{line}</span>
            </div>
          ))}
        </pre>
      </div>
    )
  }

  if (changeType === 'deleted') {
    return (
      <div className="diff-panel">
        <pre className="diff-content">
          {oldLines.map((line, i) => (
            <div key={i} className="diff-line diff-del">
              <span className="diff-ln">{i + 1}</span>
              <span className="diff-sign">-</span>
              <span>{line}</span>
            </div>
          ))}
        </pre>
      </div>
    )
  }

  // Modified: show simple unified-ish diff
  return (
    <div className="diff-panel">
      <pre className="diff-content">
        {renderSimpleDiff(oldLines, newLines)}
      </pre>
    </div>
  )
}

// Simple diff: mark removed/added lines (basic LCS-free approach for readability)
function renderSimpleDiff(oldLines: string[], newLines: string[]) {
  const oldSet = new Map<string, number[]>()
  oldLines.forEach((l, i) => {
    if (!oldSet.has(l)) oldSet.set(l, [])
    oldSet.get(l)!.push(i)
  })

  const newSet = new Map<string, number[]>()
  newLines.forEach((l, i) => {
    if (!newSet.has(l)) newSet.set(l, [])
    newSet.get(l)!.push(i)
  })

  const lines: JSX.Element[] = []
  // Use a simple approach: show old removals then new additions
  // For small files this is clear enough
  const maxLines = Math.max(oldLines.length, newLines.length)
  if (maxLines > 3000) {
    return <div className="muted">File too large for inline diff ({maxLines} lines). Showing new version only.</div>
  }

  // Build a basic Myers-like output using matching lines
  const oldUsed = new Set<number>()
  const newUsed = new Set<number>()

  // Match identical lines in order
  let oi = 0, ni = 0
  while (oi < oldLines.length && ni < newLines.length) {
    if (oldLines[oi] === newLines[ni]) {
      lines.push(
        <div key={`ctx-${oi}-${ni}`} className="diff-line diff-ctx">
          <span className="diff-ln">{ni + 1}</span>
          <span className="diff-sign"> </span>
          <span>{newLines[ni]}</span>
        </div>
      )
      oldUsed.add(oi)
      newUsed.add(ni)
      oi++
      ni++
    } else {
      // Look ahead to find next match
      let foundOld = -1, foundNew = -1
      for (let look = 1; look < 5; look++) {
        if (oi + look < oldLines.length && oldLines[oi + look] === newLines[ni]) { foundOld = oi + look; break }
        if (ni + look < newLines.length && oldLines[oi] === newLines[ni + look]) { foundNew = ni + look; break }
      }
      if (foundOld >= 0) {
        // Lines removed from old
        for (let k = oi; k < foundOld; k++) {
          lines.push(
            <div key={`del-${k}`} className="diff-line diff-del">
              <span className="diff-ln"></span>
              <span className="diff-sign">-</span>
              <span>{oldLines[k]}</span>
            </div>
          )
          oldUsed.add(k)
        }
        oi = foundOld
      } else if (foundNew >= 0) {
        // Lines added in new
        for (let k = ni; k < foundNew; k++) {
          lines.push(
            <div key={`add-${k}`} className="diff-line diff-add">
              <span className="diff-ln">{k + 1}</span>
              <span className="diff-sign">+</span>
              <span>{newLines[k]}</span>
            </div>
          )
          newUsed.add(k)
        }
        ni = foundNew
      } else {
        // No nearby match — show as removal + addition
        lines.push(
          <div key={`del-${oi}`} className="diff-line diff-del">
            <span className="diff-ln"></span>
            <span className="diff-sign">-</span>
            <span>{oldLines[oi]}</span>
          </div>
        )
        lines.push(
          <div key={`add-${ni}`} className="diff-line diff-add">
            <span className="diff-ln">{ni + 1}</span>
            <span className="diff-sign">+</span>
            <span>{newLines[ni]}</span>
          </div>
        )
        oldUsed.add(oi)
        newUsed.add(ni)
        oi++
        ni++
      }
    }
  }
  // Remaining old lines
  while (oi < oldLines.length) {
    lines.push(
      <div key={`del-tail-${oi}`} className="diff-line diff-del">
        <span className="diff-ln"></span>
        <span className="diff-sign">-</span>
        <span>{oldLines[oi]}</span>
      </div>
    )
    oi++
  }
  // Remaining new lines
  while (ni < newLines.length) {
    lines.push(
      <div key={`add-tail-${ni}`} className="diff-line diff-add">
        <span className="diff-ln">{ni + 1}</span>
        <span className="diff-sign">+</span>
        <span>{newLines[ni]}</span>
      </div>
    )
    ni++
  }

  return lines
}

// --- Files Panel ---
function FilesPanel({ files, loading, error, onRefresh }: {
  files: string[] | null; loading: boolean; error: string | null; onRefresh: () => void
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Tracked Files</h2>
        <button onClick={onRefresh} className="btn small">🔄</button>
      </div>
      {loading && !files && <p className="muted">Loading...</p>}
      {error && <p className="error">{error}</p>}
      {files && files.length === 0 && <p className="muted">No tracked files</p>}
      <div className="file-list">
        {files?.map(f => (
          <div key={f} className="file-item">
            <span className="file-name">📄 {f}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// --- Clone Panel ---
function ClonePanel({ cloneUrl, setCloneUrl, dir, setDir, onClone, loading, error }: {
  cloneUrl: string; setCloneUrl: (s: string) => void
  dir: string; setDir: (s: string) => void
  onClone: () => void; loading: boolean; error: string | null
}) {
  return (
    <div className="panel">
      <h2>Clone Repository</h2>
      <div className="form-group">
        <label>Repository URL</label>
        <input value={cloneUrl} onChange={e => setCloneUrl(e.target.value)} placeholder="https://github.com/user/repo.git" />
      </div>
      <div className="form-group">
        <label>Target Directory</label>
        <input value={dir} onChange={e => setDir(e.target.value)} />
      </div>
      <button onClick={onClone} disabled={loading || !cloneUrl} className="btn primary">
        {loading ? 'Cloning...' : '📦 Clone'}
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  )
}

// --- Root with Provider ---
export default function App() {
  return (
    <GitProvider>
      <GitApp />
    </GitProvider>
  )
}
