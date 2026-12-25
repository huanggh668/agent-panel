import { useEffect, useState } from 'react'
import type {
  AgentKind,
  AlertChannel,
  AlertType,
  AppInfo,
  AppSettings,
  ProviderSnapshot,
  VersionInfo
} from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'

const ALERT_TYPES: { key: AlertType; label: string }[] = [
  { key: 'interrupted', label: '异常中断（强）' },
  { key: 'waiting_timeout', label: '等待确认超时（强）' },
  { key: 'failed', label: '任务失败（强）' },
  { key: 'stuck', label: '疑似卡住（普通）' },
  { key: 'completed', label: '任务完成（普通）' }
]

const CHANNELS: { key: AlertChannel; label: string }[] = [
  { key: 'toast', label: '系统通知' },
  { key: 'tray', label: '托盘' },
  { key: 'sound', label: '提示音' },
  { key: 'webhook', label: 'Webhook' }
]

// 与主进程 validation.ts 的 clampInt 范围保持一致
const WAITING_PERMISSION_MINUTES = { min: 1, max: 120 }
const STUCK_MINUTES = { min: 1, max: 240 }
const DEDUPE_MINUTES = { min: 1, max: 240 }
const MAX_CONCURRENT = { min: 1, max: 20 }
const MAX_WEBHOOK_URL_LENGTH = 2048
const MAX_WEBHOOK_SECRET_LENGTH = 512
const MAX_UPGRADE_OUTPUT = 20_000

type Tab = 'alerts' | 'queue' | 'models' | 'versions' | 'integrations' | 'general'

interface Feedback {
  ok: boolean
  text: string
}

function clampIntLocal(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

function parseWebhookType(value: string): AppSettings['webhook']['type'] {
  return value === 'dingtalk' || value === 'feishu' || value === 'wecom' ? value : null
}

function isValidWebhookUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

export function SettingsDialog({
  settings,
  providers,
  versions,
  appInfo,
  onClose,
  onSaved
}: {
  settings: AppSettings
  providers: ProviderSnapshot | null
  versions: VersionInfo[]
  appInfo: AppInfo | null
  onClose: () => void
  onSaved: (s: AppSettings) => void
}): JSX.Element {
  const [tab, setTab] = useState<Tab>('alerts')
  const [draft, setDraft] = useState<AppSettings>(settings)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<Feedback | null>(null)
  const [testingWebhook, setTestingWebhook] = useState(false)
  const [upgrading, setUpgrading] = useState<AgentKind | null>(null)
  const [upgradeOutput, setUpgradeOutput] = useState('')
  const [upgradeError, setUpgradeError] = useState<string | null>(null)
  const [modelMsg, setModelMsg] = useState<Feedback | null>(null)
  const [defaultBusy, setDefaultBusy] = useState(false)
  const [refreshingProviders, setRefreshingProviders] = useState(false)
  const [checking, setChecking] = useState(false)
  const [versionMsg, setVersionMsg] = useState<Feedback | null>(null)
  const [revealError, setRevealError] = useState<string | null>(null)

  const nodeUnavailable = appInfo !== null && !appInfo.nodeAvailable
  const providerList = providers?.providers ?? []

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'upgrade-output') {
          setUpgradeOutput((s) => (s + e.chunk).slice(-MAX_UPGRADE_OUTPUT))
        }
        if (e.type === 'upgrade-done') {
          setUpgrading(null)
          if (e.ok) setUpgradeError(null)
          else setUpgradeError(e.error ?? '升级失败')
        }
      }),
    []
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      if (saving || upgrading !== null) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saving, upgrading, onClose])

  const updateRules = (
    patch: Partial<
      Pick<AppSettings['alertRules'], 'waitingPermissionMinutes' | 'stuckMinutes' | 'dedupeMinutes'>
    >
  ): void =>
    setDraft((d) => ({ ...d, alertRules: { ...d.alertRules, ...patch } }))

  const updateWebhook = (patch: Partial<AppSettings['webhook']>): void => {
    setTestResult(null)
    setDraft((d) => ({ ...d, webhook: { ...d.webhook, ...patch } }))
  }

  const toggleChannel = (type: AlertType, ch: AlertChannel): void =>
    setDraft((d) => ({
      ...d,
      alertRules: {
        ...d.alertRules,
        channels: {
          ...d.alertRules.channels,
          [type]: { ...d.alertRules.channels[type], [ch]: !d.alertRules.channels[type][ch] }
        }
      }
    }))

  const save = async (): Promise<void> => {
    if (saving) return
    const webhookUrl = draft.webhook.url.trim()
    if (webhookUrl && !isValidWebhookUrl(webhookUrl)) {
      setSaveError('Webhook URL 需以 http:// 或 https:// 开头')
      return
    }
    const payload: AppSettings = {
      ...draft,
      maxConcurrent: clampIntLocal(draft.maxConcurrent, MAX_CONCURRENT.min, MAX_CONCURRENT.max),
      alertRules: {
        ...draft.alertRules,
        waitingPermissionMinutes: clampIntLocal(
          draft.alertRules.waitingPermissionMinutes,
          WAITING_PERMISSION_MINUTES.min,
          WAITING_PERMISSION_MINUTES.max
        ),
        stuckMinutes: clampIntLocal(draft.alertRules.stuckMinutes, STUCK_MINUTES.min, STUCK_MINUTES.max),
        dedupeMinutes: clampIntLocal(draft.alertRules.dedupeMinutes, DEDUPE_MINUTES.min, DEDUPE_MINUTES.max)
      },
      webhook: { ...draft.webhook, url: webhookUrl }
    }
    setSaveError(null)
    setSaving(true)
    try {
      const saved = await window.panel.saveSettings(payload)
      onSaved(saved)
    } catch (e) {
      setSaveError(formatIpcError(e))
    } finally {
      setSaving(false)
    }
  }

  const testWebhook = async (): Promise<void> => {
    if (testingWebhook) return
    const url = draft.webhook.url.trim()
    if (!draft.webhook.type || !url) {
      setTestResult({ ok: false, text: '请先选择类型并填写地址' })
      return
    }
    if (!isValidWebhookUrl(url)) {
      setTestResult({ ok: false, text: 'Webhook URL 需以 http:// 或 https:// 开头' })
      return
    }
    setTestResult(null)
    setTestingWebhook(true)
    try {
      const r = await window.panel.testWebhook({ ...draft.webhook, url })
      setTestResult(
        r.ok ? { ok: true, text: '发送成功' } : { ok: false, text: `发送失败：${r.error ?? '未知错误'}` }
      )
    } catch (e) {
      setTestResult({ ok: false, text: `发送失败：${formatIpcError(e)}` })
    } finally {
      setTestingWebhook(false)
    }
  }

  const setDefault = async (agent: AgentKind, providerId: string): Promise<void> => {
    if (defaultBusy) return
    if (!window.confirm('“设为默认”会修改 cc-switch 与全局 ~/.claude / ~/.codex 配置，确定继续？')) return
    setModelMsg(null)
    setDefaultBusy(true)
    try {
      const r = await window.panel.setDefaultProvider(agent, providerId)
      setModelMsg(
        r.ok
          ? { ok: true, text: '已设为默认（原配置已备份）' }
          : { ok: false, text: `失败：${r.error ?? '未知错误'}` }
      )
    } catch (e) {
      setModelMsg({ ok: false, text: `失败：${formatIpcError(e)}` })
    } finally {
      setDefaultBusy(false)
    }
  }

  const refreshProviders = async (): Promise<void> => {
    if (refreshingProviders) return
    setModelMsg(null)
    setRefreshingProviders(true)
    try {
      await window.panel.refreshProviders()
    } catch (e) {
      setModelMsg({ ok: false, text: `刷新失败：${formatIpcError(e)}` })
    } finally {
      setRefreshingProviders(false)
    }
  }

  const startUpgrade = async (agent: AgentKind): Promise<void> => {
    if (upgrading !== null || nodeUnavailable) return
    if (!window.confirm('升级会执行 npm i -g @latest，仅对新会话生效。确定升级？')) return
    setUpgradeError(null)
    setUpgradeOutput('')
    setUpgrading(agent)
    try {
      const r = await window.panel.upgradeAgent(agent)
      setUpgrading(null)
      if (r.ok === false) {
        setUpgradeError(r.error ?? '升级失败')
      } else {
        setUpgradeError(null)
      }
    } catch (e) {
      setUpgrading(null)
      setUpgradeError(formatIpcError(e))
    }
  }

  const checkVersions = async (): Promise<void> => {
    if (checking || nodeUnavailable) return
    setVersionMsg(null)
    setChecking(true)
    try {
      await window.panel.checkVersions()
    } catch (e) {
      setVersionMsg({ ok: false, text: `检查失败：${formatIpcError(e)}` })
    } finally {
      setChecking(false)
    }
  }

  const revealAppData = async (): Promise<void> => {
    if (!appInfo) return
    setRevealError(null)
    try {
      await window.panel.revealPath(appInfo.paths.appData)
    } catch (e) {
      setRevealError(formatIpcError(e))
    }
  }

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose()
      }}
    >
      <div className="modal" style={{ width: 760 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>设置</h2>
        <div className="tabs" role="tablist">
          {(
            [
              ['alerts', '告警'],
              ['queue', '队列'],
              ['models', '模型配置'],
              ['versions', '版本管理'],
              ['integrations', '集成状态'],
              ['general', '常规']
            ] as [Tab, string][]
          ).map(([k, label]) => (
            <div
              key={k}
              className={`tab ${tab === k ? 'active' : ''}`}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {label}
            </div>
          ))}
        </div>

        {tab === 'alerts' && (
          <div>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label className="row">
                等待确认超时（分钟）
                <input
                  className="input"
                  type="number"
                  min={WAITING_PERMISSION_MINUTES.min}
                  max={WAITING_PERMISSION_MINUTES.max}
                  style={{ width: 72 }}
                  value={draft.alertRules.waitingPermissionMinutes}
                  onChange={(e) =>
                    updateRules({
                      waitingPermissionMinutes: clampIntLocal(
                        Number(e.target.value),
                        WAITING_PERMISSION_MINUTES.min,
                        WAITING_PERMISSION_MINUTES.max
                      )
                    })
                  }
                />
              </label>
              <label className="row">
                疑似卡住（分钟）
                <input
                  className="input"
                  type="number"
                  min={STUCK_MINUTES.min}
                  max={STUCK_MINUTES.max}
                  style={{ width: 72 }}
                  value={draft.alertRules.stuckMinutes}
                  onChange={(e) =>
                    updateRules({
                      stuckMinutes: clampIntLocal(Number(e.target.value), STUCK_MINUTES.min, STUCK_MINUTES.max)
                    })
                  }
                />
              </label>
              <label className="row">
                去重窗口（分钟）
                <input
                  className="input"
                  type="number"
                  min={DEDUPE_MINUTES.min}
                  max={DEDUPE_MINUTES.max}
                  style={{ width: 72 }}
                  value={draft.alertRules.dedupeMinutes}
                  onChange={(e) =>
                    updateRules({
                      dedupeMinutes: clampIntLocal(Number(e.target.value), DEDUPE_MINUTES.min, DEDUPE_MINUTES.max)
                    })
                  }
                />
              </label>
            </div>
            <div className="section-title">事件 × 渠道开关</div>
            <table className="matrix">
              <thead>
                <tr>
                  <th>事件</th>
                  {CHANNELS.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ALERT_TYPES.map((t) => (
                  <tr key={t.key}>
                    <td>{t.label}</td>
                    {CHANNELS.map((c) => (
                      <td key={c.key}>
                        <input
                          type="checkbox"
                          aria-label={`${t.label} - ${c.label}`}
                          checked={draft.alertRules.channels[t.key][c.key]}
                          onChange={() => toggleChannel(t.key, c.key)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="section-title">Webhook</div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <select
                className="input"
                value={draft.webhook.type ?? ''}
                onChange={(e) => updateWebhook({ type: parseWebhookType(e.target.value) })}
              >
                <option value="">不启用</option>
                <option value="dingtalk">钉钉</option>
                <option value="feishu">飞书</option>
                <option value="wecom">企业微信</option>
              </select>
              <input
                className="input"
                style={{ flex: 1, minWidth: 280 }}
                type="text"
                maxLength={MAX_WEBHOOK_URL_LENGTH}
                spellCheck={false}
                placeholder="机器人 Webhook URL"
                value={draft.webhook.url}
                onChange={(e) => updateWebhook({ url: e.target.value })}
              />
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                type="password"
                autoComplete="off"
                maxLength={MAX_WEBHOOK_SECRET_LENGTH}
                placeholder="签名密钥（钉钉/飞书可选）"
                value={draft.webhook.secret}
                onChange={(e) => updateWebhook({ secret: e.target.value })}
              />
              <button className="btn" disabled={testingWebhook} onClick={() => void testWebhook()}>
                {testingWebhook ? '发送中…' : '发送测试'}
              </button>
            </div>
            {testResult && (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 12,
                  color: testResult.ok ? '#3fb950' : '#f85149'
                }}
              >
                {testResult.text}
              </div>
            )}
          </div>
        )}

        {tab === 'queue' && (
          <div>
            <div className="field">
              <label>并发上限（仅限制运行中/待确认的任务，空闲会话不占名额）</label>
              <input
                className="input"
                type="number"
                min={MAX_CONCURRENT.min}
                max={MAX_CONCURRENT.max}
                style={{ width: 100 }}
                value={draft.maxConcurrent}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    maxConcurrent: clampIntLocal(Number(e.target.value), MAX_CONCURRENT.min, MAX_CONCURRENT.max)
                  }))
                }
              />
            </div>
            <div className="dim">保存后立即按新上限调度排队任务。</div>
          </div>
        )}

        {tab === 'models' && (
          <div>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">
                {providers
                  ? providers.fromCache
                    ? '来自缓存（cc-switch 暂不可用）'
                    : `实时读取自 cc-switch${providers.fetchedAt ? ' · ' + new Date(providers.fetchedAt).toLocaleTimeString() : ''}`
                  : '尚未读取 Provider 信息'}
              </span>
              <button
                className="btn"
                style={{ marginLeft: 'auto' }}
                disabled={refreshingProviders}
                onClick={() => void refreshProviders()}
              >
                {refreshingProviders ? '刷新中…' : '刷新'}
              </button>
            </div>
            {(['claude', 'codex'] as AgentKind[]).map((agent) => {
              const list = providerList.filter((p) => p.appType === agent)
              return (
                <div key={agent}>
                  <div className="section-title">{agent === 'claude' ? 'Claude' : 'Codex'}</div>
                  {list.length === 0 && <div className="dim">（无可用 provider）</div>}
                  {list.map((p) => (
                    <div key={p.id} className="provider-row">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div>
                          <b>{p.name}</b> {p.isCurrent && <span className="chip">当前默认</span>}
                        </div>
                        <div className="dim">
                          倍率 {p.costMultiplier} · 模型 {p.models.join(', ') || '—'}
                        </div>
                      </div>
                      <button
                        className="btn"
                        disabled={p.isCurrent || defaultBusy}
                        onClick={() => void setDefault(agent, p.id)}
                      >
                        {defaultBusy ? '处理中…' : '设为默认'}
                      </button>
                    </div>
                  ))}
                </div>
              )
            })}
            {modelMsg && (
              <div style={{ marginTop: 6, color: modelMsg.ok ? '#3fb950' : '#f85149' }}>{modelMsg.text}</div>
            )}
          </div>
        )}

        {tab === 'versions' && (
          <div>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">npm registry：{appInfo?.registry ?? '—'}</span>
              <button
                className="btn"
                style={{ marginLeft: 'auto' }}
                disabled={checking || nodeUnavailable}
                title={nodeUnavailable ? '未检测到可用的 Node.js / npm' : undefined}
                onClick={() => void checkVersions()}
              >
                {checking ? '检查中…' : '检查更新'}
              </button>
            </div>
            {nodeUnavailable && (
              <div style={{ color: '#d29922', fontSize: 12, marginBottom: 8 }}>
                未检测到可用的 Node.js / npm，无法检查更新或升级。
              </div>
            )}
            {versions.length === 0 && <div className="dim">（暂无版本信息）</div>}
            {versions.map((v) => (
              <div key={v.agent} className="provider-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>
                    <b>{v.agent === 'claude' ? 'Claude Code' : 'Codex'}</b>{' '}
                    <span className="dim">{v.packageName}</span>
                  </div>
                  <div className="dim">
                    本地 {v.localVersion ?? '未知'} · 最新 {v.latestVersion ?? '未知'}
                    {v.updateAvailable && <span style={{ color: '#d29922' }}> · 有新版本</span>}
                    {v.error && <span style={{ color: '#f85149' }}> · 检查失败：{v.error}</span>}
                  </div>
                </div>
                <button
                  className="btn primary"
                  disabled={upgrading !== null || !v.localVersion || nodeUnavailable}
                  title={
                    nodeUnavailable
                      ? '未检测到可用的 Node.js / npm'
                      : !v.localVersion
                        ? '未检测到本地版本'
                        : undefined
                  }
                  onClick={() => void startUpgrade(v.agent)}
                >
                  {upgrading === v.agent ? '升级中…' : '一键升级'}
                </button>
              </div>
            ))}
            {versionMsg && (
              <div style={{ color: versionMsg.ok ? '#3fb950' : '#f85149', marginTop: 6 }}>
                {versionMsg.text}
              </div>
            )}
            {upgradeError && <div style={{ color: '#f85149', marginTop: 6 }}>{upgradeError}</div>}
            {upgradeOutput && (
              <div className="pre" style={{ marginTop: 8 }}>
                {upgradeOutput}
              </div>
            )}
            <div className="dim" style={{ marginTop: 6 }}>
              升级仅对新会话生效，正在运行或空闲的旧会话不受影响。
            </div>
          </div>
        )}

        {tab === 'integrations' && (
          <div>
            <div className="kv">
              <span>Claude 钩子模式</span>
              <span>
                {appInfo
                  ? appInfo.hooksMode === 'global'
                    ? '全局 settings.json（已备份）'
                    : '独立 --settings 文件'
                  : '—'}
              </span>
            </div>
            <div className="kv">
              <span>钩子接收地址</span>
              <span>{appInfo?.hookUrl ?? '—'}</span>
            </div>
            <div className="kv">
              <span>Codex 通知</span>
              <span>每个会话独立 CODEX_HOME + notify</span>
            </div>
            <div className="kv">
              <span>cc-switch</span>
              <span>{providers ? (providers.fromCache ? '缓存快照' : '已连接') : '—'}</span>
            </div>
            <div className="kv">
              <span>Node.js</span>
              <span style={{ color: appInfo ? (appInfo.nodeAvailable ? '#3fb950' : '#d29922') : undefined }}>
                {appInfo ? (appInfo.nodeAvailable ? '可用' : '未检测到') : '—'}
              </span>
            </div>
            <div className="kv">
              <span>数据目录</span>
              <span>{appInfo?.paths.appData ?? '—'}</span>
            </div>
            {appInfo && !appInfo.nodeAvailable && (
              <div style={{ color: '#d29922', fontSize: 12, marginTop: 8 }}>
                未检测到可用的 Node.js / npm：版本检查与一键升级不可用，请确认已安装 Node.js 并加入 PATH。
              </div>
            )}
            <div className="pre" style={{ marginTop: 8 }}>
              {appInfo ? JSON.stringify(appInfo.paths, null, 2) : '—'}
            </div>
            {revealError && (
              <div style={{ color: '#f85149', fontSize: 12, marginTop: 6 }}>{revealError}</div>
            )}
            <button className="btn" style={{ marginTop: 8 }} disabled={!appInfo} onClick={() => void revealAppData()}>
              打开数据目录
            </button>
          </div>
        )}

        {tab === 'general' && (
          <div>
            <label className="row">
              <input
                type="checkbox"
                checked={draft.closeToTray}
                onChange={(e) => setDraft((d) => ({ ...d, closeToTray: e.target.checked }))}
              />{' '}
              关闭窗口时最小化到托盘
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.launchOnStartup}
                onChange={(e) => setDraft((d) => ({ ...d, launchOnStartup: e.target.checked }))}
              />{' '}
              开机自启
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.soundEnabled}
                onChange={(e) => setDraft((d) => ({ ...d, soundEnabled: e.target.checked }))}
              />{' '}
              提示音总开关
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              主题
              <select
                className="input"
                value={draft.theme}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, theme: e.target.value === 'light' ? 'light' : 'dark' }))
                }
              >
                <option value="dark">深色</option>
                <option value="light">浅色（预留）</option>
              </select>
            </label>
          </div>
        )}

        {saveError && (
          <div style={{ color: '#f85149', fontSize: 12, marginTop: 12 }}>{saveError}</div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button className="btn" disabled={saving} onClick={onClose}>
            关闭
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  )
}
