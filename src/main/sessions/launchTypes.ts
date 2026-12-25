import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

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
 * - sourceDir === undefined：未提供源（例如共享 home 有兄弟任务运行中）→ 完全不动 dest；
 * - sourceDir === null / 空串 / 不存在 / 非目录 → 清除旧 dest；
 * - 有效目录：先复制到同级唯一 staging，再原子替换 dest（旧 dest 先改名 backup，成功后删除；
 *   失败时恢复 backup 并清理 staging）。
 * 所有失败只记录 warn，不阻止任务启动。
 */
export function syncUserSkillsDir(destDir: string, sourceDir?: string | null): void {
  if (sourceDir === undefined) return
  const source = typeof sourceDir === 'string' && sourceDir.trim() ? sourceDir.trim() : null
  let validSource = false
  if (source) {
    try {
      validSource = fs.statSync(source).isDirectory()
    } catch {
      validSource = false
    }
  }
  if (!source || !validSource) {
    try {
      fs.rmSync(destDir, { recursive: true, force: true })
    } catch (err) {
      console.warn('[skills] 清理隔离 home 的旧 skills 目录失败:', destDir, err)
    }
    return
  }

  const parent = path.dirname(destDir)
  const suffix = `${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`
  const staging = `${destDir}.tmp-${suffix}`
  const backup = `${destDir}.bak-${suffix}`
  try {
    fs.mkdirSync(parent, { recursive: true })
    fs.cpSync(source, staging, { recursive: true })
  } catch (err) {
    console.warn('[skills] 复制用户 skills 失败，保留旧目录:', source, '->', destDir, err)
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch {
      // 忽略 staging 清理失败
    }
    return
  }

  let movedOld = false
  try {
    if (fs.existsSync(destDir)) {
      fs.renameSync(destDir, backup)
      movedOld = true
    }
    fs.renameSync(staging, destDir)
  } catch (err) {
    console.warn('[skills] 替换隔离 skills 目录失败，尝试恢复旧目录:', destDir, err)
    if (movedOld) {
      try {
        fs.renameSync(backup, destDir)
      } catch (restoreErr) {
        console.warn('[skills] 恢复旧 skills 目录失败:', backup, restoreErr)
      }
    }
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch {
      // 忽略 staging 清理失败
    }
    return
  }
  if (movedOld) {
    try {
      fs.rmSync(backup, { recursive: true, force: true })
    } catch (err) {
      console.warn('[skills] 清理旧 skills 备份失败:', backup, err)
    }
  }
}


