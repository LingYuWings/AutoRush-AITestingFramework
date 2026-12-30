// Show assignments, revision decisions and discussion inside the selected case.
import { useEffect, useState } from 'react'
import type { CaseRecord } from '../../shared/api'
import { date } from '../../shared/format'
import type { Member } from './session'
import { label as t, teamRequest, useTask, useTeam } from './team'

const actions = {
  submit: t('提交评审', 'Submit for review'), changes: t('退回修改', 'Request changes'),
  approve: t('批准', 'Approve'), comment: t('评论', 'Comment'), assign: t('指派', 'Assign'),
}
interface Activity {
  id: number; action: keyof typeof actions; version: number; text: string; actor: string
  assignee: string | null; created_at: string
}

// Resolve decisions against this revision only, while retaining prior comments for context.
export default function Review({ item, onApprove }: { item: CaseRecord; onApprove: () => Promise<void> }) {
  const { team, canDesign, canReview, role } = useTeam()
  const { busy, error, perform } = useTask()
  const [members, setMembers] = useState<Member[]>([])
  const [history, setHistory] = useState<Activity[]>([])
  const [text, setText] = useState('')
  const [failure, setFailure] = useState('')
  const [revision, refresh] = useState(0)
  const path = 'cases/' + item.id + '/activity'
  useEffect(() => {
    let active = true
    void Promise.all([teamRequest<Activity[]>(path), teamRequest<Member[]>('members')]).then(([events, people]) => {
      if (active) { setHistory(events); setMembers(people); setFailure('') }
    }).catch(err => { if (active) setFailure(String(err)) })
    return () => { active = false }
  }, [path, revision])
  const latest = [...history].reverse()
  const assignee = latest.find(event => event.action === 'assign')?.assignee
  const decision = latest.find(event => event.version === item.version && ['submit', 'changes', 'approve'].includes(event.action))
  const pending = decision?.action === 'submit'
  const draft = item.status === 'draft'
  // Always send the displayed revision so a stale tab cannot review an unseen edit.
  function act(action: keyof typeof actions, name?: string) {
    void perform(async () => {
      if (action === 'approve') { await onApprove(); refresh(revision + 1); return }
      const payload = { version: item.version, action, assignee: name || null, text: action === 'assign' ? '' : text }
      setHistory(await teamRequest<Activity[]>(path, 'POST', payload))
      if (action !== 'assign') setText('')
    })
  }
  return <section className="team-stack team-review">
    <div className="team-row"><h3>{t('评审与分配', 'Review and assignment')} · v{item.version}</h3>
      {pending && <span className="badge">{t('待审核', 'Pending review')}</span>}
      <button className="text-button" onClick={() => refresh(revision + 1)}>{t('刷新记录', 'Refresh activity')}</button>
    </div>
    {role !== 'viewer' && !item.archived_at ? <>
      <label className="team-row">{t('负责人', 'Assigned to')}
        <select disabled={busy} value={assignee ?? ''} onChange={e => act('assign', e.target.value)}>
          <option value="">{t('未分配', 'Unassigned')}</option>
          {members.filter(m => m.role !== 'viewer').map(m => <option key={m.username}>{m.username}</option>)}
        </select>
      </label>
      <textarea aria-label={t('评审意见', 'Review notes')} rows={2} value={text} maxLength={2000}
        onChange={e => setText(e.target.value)} placeholder={t('输入评论或退回原因', 'Add a comment or reason for requesting changes')} />
      <div className="team-row">
        <button className="secondary-button" disabled={busy || !text.trim()} onClick={() => act('comment')}>{actions.comment}</button>
        {draft && canDesign && !pending && <button className="primary-button" disabled={busy} onClick={() => act('submit')}>{actions.submit}</button>}
        {draft && pending && canReview && <>
          <button className="secondary-button" disabled={busy || !text.trim()} onClick={() => act('changes')}>{actions.changes}</button>
          {decision.actor !== team?.username && <button className="primary-button" disabled={busy || !!text.trim()} onClick={() => act('approve')}>{actions.approve}</button>}
        </>}
      </div>
      {draft && pending && decision.actor === team?.username && <p className="muted">{t('请由另一位审核者批准此版本。', 'A different reviewer must approve this revision.')}</p>}
    </> : <p>{t('负责人', 'Assigned to')} · {assignee || '—'}</p>}
    {(error || failure) && <p className="text-fail" role="alert">{error || failure}</p>}
    <ol className="team-history">{latest.map(entry => <li key={entry.id}>
      <strong>{entry.actor}</strong> · {actions[entry.action]} {entry.action === 'assign' && (entry.assignee || '—')}
      <span className="muted"> · v{entry.version} · {date(entry.created_at)}</span>
      {entry.text && <p>{entry.text}</p>}
    </li>)}</ol>
  </section>
}
