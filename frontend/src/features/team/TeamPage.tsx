// Manage workspace membership, account security, external destinations and CI bindings.
import { useEffect, useState } from 'react'
import { PageHeader } from '../../components/ui'
import { date, shortId } from '../../shared/format'
import type { PlanRecord } from '../../shared/api'
import { changeProject, clearSession, type Member, type Role } from './session'
import { Credentials, NewWorkspace } from './TeamGate'
import { label as t, logout, roles, teamRequest, useTask, useTeam } from './team'

const providers = { 'github-actions': 'GitHub Actions', jenkins: 'Jenkins', 'gitlab-ci': 'GitLab CI' }
interface Binding { id: string; provider: keyof typeof providers; plan_id: string; created_at: string }
interface Job extends Binding { build_id: string; state: string; run_id?: string }
type PipelineList = { tokens: Binding[]; jobs: Job[] }

interface Task { id: string; title: string; version: number; assignee: string | null; action: string | null }

// Link directly to assigned drafts and pending reviews in this project.
function Inbox() {
  const [items, setItems] = useState<Task[]>([])
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void teamRequest<Task[]>('inbox').then(rows => {
      if (current) { setItems(rows); setError('') }
    }).catch(err => { if (current) setError(String(err)) })
    return () => { current = false }
  }, [revision])
  return <section className="surface team-stack">
    <div className="team-row"><h2>{t('我的任务', 'My tasks')} · {items.length}</h2>
      <button className="text-button" onClick={() => refresh(revision + 1)}>{t('刷新任务', 'Refresh tasks')}</button>
    </div>
    {error ? <p role="alert" className="text-fail">{error}</p> : !items.length &&
      <p className="muted">{t('暂无分配给你的草稿或待审用例。', 'No assigned drafts or pending reviews.')}</p>}
    {items.map(item => <div key={item.id} className="team-line">
      <a className="text-button" href={'#/cases/' + item.id}>{item.title} · v{item.version}</a>
      <span>{item.action === 'submit' ? t('待审核', 'Pending review') : item.action === 'changes'
        ? t('待修改', 'Changes requested') : t('草稿', 'Draft')}</span>
      <span className="muted">{item.assignee || t('未分配', 'Unassigned')}</span>
    </div>)}
  </section>
}

// Restrict new pipeline credentials to one ready plan and show the secret only on creation.
function Pipelines({ plans }: { plans: PlanRecord[] }) {
  const [data, setData] = useState<PipelineList>()
  const [secret, setSecret] = useState('')
  const [revision, refresh] = useState(0)
  const [failure, setFailure] = useState('')
  const { busy, error, perform } = useTask()
  const ready = plans.filter(plan => plan.status === 'ready')
  useEffect(() => {
    let active = true
    void teamRequest<PipelineList>('ci-tokens').then(value => {
      if (active) { setData(value); setFailure('') }
    }).catch(err => { if (active) setFailure(String(err)) })
    return () => { active = false }
  }, [revision])
  return <section className="surface team-stack">
    <div className="team-row"><h2>{t('流水线触发', 'Pipeline triggers')}</h2>
      <button className="text-button" onClick={() => refresh(revision + 1)}>{t('刷新', 'Refresh')}</button></div>
    <p className="muted">{t('每个令牌只能运行一个就绪计划。将它保存为流水线密钥 AUTORUSH_CI_TOKEN。', 'Each token can run one ready plan. Save it as the AUTORUSH_CI_TOKEN pipeline secret.')}</p>
    {ready.length > 0 ? <form className="team-row" onSubmit={event => {
      event.preventDefault()
      const payload = Object.fromEntries(new FormData(event.currentTarget))
      void perform(async () => {
        setSecret((await teamRequest<{ token: string }>('ci-tokens', 'POST', payload)).token)
        refresh(revision + 1)
      })
    }}>
      <select name="provider" aria-label={t('CI 平台', 'CI provider')}>{Object.entries(providers).map(([value, name]) =>
        <option key={value} value={value}>{name}</option>)}</select>
      <select name="plan_id" aria-label={t('就绪计划', 'Ready plan')}>{ready.map(plan =>
        <option key={plan.id} value={plan.id}>{plan.name} · v{plan.version} · {shortId(plan.id)}</option>)}</select>
      <button className="primary-button" disabled={busy || !!secret}>{t('生成令牌', 'Issue token')}</button>
    </form> : <p>{t('请先完成计划预检查。', 'Mark a plan ready to issue a token.')}</p>}
    {secret && <div className="team-secret">
      <strong>{t('仅显示一次，请立即保存', 'Shown once. Save it now.')}</strong>
      <input aria-label={t('新令牌', 'New token')} value={secret} readOnly onFocus={e => e.currentTarget.select()} />
      <button className="secondary-button" onClick={() => setSecret('')}>{t('已保存，隐藏', 'Saved, hide')}</button>
    </div>}
    {(error || failure) && <p className="text-fail" role="alert">{error || failure}</p>}
    {data?.tokens.map(item => <div className="team-line" key={item.id}>
      <span>{providers[item.provider]} · {ready.find(plan => plan.id === item.plan_id)?.name} · #{shortId(item.id)}</span>
      <span className="muted">{date(item.created_at)}</span>
      <button className="text-button" disabled={busy} onClick={() => {
        if (window.confirm(t('撤销令牌后无法继续触发或查询任务。', 'Revoke access to triggering and polling jobs?'))) {
          void perform(async () => { await teamRequest('ci-tokens/' + item.id, 'DELETE'); setSecret(''); refresh(revision + 1) })
        }
      }}>{t('撤销', 'Revoke')}</button>
    </div>)}
    {!!data?.jobs.length && <h3>{t('最近构建', 'Recent builds')}</h3>}
    {data?.jobs.map(job => <div className="team-line" key={job.id}>
      <span>{providers[job.provider]} · {job.build_id}</span>
      <span>{job.state}</span>
      {job.run_id && <a className="text-button" href={'#/reports/' + job.run_id}>{t('查看报告', 'Report')}</a>}
    </div>)}
  </section>
}

// Let administrators grant existing accounts access without sharing account credentials.
function People() {
  const { team, role } = useTeam()
  const { busy, error, perform } = useTask()
  const [people, setPeople] = useState<Member[]>([])
  const [username, setUsername] = useState('')
  const [created, setCreated] = useState('')
  const [failure, setFailure] = useState('')
  useEffect(() => { void teamRequest<Member[]>('members').then(setPeople).catch(err => setFailure(String(err))) }, [])
  // Refresh the roster from the server's authoritative response after a change.
  function update(name: string, next: Role | null) {
    void perform(async () => {
      setPeople(await teamRequest<Member[]>('members', 'PUT', { username: name, role: next }))
      setUsername('')
      setCreated('')
      if (name === team?.username) window.location.reload()
    })
  }
  const choices = Object.entries(roles).map(([value, title]) => <option key={value} value={value}>{title}</option>)
  return <section className="surface team-stack">
    <h2>{t('项目成员', 'Project members')} · {people.length}</h2>
    {team?.platform_admin && <details><summary>{t('创建团队账号', 'Create a team account')}</summary>
      <Credentials creating onSuccess={name => { setUsername(name); setCreated(name) }} />
    </details>}
    {created && <p role="status">{created} · {t('账号已创建，请分配项目角色。', 'Account created. Assign a project role.')}</p>}
    {role === 'admin' && <form className="team-row" onSubmit={event => {
      event.preventDefault()
      update(username, new FormData(event.currentTarget).get('role') as Role)
    }}>
      <input required aria-label={t('成员账号', 'Member username')} value={username} onChange={e => setUsername(e.target.value)}
        placeholder={t('已有账号', 'Existing username')} maxLength={48} />
      <select aria-label={t('项目角色', 'Project role')} name="role" defaultValue="viewer">{choices}</select>
      <button className="primary-button" disabled={busy}>{t('分配角色', 'Assign role')}</button>
    </form>}
    <p className="muted">{t('设计者编写和运行用例，审核者审批并预检查计划。管理员拥有两种权限，只读成员可查阅用例和报告。', 'Designers author and run tests. Reviewers approve cases and ready plans. Admins can do both. Viewers can read cases and reports.')}</p>
    {(failure || error) && <p className="text-fail" role="alert">{failure || error}</p>}
    {people.map(person => <div className="team-line" key={person.username}>
      <strong>{person.username}</strong>
      {role === 'admin' ? <>
        <select aria-label={person.username} disabled={busy} value={person.role} onChange={event => {
          if (person.username !== team?.username || window.confirm(t('确定更改自己的权限？', 'Change your own permissions?'))) update(person.username, event.target.value as Role)
        }}>{choices}</select>
        <button disabled={busy} className="text-button" onClick={() => {
          if (window.confirm(t('从当前项目移除成员？', 'Remove this member from this project?'))) update(person.username, null)
        }}>{t('移除', 'Remove')}</button>
      </> : <span>{roles[person.role]}</span>}
    </div>)}
  </section>
}

// Group project and account controls in one accessible sidebar destination.
export default function TeamPage({ plans }: { plans: PlanRecord[] }) {
  const { team, role } = useTeam()
  const { busy, error, perform } = useTask()
  if (!team) return null
  return <>
    <PageHeader title={team.project.name} description={team.username + ' · ' + roles[team.project.role]}
      actions={<><button className="secondary-button" onClick={() => changeProject('')}>{t('切换项目', 'Switch project')}</button>
        <button className="secondary-button" disabled={busy} onClick={() => void perform(logout)}>{t('退出登录', 'Sign out')}</button></>} />
    <div className="team-layout">
      <div className="team-stack">
        {role !== 'viewer' && <Inbox />}
        <People />
        {role === 'admin' && <Pipelines plans={plans} />}
      </div>
      <aside className="team-stack">
        <section className="surface team-stack">
          <h2>{t('项目空间', 'Workspace')}</h2>
          <code>{team.project.id}</code>
          <p className="muted">{t('当前项目使用独立数据、环境和报告，仅开放 Web 与 API 执行。', 'This project has separate data, environments and reports. Web and API execution are available.')}</p>
          {team.platform_admin && <NewWorkspace />}
        </section>
        <section className="surface team-stack">
          <h2>{t('账号安全', 'Account security')}</h2>
          <form className="team-stack" onSubmit={event => {
            event.preventDefault()
            const payload = Object.fromEntries(new FormData(event.currentTarget))
            void perform(async () => { await teamRequest('password', 'PUT', payload); clearSession() })
          }}>
            <input required aria-label={t('新密码', 'New password')} placeholder={t('新密码，至少 12 个字符', 'New password, 12+ characters')}
              name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} />
            <button disabled={busy} className="secondary-button">{t('修改密码并重新登录', 'Change password and sign in again')}</button>
          </form>
          {error && <p className="text-fail" role="alert">{error}</p>}
        </section>
        <section className="surface team-stack">
          <h2>{t('外部集成', 'Integrations')}</h2>
          <p>{t('在运行报告中预览摘要、创建缺陷并查询通知回执。由主机管理员配置目标。', 'Preview summaries, file defects and check notification receipts in a report. The host administrator provisions destinations.')}</p>
          <a className="text-button" href="#/reports">{t('查看报告', 'View reports')}</a>
        </section>
      </aside>
    </div>
  </>
}
