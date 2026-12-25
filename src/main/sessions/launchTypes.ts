import fs from 'node:fs'

export interface LaunchSpec {
  command: string
  args: string[]
  env: Record<string, string>
  codexHome: string | null
}

export function baseEnvObject(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v
  return out
}

/**
 * 将用户技能目录同步到隔离 home 的 `skills/` 子目录：
 * 先删除旧 dest（避免复用目录时残留过期技能），源目录存在且为目录时再递归复制。
 * 复制/删除失败只记录 warn，不阻止任务启动。
 */
export function syncUserSkillsDir(destDir: string, sourceDir?: string | null): void {
  const source = typeof sourceDir === 'string' && sourceDir.trim() ? sourceDir.trim() : null
  let validSource = false
  if (source) {
    try {
      validSource = fs.statSync(source).isDirectory()
    } catch {
      validSource = false
    }
  }
  try {
    fs.rmSync(destDir, { recursive: true, force: true })
  } catch (err) {
    console.warn('[skills] 清理隔离 home 的旧 skills 目录失败:', destDir, err)
  }
  if (!source || !validSource) return
  try {
    fs.cpSync(source, destDir, { recursive: true })
  } catch (err) {
    console.warn('[skills] 复制用户 skills 到隔离 home 失败:', source, '->', destDir, err)
  }
}

