// Select a team project before mounting any console pages or event subscriptions.
import { useEffect, useState, type ReactNode } from 'react'
import { BrandMark } from '../../components/ui'
import { api } from '../../shared/api'
import { switchUiLanguage, uiLanguage } from '../../shared/i18n'
import { changeProject, restoreSession, selectLinkedProject, signIn, type Profile, type Project } from './session'
import { label as t, logout, roles, Team, teamRequest, useTask } from './team'
import './team.css'

// Collect only a display name and switch into the newly created project.
export function NewWorkspace() {
  const { busy, error, perform } = useTask()
  return <form className="team-row" onSubmit={event => {
    event.preventDefault()
    const name = new FormData(event.currentTarget).get('name')
    void perform(async () => changeProject((await teamRequest<Project>('projects', 'POST', { name })).id))
  }}>
    <input name="name" required maxLength={80} placeholder={t('项目名称', 'Project name')} aria-label={t('项目名称', 'Project name')} />
    <button className="primary-button" disabled={busy}>{t('创建项目', 'Create project')}</button>
    {error && <p className="text-fail" role="alert">{error}</p>}
  </form>
}

// Collect credentials without retaining them in component state or URLs.
export function Credentials({ creating = false, onSuccess }: { creating?: boolean; onSuccess: (name: string) => void }) {
  const { busy, error, perform } = useTask()
  return <form className="team-stack" onSubmit={event => {
    event.preventDefault()
    const form = event.currentTarget
    const fields = Object.fromEntries(new FormData(form))
    void perform(async () => {
      if (creating) {
        const result = await teamRequest<{username: string}>('users', 'POST', fields)
        form.reset()
        onSuccess(result.username)
      } else {
        const result = await teamRequest<{token: string}>('login', 'POST', fields)
        signIn(result.token)
        onSuccess(String(fields.username))
      }
    })
  }}>
    <label className="field"><span>{t('用户名', 'Username')}</span>
      <input required name="username" minLength={2} maxLength={48} autoComplete="username" placeholder="alex.chen" />
    </label>
    <label className="field"><span>{creating ? t('初始密码', 'Initial password') : t('密码', 'Password')}</span>
      <input required name="password" type="password" minLength={12} maxLength={256}
        autoComplete={creating ? 'new-password' : 'current-password'} placeholder={t('至少 12 个字符', 'At least 12 characters')} />
    </label>
    {error && <p className="text-fail" role="alert">{error}</p>}
    <button disabled={busy} className="primary-button">{creating ? t('创建账号', 'Create account') : t('登录', 'Sign in')}</button>
  </form>
}

// Restore the tab session only for an explicitly team-enabled backend.
export default function TeamGate({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<'loading' | 'local' | 'login' | 'projects'>('loading')
  const [profile, setProfile] = useState<Profile>()
  const [current, setCurrent] = useState<Project>()
  const [attempt, retry] = useState(0)
  const [message, setMessage] = useState('')
  const { error, perform } = useTask()
  useEffect(() => {
    let active = true
    // Keep the personal workspace free of any user or project assumptions.
    async function load() {
      setMessage('')
      const health = await api.health()
      if (!active) return
      if (!health.team) return setMode('local')
      const session = restoreSession()
      if (!session.token) return setMode('login')
      const me = await teamRequest<Profile>('me')
      if (active) {
        setProfile(me)
        const linked = new URLSearchParams(window.location.search).get('project')
        const selected = me.projects.find(item => item.id === (linked ?? session.project))
        if (linked && selected) selectLinkedProject(selected.id)
        setCurrent(selected)
        setMode('projects')
      }
    }
    void load().catch(err => { if (active) setMessage(String(err)) })
    return () => { active = false }
  }, [attempt])
  useEffect(() => {
    if (!current) return
    // Drop a stale view after a project role is withdrawn or changed in another session.
    const validate = () => void teamRequest<Profile>('me').then(me => {
      if (me.projects.find(p => p.id === current.id)?.role !== current.role) window.location.reload()
    }).catch(() => { /* Normal requests handle authentication expiry. */ })
    const timer = window.setInterval(validate, 30000)
    window.addEventListener('focus', validate)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', validate) }
  }, [current])
  if (mode === 'local') return <>{children}</>
  if (profile && current) return <Team.Provider value={{ ...profile, project: current }}>{children}</Team.Provider>
  if (!message && mode === 'loading') return <div className="page-loading" aria-busy="true" />
  return <main className="team-entry">
    <section className="surface team-stack">
      <div className="team-row"><BrandMark /><strong>AutoRush</strong>
        <button className="text-button" onClick={() => switchUiLanguage(uiLanguage === 'en' ? 'zh-CN' : 'en')}>
          {uiLanguage === 'en' ? '中文' : 'English'}
        </button>
      </div>
      {message ? <><p role="alert">{message}</p><button className="secondary-button" onClick={() => retry(attempt + 1)}>{t('重试', 'Retry')}</button></>
        : profile ? <>
          <h1>{t('选择项目', 'Choose a project')}</h1>
          <p className="muted">{profile.username}</p>
          {profile.projects.map(p => <button key={p.id} className="secondary-button team-choice" onClick={() => changeProject(p.id)}>
            {p.name}<span className="muted">{roles[p.role]}</span>
          </button>)}
          {profile.platform_admin ? <NewWorkspace /> : !profile.projects.length && <p>{t('暂无项目，请联系项目管理员添加成员权限。', 'Ask a project administrator to add your account.')}</p>}
          <div className="team-row"><button className="text-button" onClick={() => retry(attempt + 1)}>{t('刷新项目', 'Refresh projects')}</button>
            <button className="text-button" onClick={() => void perform(logout)}>{t('退出登录', 'Sign out')}</button></div>
          {error && <p className="text-fail" role="alert">{error}</p>}
        </> : <>
          <h1>{t('登录团队工作台', 'Team sign-in')}</h1>
          <Credentials onSuccess={() => retry(attempt + 1)} />
        </>}
    </section>
  </main>
}
