import fs from 'node:fs'
import path from 'node:path'

export const CLAUDE_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'] as const

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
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

export function mergeHooksIntoGlobalSettings(settings: Record<string, unknown>, reporterPath: string): Record<string, unknown> {
  const existing = isPlainObject(settings.hooks) ? (settings.hooks as Record<string, unknown>) : {}
  const ours = buildClaudeHooksSettings(reporterPath).hooks
  const merged: Record<string, unknown[]> = {}
  for (const [ev, entries] of Object.entries(existing)) {
    if (Array.isArray(entries)) merged[ev] = entries
  }
  for (const [ev, entries] of Object.entries(ours)) {
    const prev = Array.isArray(existing[ev]) ? (existing[ev] as unknown[]) : []
    const kept = prev.filter((e) => !JSON.stringify(e).includes('hook-reporter.cjs'))
    merged[ev] = [...kept, ...entries]
  }
  return { ...settings, hooks: merged }
}

export function ensureGlobalClaudeHooks(settingsPath: string, reporterPath: string, backupDir: string): void {
  let settings: Record<string, unknown> = {}
  if (fs.existsSync(settingsPath)) {
    const raw = fs.readFileSync(settingsPath, 'utf8')
    if (raw.trim()) {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainObject(parsed)) settings = parsed
    }
    fs.mkdirSync(backupDir, { recursive: true })
    fs.copyFileSync(settingsPath, path.join(backupDir, `claude-settings-${Date.now()}.json`))
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  fs.writeFileSync(settingsPath, JSON.stringify(mergeHooksIntoGlobalSettings(settings, reporterPath), null, 2))
}
