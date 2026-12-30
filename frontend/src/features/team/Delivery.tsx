// Preview safe report summaries, confirm outbound actions and follow their delivery receipts.
import { useEffect, useState } from 'react'
import { date } from '../../shared/format'
import type { RunRecord } from '../../shared/api'
import { label as t, teamRequest, useTask, useTeam } from './team'

const names = { jira: 'Jira', github: 'GitHub Issues', zentao: t('禅道', 'ZenTao'),
  feishu: t('飞书', 'Feishu'), dingtalk: t('钉钉', 'DingTalk'), wecom: t('企业微信', 'WeCom'), email: t('邮件', 'Email') }
const states = { delivered: t('已送达', 'Delivered'), sending: t('发送中', 'Sending'),
  failed: t('失败', 'Failed'), unknown: t('结果未知', 'Unknown') }
type Target = keyof typeof names
interface Destination { target: Target; automatic: boolean }
interface Receipt { target: Target; state: keyof typeof states; reference: string; updated_at: string; actor: string }
interface Details { preview: string; receipts: Receipt[] }

// Send only on explicit confirmation and offer a retry after failure or an interrupted delivery.
export default function Delivery({ run }: { run: RunRecord }) {
  const { canReview } = useTeam()
  const { busy, error, perform } = useTask()
  const [data, setData] = useState<Details>()
  const [targets, setTargets] = useState<Destination[]>([])
  const [failure, setFailure] = useState('')
  const [attempt, reload] = useState(0)
  const path = 'runs/' + run.id + '/delivery'
  useEffect(() => {
    let active = true
    let timer: number | undefined
    // Stop polling once all receipts reach a terminal state.
    async function load() {
      const [destinations, details] = await Promise.all([
        teamRequest<Destination[]>('integrations'), teamRequest<Details>(path),
      ])
      if (!active) return
      setData(details)
      setTargets(destinations)
      setFailure('')
      if (details.receipts.some(row => row.state === 'sending')) timer = window.setTimeout(() => reload(attempt + 1), 1200)
    }
    void load().catch(err => { if (active) setFailure(String(err)) })
    return () => { active = false; window.clearTimeout(timer) }
  }, [attempt, path])
  const all = new Set([...targets.map(item => item.target), ...(data?.receipts.map(row => row.target) ?? [])])
  return <details className="surface team-delivery">
    <summary>{t('缺陷与通知', 'Defects and notifications')} · {data?.receipts.length ?? 0}</summary>
    <div className="team-stack">
      {data && <pre>{data.preview}</pre>}
      {!failure && !targets.length && <p>{t('项目尚未配置外部目标。', 'No external destinations are configured.')}</p>}
      {(error || failure) && <p className="text-fail" role="alert">{error || failure}</p>}
      {Array.from(all).map(target => {
        const config = targets.find(item => item.target === target)
        const receipt = data?.receipts.find(row => row.target === target)
        const defect = ['github', 'jira', 'zentao'].includes(target)
        const action = receipt ? t('重试', 'Retry') : defect ? t('创建缺陷', 'File defect') : t('发送摘要', 'Send summary')
        const canSend = config && canReview && (!defect || run.status !== 'passed')
          && (!receipt || ['failed', 'unknown'].includes(receipt.state))
        return <div className="team-line" key={target}>
          <strong>{names[target]} {config?.automatic && t('· 自动', '· Auto')}</strong>
          {receipt && <span>{states[receipt.state]} {receipt.reference} · {receipt.actor} · {date(receipt.updated_at)}</span>}
          {canSend && <button className="secondary-button" disabled={busy} onClick={() => {
            const warning = receipt ? t('请先确认外部系统未收到，以免重复发送。', 'Check for an existing delivery before retrying.') : ''
            if (window.confirm([names[target] + ' · ' + action, data?.preview, warning].join('\n\n'))) {
              void perform(async () => {
                await teamRequest(path + '/' + target + (receipt ? '?retry=true' : ''), 'POST')
                reload(attempt + 1)
              })
            }
          }}>{action}</button>}
        </div>
      })}
      <button className="text-button" onClick={() => reload(attempt + 1)}>{t('刷新回执', 'Refresh receipts')}</button>
    </div>
  </details>
}
