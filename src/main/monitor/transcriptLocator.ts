import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function encodeClaudeProjectDir(workdir: string): string {
  return workdir.replace(/[^a-zA-Z0-9]/g, '-')
}

export function claudeTranscriptPath(workdir: string, sessionId: string, home = os.homedir()): string {
  return path.join(home, '.claude', 'projects', encodeClaudeProjectDir(workdir), `${sessionId}.jsonl`)
}

// 只列一级目录的 .jsonl，不递归子目录（避免命中 <sessionId>/subagents/agent-*.jsonl）
function listTopLevelJsonl(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.jsonl'))
      .map((e) => path.join(dir, e.name))
  } catch { return [] }
}

// Codex 会话文件在 sessions/YYYY/MM/DD/ 下，需要递归查找
function walkJsonl(dir: string, acc: string[] = []): string[] {
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return acc }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkJsonl(p, acc)
    else if (e.name.endsWith('.jsonl')) acc.push(p)
  }
  return acc
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function findNewestJsonl(
  files: Iterable<string>,
  sinceMs: number,
  exclude?: ReadonlySet<string>
): string | null {
  const excluded =
    exclude && exclude.size > 0 ? new Set([...exclude].map((p) => normalizePathForCompare(p))) : null
  let best: string | null = null
  let bestMtime = -1
  for (const f of files) {
    if (excluded && excluded.has(normalizePathForCompare(f))) continue
    try {
      const st = fs.statSync(f)
      if (st.mtimeMs >= sinceMs && st.mtimeMs > bestMtime) { best = f; bestMtime = st.mtimeMs }
    } catch { /* ignore vanished files */ }
  }
  return best
}

const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/

function isSafeSessionId(id: string): boolean {
  return id !== '.' && id !== '..' && SAFE_SESSION_ID.test(id)
}

export function locateClaudeTranscript(opts: {
  workdir: string
  sessionId: string | null
  startedAt: number
  home?: string
  excludePaths?: ReadonlySet<string>
}): string | null {
  const home = opts.home ?? os.homedir()
  if (opts.sessionId) {
    if (!isSafeSessionId(opts.sessionId)) return null
    const p = claudeTranscriptPath(opts.workdir, opts.sessionId, home)
    try {
      if (fs.statSync(p).isFile()) return p
    } catch { /* 精确文件不存在或不可访问 */ }
    // 已知 sessionId 时不回退扫描，避免误挂到同目录其它会话；后续 poll 可重试
    return null
  }
  const dir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(opts.workdir))
  // 无 sessionId 时严格按任务开始时间筛选，不设宽限窗口，避免误挂同 workdir 上一任务/外部会话的日志
  return findNewestJsonl(listTopLevelJsonl(dir), opts.startedAt, opts.excludePaths)
}

export function locateCodexTranscript(opts: { codexHome: string; startedAt: number }): string | null {
  return findNewestJsonl(walkJsonl(path.join(opts.codexHome, 'sessions')), opts.startedAt - 5000)
}

function findOmpSessionFiles(dir: string, sessionId: string, acc: string[] = []): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  const exact = `${sessionId}.jsonl`
  const stampedSuffix = `_${sessionId}.jsonl`
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) findOmpSessionFiles(p, sessionId, acc)
    else if (e.isFile() && (e.name === exact || e.name.endsWith(stampedSuffix))) acc.push(p)
  }
  return acc
}

/** omp 会话日志：<agentDir>/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl（精确按 sessionId 匹配） */
export function locateOmpTranscript(opts: {
  agentDir: string
  sessionId: string | null
  excludePaths?: ReadonlySet<string>
}): string | null {
  if (!opts.sessionId) return null
  if (!isSafeSessionId(opts.sessionId)) return null
  const root = path.join(opts.agentDir, 'sessions')
  return findNewestJsonl(findOmpSessionFiles(root, opts.sessionId), 0, opts.excludePaths)
}
