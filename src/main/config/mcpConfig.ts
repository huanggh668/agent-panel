import fs from 'node:fs'
import path from 'node:path'
import type { DB } from '../db/db'
import { getSetting, setSetting } from '../db/settingsRepo'
import { PROVIDER_SECRET_MASK } from '../../shared/defaults'
import type {
  McpListResult,
  McpMutationResult,
  McpServerInfo,
  McpServerType
} from '../../shared/types'
import {
  cloneValue,
  defineOwn,
  errMessage,
  isPlainObject,
  parseJsonObjectText,
  writeAtomic
} from './configWriteUtils'

export const MCP_DISABLED_KEY = 'mcp_disabled_claude'
const MCP_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/
const ENV_KEY_RE = /^[A-Za-z0-9_.-]{1,128}$/
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/
const MAX_ARGS = 100
const MAX_ENV_ENTRIES = 100
const SOURCE_LABEL = '~/.claude.json'
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

export interface McpOptions {
  db: DB
  homeDir: string
  now?: number
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function isValidMcpName(name: unknown): name is string {
  return typeof name === 'string' && MCP_NAME_RE.test(name) && !RESERVED_NAMES.has(name)
}

function claudeJsonPath(homeDir: string): string {
  return path.join(homeDir, '.claude.json')
}

interface LoadedConfig {
  root: Record<string, unknown>
  enabled: Record<string, unknown>
}

function loadConfig(homeDir: string): LoadedConfig {
  const file = claudeJsonPath(homeDir)
  let root: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    root = parseJsonObjectText(fs.readFileSync(file, 'utf8'), '~/.claude.json')
  }
  const rawServers = root.mcpServers
  let enabled: Record<string, unknown> = {}
  if (rawServers !== undefined) {
    if (!isPlainObject(rawServers)) throw new Error('~/.claude.json 中 mcpServers 格式无效')
    enabled = cloneValue(rawServers) as Record<string, unknown>
  }
  return { root, enabled }
}

function loadDisabled(db: DB): Record<string, Record<string, unknown>> {
  const raw = getSetting<unknown>(db, MCP_DISABLED_KEY, {})
  const out: Record<string, Record<string, unknown>> = {}
  if (!isPlainObject(raw)) return out
  for (const [name, value] of Object.entries(raw)) {
    if (!isValidMcpName(name) || !isPlainObject(value)) continue
    defineOwn(out, name, cloneValue(value))
  }
  return out
}

function saveDisabled(db: DB, disabled: Record<string, Record<string, unknown>>): void {
  setSetting(db, MCP_DISABLED_KEY, disabled)
}

function writeConfig(
  opts: McpOptions,
  root: Record<string, unknown>,
  enabled: Record<string, unknown>
): { backupPath?: string } {
  const file = claudeJsonPath(opts.homeDir)
  const nextRoot = cloneValue(root) as Record<string, unknown>
  defineOwn(nextRoot, 'mcpServers', enabled)
  let backupPath: string | undefined
  if (fs.existsSync(file)) {
    const bak = `${file}.bak`
    fs.copyFileSync(file, bak)
    backupPath = bak
  }
  writeAtomic(file, `${JSON.stringify(nextRoot, null, 2)}\n`)
  return { backupPath }
}

function serverType(entry: Record<string, unknown>): McpServerType {
  const t = entry.type
  if (t === 'stdio' || t === 'http' || t === 'sse') return t
  if (typeof entry.command === 'string' && entry.command.trim()) return 'stdio'
  if (typeof entry.url === 'string' && entry.url.trim()) return 'http'
  return 'unknown'
}

function stringRecordKeys(value: unknown): string[] {
  if (!isPlainObject(value)) return []
  return Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function toInfo(name: string, raw: unknown, enabled: boolean): McpServerInfo | null {
  if (!isPlainObject(raw)) return null
  const type = serverType(raw)
  const command = typeof raw.command === 'string' ? raw.command : null
  const args = Array.isArray(raw.args)
    ? raw.args.filter((x): x is string => typeof x === 'string')
    : []
  const url = typeof raw.url === 'string' ? raw.url : null
  const cwd = typeof raw.cwd === 'string' ? raw.cwd : null
  const envKeys = Array.from(
    new Set([...stringRecordKeys(raw.env), ...stringRecordKeys(raw.headers)])
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return {
    name,
    enabled,
    type,
    command,
    args,
    url,
    cwd,
    envKeys,
    source: SOURCE_LABEL
  }
}

export function listMcpServers(opts: McpOptions): McpListResult {
  try {
    const { enabled } = loadConfig(opts.homeDir)
    const disabled = loadDisabled(opts.db)
    const servers: McpServerInfo[] = []
    const names = new Set<string>()
    for (const [name, raw] of Object.entries(enabled)) {
      if (!isValidMcpName(name)) continue
      const info = toInfo(name, raw, true)
      if (!info) continue
      names.add(name)
      servers.push(info)
    }
    for (const [name, raw] of Object.entries(disabled)) {
      if (names.has(name)) continue
      const info = toInfo(name, raw, false)
      if (!info) continue
      servers.push(info)
    }
    servers.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    })
    return { ok: true, servers }
  } catch (err) {
    return { ok: false, error: errMessage(err), servers: [] }
  }
}

function parseEnvText(
  envText: string | undefined,
  envClear: boolean,
  existing: unknown
): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  const existingMap: Record<string, string> = {}
  if (isPlainObject(existing)) {
    for (const [k, v] of Object.entries(existing)) {
      if (typeof v === 'string') existingMap[k] = v
    }
  }
  if (envClear) return { ok: true, value: {} }
  if (envText === undefined || envText.trim() === '') return { ok: true, value: { ...existingMap } }
  if (typeof envText !== 'string') return { ok: false, error: 'envText 必须为字符串' }
  const lines = envText.split(/\r?\n/)
  const out: Record<string, string> = {}
  let count = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    const eq = line.indexOf('=')
    if (eq <= 0) return { ok: false, error: `第 ${i + 1} 行格式应为 KEY=VALUE` }
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1)
    if (!ENV_KEY_RE.test(key)) return { ok: false, error: `第 ${i + 1} 行 KEY 含非法字符` }
    if (value.length > 8192 || CONTROL_CHAR_RE.test(value)) {
      return { ok: false, error: `第 ${i + 1} 行 VALUE 过长或含控制字符` }
    }
    if (value === '' || value === PROVIDER_SECRET_MASK) {
      if (hasOwn(existingMap, key)) {
        value = existingMap[key]
      } else if (value === PROVIDER_SECRET_MASK) {
        return { ok: false, error: `占位符对应的已有值不存在：${key}` }
      }
    }
    if (!hasOwn(out, key)) count += 1
    if (count > MAX_ENV_ENTRIES) return { ok: false, error: `环境变量条目不能超过 ${MAX_ENV_ENTRIES}` }
    defineOwn(out, key, value)
  }
  return { ok: true, value: out }
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || value.length > 2048 || CONTROL_CHAR_RE.test(value)) return false
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export function saveMcpServer(opts: McpOptions, rawInput: unknown): McpMutationResult {
  try {
    if (!isPlainObject(rawInput)) return { ok: false, error: '参数无效' }
    const input = rawInput
    const name = input.name
    if (!isValidMcpName(name)) return { ok: false, error: 'MCP 服务名称仅允许字母、数字、点、下划线和连字符（1-64 字符）' }
    const type = input.type
    if (type !== 'stdio' && type !== 'http' && type !== 'sse') {
      return { ok: false, error: '类型必须为 stdio、http 或 sse' }
    }
    let originalName: string | undefined
    if (input.originalName !== undefined) {
      if (!isValidMcpName(input.originalName)) return { ok: false, error: 'originalName 无效' }
      originalName = input.originalName
    }
    if (input.envClear !== undefined && typeof input.envClear !== 'boolean') {
      return { ok: false, error: 'envClear 必须为布尔值' }
    }

    const { root, enabled } = loadConfig(opts.homeDir)
    const disabled = loadDisabled(opts.db)

    let existing: Record<string, unknown> | null = null
    let wasDisabled = false
    if (originalName) {
      const inEnabled = hasOwn(enabled, originalName)
      const inDisabled = hasOwn(disabled, originalName)
      const found = inEnabled ? enabled[originalName] : inDisabled ? disabled[originalName] : undefined
      if (found === undefined) return { ok: false, error: `未找到 MCP 服务：${originalName}` }
      if (!isPlainObject(found)) return { ok: false, error: `MCP 服务配置格式无效：${originalName}` }
      existing = found
      wasDisabled = !inEnabled && inDisabled
      if (name !== originalName && (hasOwn(enabled, name) || hasOwn(disabled, name))) {
        return { ok: false, error: `MCP 服务已存在：${name}` }
      }
    } else if (hasOwn(enabled, name) || hasOwn(disabled, name)) {
      return { ok: false, error: `MCP 服务已存在：${name}` }
    }

    const next: Record<string, unknown> = existing
      ? (cloneValue(existing) as Record<string, unknown>)
      : {}

    if (type === 'stdio') {
      const command = typeof input.command === 'string' ? input.command.trim() : ''
      if (!command || command.length > 1024 || CONTROL_CHAR_RE.test(command)) {
        return { ok: false, error: 'stdio 服务必须提供有效的 command' }
      }
      let args: string[]
      if (input.args === undefined) {
        args = Array.isArray(next.args) ? next.args.filter((x): x is string => typeof x === 'string') : []
      } else {
        if (!Array.isArray(input.args)) return { ok: false, error: 'args 必须为字符串数组' }
        if (input.args.length > MAX_ARGS) return { ok: false, error: `args 不能超过 ${MAX_ARGS} 项` }
        args = []
        for (const a of input.args) {
          if (typeof a !== 'string' || a.length > 1024 || CONTROL_CHAR_RE.test(a)) {
            return { ok: false, error: 'args 每项必须为不超过 1024 字符且不含控制字符的字符串' }
          }
          args.push(a)
        }
      }
      let cwd: string | undefined
      if (input.cwd !== undefined) {
        if (typeof input.cwd !== 'string') return { ok: false, error: 'cwd 必须为字符串' }
        const trimmed = input.cwd.trim()
        if (trimmed.length > 1024 || CONTROL_CHAR_RE.test(trimmed)) {
          return { ok: false, error: 'cwd 无效' }
        }
        cwd = trimmed
      } else if (typeof next.cwd === 'string') {
        cwd = next.cwd
      }
      if (input.envText !== undefined && typeof input.envText !== 'string') {
        return { ok: false, error: 'envText 必须为字符串' }
      }
      const envRes = parseEnvText(
        input.envText as string | undefined,
        input.envClear === true,
        next.env
      )
      if (!envRes.ok) return { ok: false, error: envRes.error }
      next.type = 'stdio'
      next.command = command
      next.args = args
      if (Object.keys(envRes.value).length > 0) next.env = envRes.value
      else delete next.env
      if (cwd) next.cwd = cwd
      else delete next.cwd
      delete next.url
      delete next.headers
    } else {
      const url = typeof input.url === 'string' ? input.url.trim() : ''
      if (!isHttpUrl(url)) return { ok: false, error: `${type} 服务必须提供 http(s) URL` }
      if (input.envText !== undefined && typeof input.envText !== 'string') {
        return { ok: false, error: 'envText 必须为字符串' }
      }
      const envRes = parseEnvText(
        input.envText as string | undefined,
        input.envClear === true,
        next.headers
      )
      if (!envRes.ok) return { ok: false, error: envRes.error }
      next.type = type
      next.url = url
      if (Object.keys(envRes.value).length > 0) next.headers = envRes.value
      else delete next.headers
      delete next.command
      delete next.args
      delete next.env
      delete next.cwd
    }

    if (wasDisabled) {
      // 编辑已停用服务时保持停用状态，只更新 DB 暂存，不改写 ~/.claude.json
      const nextDisabled = cloneValue(disabled) as Record<string, Record<string, unknown>>
      if (originalName) delete nextDisabled[originalName]
      defineOwn(nextDisabled, name, next)
      saveDisabled(opts.db, nextDisabled)
      return { ok: true }
    }
    const nextEnabled = cloneValue(enabled) as Record<string, unknown>
    if (originalName) delete nextEnabled[originalName]
    defineOwn(nextEnabled, name, next)
    const nextDisabled = cloneValue(disabled) as Record<string, Record<string, unknown>>
    delete nextDisabled[name]
    if (originalName) delete nextDisabled[originalName]

    const { backupPath } = writeConfig(opts, root, nextEnabled)
    saveDisabled(opts.db, nextDisabled)
    return backupPath ? { ok: true, backupPath } : { ok: true }
  } catch (err) {
    return { ok: false, error: errMessage(err) }
  }
}

export function toggleMcpServer(
  opts: McpOptions,
  rawName: unknown,
  rawEnabled: unknown
): McpMutationResult {
  try {
    if (!isValidMcpName(rawName)) return { ok: false, error: 'MCP 服务名称无效' }
    if (typeof rawEnabled !== 'boolean') return { ok: false, error: 'enabled 必须为布尔值' }
    const name = rawName
    const { root, enabled } = loadConfig(opts.homeDir)
    const disabled = loadDisabled(opts.db)
    const nextEnabled = cloneValue(enabled) as Record<string, unknown>
    const nextDisabled = cloneValue(disabled) as Record<string, Record<string, unknown>>

    if (rawEnabled) {
      if (hasOwn(nextEnabled, name)) return { ok: true }
      if (!hasOwn(nextDisabled, name)) return { ok: false, error: `未找到 MCP 服务：${name}` }
      const server = cloneValue(nextDisabled[name]) as Record<string, unknown>
      delete nextDisabled[name]
      defineOwn(nextEnabled, name, server)
    } else {
      if (hasOwn(nextEnabled, name)) {
        const raw = nextEnabled[name]
        if (!isPlainObject(raw)) return { ok: false, error: `MCP 服务配置格式无效：${name}` }
        delete nextEnabled[name]
        defineOwn(nextDisabled, name, cloneValue(raw) as Record<string, unknown>)
      } else if (!hasOwn(nextDisabled, name)) {
        return { ok: false, error: `未找到 MCP 服务：${name}` }
      } else {
        return { ok: true }
      }
    }
    const { backupPath } = writeConfig(opts, root, nextEnabled)
    saveDisabled(opts.db, nextDisabled)
    return backupPath ? { ok: true, backupPath } : { ok: true }
  } catch (err) {
    return { ok: false, error: errMessage(err) }
  }
}

export function deleteMcpServer(opts: McpOptions, rawName: unknown): McpMutationResult {
  try {
    if (!isValidMcpName(rawName)) return { ok: false, error: 'MCP 服务名称无效' }
    const name = rawName
    const { root, enabled } = loadConfig(opts.homeDir)
    const disabled = loadDisabled(opts.db)
    let wrote = false
    let backupPath: string | undefined
    if (hasOwn(enabled, name)) {
      const nextEnabled = cloneValue(enabled) as Record<string, unknown>
      delete nextEnabled[name]
      const res = writeConfig(opts, root, nextEnabled)
      backupPath = res.backupPath
      wrote = true
    }
    if (hasOwn(disabled, name)) {
      const nextDisabled = cloneValue(disabled) as Record<string, Record<string, unknown>>
      delete nextDisabled[name]
      saveDisabled(opts.db, nextDisabled)
      wrote = true
    }
    if (!wrote) return { ok: false, error: `未找到 MCP 服务：${name}` }
    return backupPath ? { ok: true, backupPath } : { ok: true }
  } catch (err) {
    return { ok: false, error: errMessage(err) }
  }
}
