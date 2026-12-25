import fs from 'node:fs'
import path from 'node:path'

export const CLAUDE_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'] as const

const LEGACY_HOOK_COMMAND_RE = /^node\s+"(?:[^"]*[/\\])?hook-reporter\.cjs"\s+claude$/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => deepEqual(v, b[i]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ak = Object.keys(a)
    const bk = Object.keys(b)
    if (ak.length !== bk.length) return false
    return ak.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
  }
  return false
}

export function hookCommand(reporterPath: string): string {
  return `node ${JSON.stringify(reporterPath)} claude`
}

export function buildClaudeHooksSettings(reporterPath: string): { hooks: Record<string, unknown[]> } {
  const cmd = hookCommand(reporterPath)
  const hooks: Record<string, unknown[]> = {}
  for (const ev of CLAUDE_HOOK_EVENTS) hooks[ev] = [{ hooks: [{ type: 'command', command: cmd }] }]
  return { hooks }
}

export function writeClaudeHooksSettings(filePath: string, reporterPath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(buildClaudeHooksSettings(reporterPath), null, 2))
}

function isOursHookCommand(cmd: unknown, reporterPath: string): boolean {
  if (typeof cmd !== 'string') return false
  if (cmd === hookCommand(reporterPath)) return true
  return LEGACY_HOOK_COMMAND_RE.test(cmd)
}

function isOursHookEntry(entry: unknown, reporterPath: string): boolean {
  if (!isPlainObject(entry) || !Array.isArray(entry.hooks) || entry.hooks.length === 0) return false
  return entry.hooks.every((h) => isPlainObject(h) && isOursHookCommand(h.command, reporterPath))
}

export function mergeHooksIntoGlobalSettings(settings: Record<string, unknown>, reporterPath: string): Record<string, unknown> {
  const existing = isPlainObject(settings.hooks) ? settings.hooks : {}
  const ours = buildClaudeHooksSettings(reporterPath).hooks
  const merged: Record<string, unknown> = { ...existing }
  for (const [ev, entries] of Object.entries(ours)) {
    const prev = Array.isArray(merged[ev]) ? (merged[ev] as unknown[]) : []
    const kept = prev.filter((e) => !isOursHookEntry(e, reporterPath))
    merged[ev] = [...kept, ...entries]
  }
  return { ...settings, hooks: merged }
}

export function ensureGlobalClaudeHooks(settingsPath: string, reporterPath: string, backupDir: string): void {
  let settings: Record<string, unknown> = {}
  let originalRaw: string | null = null
  if (fs.existsSync(settingsPath)) {
    originalRaw = fs.readFileSync(settingsPath, 'utf8')
    const raw = originalRaw.replace(/^\uFEFF/, '')
    if (raw.trim()) {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error(`Claude 全局设置不是合法 JSON: ${settingsPath}`)
      }
      if (!isPlainObject(parsed)) throw new Error(`Claude 全局设置必须是 JSON 对象: ${settingsPath}`)
      settings = parsed
    }
  }
  const merged = mergeHooksIntoGlobalSettings(settings, reporterPath)
  if (originalRaw !== null && deepEqual(merged, settings)) return
  if (originalRaw !== null) {
    fs.mkdirSync(backupDir, { recursive: true })
    fs.copyFileSync(settingsPath, path.join(backupDir, `claude-settings-${Date.now()}.json`))
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  const tmpPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2))
    fs.renameSync(tmpPath, settingsPath)
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // best-effort cleanup
    }
    throw err
  }
}
