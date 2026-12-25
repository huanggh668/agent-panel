import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const codexHome = process.env.CODEX_HOME || ''
if (!codexHome) {
  console.error('fake-agent: CODEX_HOME 未设置')
  process.exit(1)
}

// 固定日期目录仅用于稳定复现；transcriptLocator 会递归扫描 sessions/ 下所有 .jsonl，不依赖当天日期。
const transcriptDir = path.join(codexHome, 'sessions', '2026', '12', '25')
fs.mkdirSync(transcriptDir, { recursive: true })
const transcript = path.join(transcriptDir, 'rollout-e2e.jsonl')
const append = (obj) => fs.appendFileSync(transcript, JSON.stringify(obj) + '\n')

// 模拟真实 Codex 终端输出，测试会断言日志文件包含此行
console.log('fake agent started: ' + process.argv.slice(2).join(' '))

// 模拟真实 Codex：先写日志与用量，再同步触发 notify 钩子，最后写 task_complete。
// 这样 hook 带来的 turn_end→idle 与 thread-id 一定先于日志 task_complete 生效，
// 避免日志先进入 idle、但 cliSessionId 尚未由 hook 写入的竞态。
// AGENT_PANEL_FAKE_REPORTER 由测试 spawner 注入到子进程 env；未设置时跳过 notify，仅靠日志走 fallback 路径。
const STARTUP_DELAY_MS = 300
setTimeout(() => {
  append({ type: 'turn_context', payload: { model: 'fake-model' } })
  append({
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: 1200,
          cached_input_tokens: 100,
          cache_write_input_tokens: 0,
          output_tokens: 30
        }
      }
    }
  })
  append({
    type: 'event_msg',
    payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['echo', 'hi'] } }
  })
  const reporter = process.env.AGENT_PANEL_FAKE_REPORTER
  if (reporter) {
    try {
      execFileSync(
        process.execPath,
        [reporter, 'codex', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'th-e2e' })],
        { env: process.env, timeout: 3000 }
      )
    } catch (err) {
      console.error('fake-agent: reporter 调用失败', err)
    }
  }
  append({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'done' } })
}, STARTUP_DELAY_MS)

// stdin 仅用于测试收尾：按行读取并 trim，收到 "exit" 行时以 0 正常退出（测试写入 "exit\n"）
let stdinBuf = ''
process.stdin.on('data', (d) => {
  stdinBuf += d.toString()
  const lines = stdinBuf.split(/\r?\n/)
  stdinBuf = lines.pop() ?? ''
  if (lines.some((line) => line.trim() === 'exit')) process.exit(0)
})
process.stdin.resume()
