import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

const home = os.homedir()
const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', shell: true, timeout: 20000 }).trim()
  } catch (e) {
    return `<error: ${String(e.message).slice(0, 200)}>`
  }
}

const out = []
out.push('## CLI 版本与帮助参数')
for (const [cmd, verArgs] of [['claude', ['--version']], ['codex', ['--version']]]) {
  out.push(`### ${cmd}`)
  out.push('version: ' + run(cmd, verArgs))
  const help = run(cmd, ['--help'])
  for (const flag of ['--settings', '--resume', '--model', '-m', 'resume', 'notify']) {
    out.push(`help contains "${flag}": ${help.includes(flag)}`)
  }
}

out.push('\n## 日志结构样本（仅字段名）')
function summarizeJsonl(file, limit = 40) {
  const kinds = new Map()
  const lines = fs.readFileSync(file, 'utf8').split('\n').slice(0, 400)
  for (const l of lines) {
    if (!l.trim()) continue
    try {
      const o = JSON.parse(l)
      const payloadType = o.payload && typeof o.payload === 'object' ? o.payload.type : undefined
      const key = `${o.type}${payloadType ? '/' + payloadType : ''}`
      if (!kinds.has(key)) kinds.set(key, { count: 0, keys: Object.keys(o), payloadKeys: o.payload ? Object.keys(o.payload) : [] })
      kinds.get(key).count++
    } catch {}
  }
  return [...kinds.entries()].slice(0, limit).map(([k, v]) => `${k} x${v.count} keys=${v.keys.join(',')} payloadKeys=${v.payloadKeys.join(',')}`)
}
const newest = (files) => files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
const walk = (dir, acc = []) => {
  if (!fs.existsSync(dir)) return acc
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (e.name.endsWith('.jsonl')) acc.push(p)
  }
  return acc
}
const claudeFiles = walk(path.join(home, '.claude', 'projects'))
const codexFiles = walk(path.join(home, '.codex', 'sessions'))
out.push('claude project files: ' + claudeFiles.length)
if (claudeFiles.length) out.push(...summarizeJsonl(newest(claudeFiles)))
out.push('codex session files: ' + codexFiles.length)
if (codexFiles.length) out.push(...summarizeJsonl(newest(codexFiles)))

out.push('\n## cc-switch 数据（脱敏，仅结构）')
try {
  const db = new Database(path.join(home, '.cc-switch', 'cc-switch.db'), { readonly: true })
  for (const app of ['claude', 'codex']) {
    const row = db.prepare('SELECT name, settings_config, cost_multiplier, is_current FROM providers WHERE app_type=? LIMIT 1').get(app)
    if (!row) continue
    const cfg = JSON.parse(row.settings_config)
    const shape = {}
    for (const [k, v] of Object.entries(cfg)) {
      shape[k] = typeof v === 'object' && v ? `{${Object.keys(v).slice(0, 12).join(',')}}` : `<${typeof v} len=${String(v).length}>`
    }
    out.push(`${app}: name=${row.name} cost_multiplier=${row.cost_multiplier} is_current=${row.is_current} shape=${JSON.stringify(shape)}`)
  }
  db.close()
} catch (e) {
  out.push('cc-switch read error: ' + e.message)
}

const pricingFile = path.join(home, '.cc-switch', 'model-pricing.json')
if (fs.existsSync(pricingFile)) {
  const p = JSON.parse(fs.readFileSync(pricingFile, 'utf8'))
  out.push('model-pricing top keys: ' + Object.keys(p).join(',') + '; models[0] keys: ' + (p.models?.[0] ? Object.keys(p.models[0]).join(',') : 'n/a'))
}

const target = process.argv[2] ?? path.resolve('docs/superpowers/verification-notes.md')
fs.writeFileSync(target, '# 实现前验证笔记\n\n' + out.join('\n') + '\n')
console.log('written', target)
