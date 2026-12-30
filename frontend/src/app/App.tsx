import { uiText } from '../shared/i18n.ts'
import { label, useTeam } from '../features/team/team'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen, Braces, CircleAlert, CircleCheck, ClipboardList, CloudOff, FileText, LayoutDashboard, Moon,
  KeyRound, RefreshCw, Settings2, Smartphone, Sun, Workflow, X,
} from '../components/icons'
import type {DebugSelection} from '../features/case-debug/client'
import Overview from '../pages/Overview'
import type { TutorialTour } from '../pages/tutorialGuides'
import { apiSections, type ApiNavigationGuard } from '../features/api-testing/navigation'
import { BrandMark } from '../components/ui'
import { scroller } from '../shared/scroll'
import { desktop, syncDesktopTheme } from '../shared/desktop.ts'
import { shortId, statusLabel } from '../shared/format'
import { parseRoute, routeHash, sameRoute, transition, type Route } from './router'
import type { LiveEvent, RunProgress, View } from './types'
import {
  api, LOCAL_BACKEND_ADDRESS, type CaseRecord, type DriverKind, type PlanRecord, type ProviderConfig, type ProviderPreset, type RunSummary,
} from '../shared/api'

// Share sidebar imports between React.lazy and pointer or keyboard navigation intent.
const routeLoaders = {
  team: () => import('../features/team/TeamPage'),
  cases: () => import('../pages/Cases'),
  plans: () => import('../pages/Plans'),
  reports: () => import('../pages/Reports'),
  devices: () => import('../features/devices/Devices'),
  settings: () => import('../pages/Settings'),
  'api-testing': () => import('../features/api-testing/ApiWorkspace'),
  tutorial: () => import('../pages/Tutorial'),
}
const Cases = lazy(routeLoaders.cases)
const TeamPage = lazy(routeLoaders.team)
const Plans = lazy(routeLoaders.plans)
const Reports = lazy(routeLoaders.reports)
const Devices = lazy(routeLoaders.devices)
const Settings = lazy(routeLoaders.settings)
const ApiWorkspace = lazy(routeLoaders['api-testing'])
const Tutorial = lazy(routeLoaders.tutorial)
const TutorialGuide = lazy(() => import('../pages/TutorialGuide'))
// Defer overlays and details until their controls are used.
const ReportPage = lazy(() => import('../pages/ReportPage'))
const CaseEditor = lazy(() => import('../features/cases/CaseEditor'))
const CaseDebugPanel = lazy(() => import('../features/case-debug/CaseDebugPanel'))

// Start loading the intended sidebar destination before click without warming every page at startup.
function preloadView(view: View) {
  if (view !== 'overview') void routeLoaders[view]().catch(() => { /* Let navigation surface a load failure. */ })
}

type NavItem = { key: View; label: string; icon: typeof LayoutDashboard }
// The main group follows the testing flow (write → plan → run → review); tools sit apart from it.
const navGroups: { label: string; items: NavItem[] }[] = [
  { label: uiText("测试流程"), items: [
    { key: 'overview', label: uiText("工作台"), icon: LayoutDashboard },
    { key: 'cases', label: uiText("用例管理"), icon: ClipboardList },
    { key: 'plans', label: uiText("测试计划"), icon: Workflow },
    { key: 'reports', label: uiText("运行报告"), icon: FileText },
  ] },
  { label: uiText("工具"), items: [
    { key: 'team', label: label('团队协作', 'Team'), icon: KeyRound },
    { key: 'api-testing', label: uiText("API 测试"), icon: Braces },
    { key: 'devices', label: uiText("Android 设备"), icon: Smartphone },
    { key: 'tutorial', label: uiText("教程"), icon: BookOpen },
    { key: 'settings', label: uiText("系统设置"), icon: Settings2 },
  ] },
]
const navItems = navGroups.flatMap(group => group.items)

type Theme = 'light' | 'dark'
// Prefer a saved theme and fall back to the system color scheme.
const initialTheme = (): Theme => {
  const saved = localStorage.getItem('autorush-theme')
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

// Coordinate console navigation, shared records, live run events, and the active page.
export default function App() {
  const { team, canDesign } = useTeam()
  // Keep host device controls local and hide unavailable team destinations.
  const visible = (key: View) => key === 'team' ? !!team : key === 'devices' ? !team : key !== 'api-testing' || canDesign
  const [debugSelection,setDebugSelection]=useState<DebugSelection|null>(null)
  const [debugOpen,setDebugOpen]=useState<boolean | null>(null)
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash))
  const [guideSession, setGuideSession] = useState<{ tour: TutorialTour; index: number } | 'returning' | null>(null)
  const routeRef = useRef(route)
  const renderedRoute = useRef(route)
  const pageContent = useRef<HTMLElement>(null)
  const scrollTarget = useRef<Route | null>(null)
  const apiGuard=useRef<ApiNavigationGuard>(null)
  const navigationIndex=useRef<number>(typeof history.state?.autorushIndex==='number'?history.state.autorushIndex:0)
  const restoringHistory=useRef(false),bypassPopGuard=useRef(false),afterHistoryRestore=useRef<(()=>void)|null>(null)
  // Let the API workspace intercept navigation away from unsaved requests.
  const registerApiGuard=useCallback((guard:ApiNavigationGuard)=>{apiGuard.current=guard},[])
  const [cases, setCases] = useState<CaseRecord[]>([])
  const [plans, setPlans] = useState<PlanRecord[]>([])
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [providerPresets, setProviderPresets] = useState<ProviderPreset[]>([])
  const [providerConfigs, setProviderConfigs] = useState<ProviderConfig[]>([])
  const [connected, setConnected] = useState(false)
  const [loading, setLoading] = useState(false)
  const [newCasePlatform,setNewCasePlatform]=useState<DriverKind>('web')
  const activeCases=useMemo(() => cases.filter(item=>!item.archived_at),[cases])
  const [events, setEvents] = useState<LiveEvent[]>([])
  const [progress, setProgress] = useState<RunProgress | null>(null)
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [notice, setNotice] = useState<{ text: string; error: boolean; leaving?: boolean } | null>(null)

  useEffect(() => {
    if (!connected || routeRef.current.view !== 'overview' || typeof requestIdleCallback !== 'function') return
    // Warm the two editor destinations after the overview is usable and the renderer is idle.
    const idle = requestIdleCallback(() => {
      if (routeRef.current.view !== 'overview') return
      preloadView('cases')
      preloadView('api-testing')
    })
    return () => cancelIdleCallback(idle)
  }, [connected])
  // Replace the current toast with a new success or error message.
  const notify = (text: string, error = false) => setNotice({ text, error })
  // Plays the exit animation first; the toast unmounts on its `animationend`.
  const dismissNotice = useCallback(() => setNotice(current => current && (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? null : { ...current, leaving: true })), [])
  // Keep the 30 newest events at the top of the activity feed.
  const pushEvent = (event: LiveEvent) => setEvents(current => [event, ...current].slice(0, 30))
  // Keep the panel mounted after first use so closing it preserves active debug tracking.
  const openDebug = (selection: DebugSelection | null) => {
    setDebugSelection(selection)
    setDebugOpen(true)
  }

  // Check for unsaved requests before updating history and animating the route.
  const go = useCallback((next: Route, options: { replace?: boolean;bypassApiGuard?:boolean } = {}) => {
    const from = routeRef.current
    if (sameRoute(from, next)) return
    if(from.view==='api-testing'&&next.view!=='api-testing'&&apiGuard.current&&!options.bypassApiGuard){apiGuard.current(()=>go(next,{...options,bypassApiGuard:true}));return}
    if(!options.replace)navigationIndex.current+=1
    history[options.replace ? 'replaceState' : 'pushState']({autorushIndex:navigationIndex.current}, '', routeHash(next))
    routeRef.current = next
    scrollTarget.current = from.view !== next.view || next.view === 'reports' ? next : null
    transition(from, next, () => setRoute(next))
  }, [])

  // Visit a guide destination without adding intermediate tour stops to browser history.
  const showGuideStep = (tour: TutorialTour, index: number) => {
    setGuideSession({ tour, index })
    go(tour.steps[index].route, { replace: true })
  }

  // Return to the tutorial and restore focus to the guide entry button.
  const closeGuide = () => {
    setGuideSession('returning')
    go({ view: 'tutorial' }, { replace: true })
  }
  useLayoutEffect(() => {
    // Reset the new page after it commits. The report list restores its own saved offset.
    if (scrollTarget.current !== route) return
    scrollTarget.current = null
    if (route.view !== 'reports' || route.id) scroller()?.scrollTo({ top: 0 })
  }, [route])
  useLayoutEffect(() => {
    const previous = renderedRoute.current
    renderedRoute.current = route
    const switchedPage = previous.view !== route.view
    const switchedSection = previous.id !== route.id && (route.view === 'api-testing' || route.view === 'settings')
    if ((!switchedPage && !switchedSection) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Animate the committed content so loading and rendering can finish before the entrance starts.
    const target = switchedPage ? pageContent.current : pageContent.current?.querySelector('[data-route-section]:not([hidden])')
    const entrance = target?.animate?.([
      { opacity: 0.72, translate: '0 4px' },
      { opacity: 1, translate: 'none' },
    ], { id: 'page-entrance', duration: 160, easing: 'cubic-bezier(.2, .7, .2, 1)' })
    return () => entrance?.cancel()
  }, [route])
  useEffect(() => {
    if (!location.hash) history.replaceState({autorushIndex:navigationIndex.current}, '', routeHash(routeRef.current))
    else if(typeof history.state?.autorushIndex!=='number')history.replaceState({autorushIndex:navigationIndex.current},'',location.href)
    // Restore history while unsaved API edits are resolved, then replay the approved move.
    const onPop = (event:PopStateEvent) => {
      const targetIndex=typeof event.state?.autorushIndex==='number'?event.state.autorushIndex:navigationIndex.current-1
      if(restoringHistory.current){restoringHistory.current=false;navigationIndex.current=targetIndex;const action=afterHistoryRestore.current;afterHistoryRestore.current=null;action?.();return}
      const next = parseRoute(location.hash), from = routeRef.current
      const delta=targetIndex-navigationIndex.current
      if(from.view==='api-testing'&&next.view!=='api-testing'&&apiGuard.current&&!bypassPopGuard.current&&delta!==0){
        restoringHistory.current=true;history.go(-delta)
        apiGuard.current(()=>{/* Replay the approved history move once. */ const proceed=()=>{bypassPopGuard.current=true;history.go(delta)};if(restoringHistory.current)afterHistoryRestore.current=proceed;else proceed()})
        return
      }
      bypassPopGuard.current=false;navigationIndex.current=targetIndex
      setGuideSession(null)
      routeRef.current = next
      scrollTarget.current = null
      transition(from, next, () => setRoute(next))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('autorush-theme', theme)
    syncDesktopTheme(theme)
  }, [theme])
  // Switch color schemes with an optional view transition.
  const changeTheme = (next: Theme) => {
    if (next === theme) return
    if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setTheme(next); return }
    document.documentElement.dataset.nav = 'theme'
    void document.startViewTransition(() => { document.documentElement.dataset.theme = next; setTheme(next) }).finished.finally(() => { delete document.documentElement.dataset.nav })
  }

  // Check backend availability and refresh the records shared across console pages.
  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      await api.health()
      const [nextCases, nextPlans, nextRuns, nextPresets, nextProviderConfigs] = await Promise.all([
        api.cases(true), api.plans(), api.runSummaries(), api.providerPresets(), api.providerConfigs(),
      ])
      setCases(nextCases); setPlans(nextPlans); setRuns(nextRuns)
      setProviderPresets(nextPresets); setProviderConfigs(nextProviderConfigs); setConnected(true)
    } catch (error) { setConnected(false); notify(error instanceof Error ? error.message : uiText("加载失败"), true) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    let disposed = false
    let reconnect: number | undefined
    let closeSocket: (() => void) | undefined
    let failures = 0
    // Update the console from live run events and reconnect when the stream closes.
    const connect = () => {
      closeSocket = api.watchEvents(event => {
        if (event.type === 'run.started') {
          setProgress({ runId: event.payload.run_id, completed: 0, total: event.payload.case_count })
          setNotice({ text: uiText("测试开始：{0} 个用例", event.payload.case_count), error: false })
          pushEvent({ id: event.id, at: event.created_at, tone: 'info', text: uiText("运行 #{0} 开始 · {1} 个用例", shortId(event.payload.run_id), event.payload.case_count) })
        } else if (event.type === 'case.completed') {
          const status = statusLabel[event.payload.status] ?? event.payload.status
          setProgress({ runId: event.payload.run_id, completed: event.payload.completed, total: event.payload.total })
          setNotice({ text: uiText("执行进度 {0}/{1} · {2}", event.payload.completed, event.payload.total, status), error: false })
          pushEvent({ id: event.id, at: event.created_at, tone: event.payload.status === 'passed' ? 'passed' : 'failed', text: uiText("用例完成 {0}/{1} · {2}", event.payload.completed, event.payload.total, status) })
        } else if(event.type==='agent.run.failed') {
          setProgress(null)
          setNotice({text:uiText("模型执行中断，报告未能保存；请恢复执行状态查看原因。"),error:true})
        } else if (event.type === 'report.ready') {
          setProgress(null)
          setNotice({ text: uiText("报告 {0} 已生成", shortId(event.payload.run_id)), error: false })
          pushEvent({ id: event.id, at: event.created_at, tone: event.payload.status === 'passed' ? 'passed' : 'failed', text: uiText("报告 #{0} 已生成 · {1}", shortId(event.payload.run_id), statusLabel[event.payload.status] ?? event.payload.status) })
          void refresh()
        }
      }, () => {
        if (disposed) return
        setConnected(false)
        setProgress(null)
        reconnect = window.setTimeout(connect, Math.min(15_000, 1_000 * 2 ** Math.min(failures++, 4)))
      }, () => {
        if (disposed) return
        if (failures) {
          void refresh()
          if (api.getOperatorToken()) {
            void api.operatorSession().then(session => {
              if (!disposed) api.setOperatorToken(session.operator_token)
            }).catch(() => { /* Privileged actions can retry local authorization. */ })
          }
        }
        failures = 0
      })
    }
    connect()
    return () => { disposed = true; if (reconnect) window.clearTimeout(reconnect); closeSocket?.() }
  }, [refresh])
  useEffect(() => { if (!notice || notice.leaving) return; const timeout = window.setTimeout(dismissNotice, 5000); return () => window.clearTimeout(timeout) }, [notice, dismissNotice])

  // Open a top-level page without carrying over detail or edit state.
  const navigate = (next: View) => go({ view: next })
  // Obtain and store a local operator token for privileged actions.
  const authorizeLocal=async()=>{api.setOperatorToken((await api.operatorSession()).operator_token)}
  // Run a mutation, report its outcome, and refresh the shared records on success.
  const action = async (fn: () => Promise<unknown>, success: string): Promise<boolean> => {
    try { await fn(); notify(success); await refresh(); return true }
    catch (error) { notify(error instanceof Error ? error.message : uiText("操作失败"), true); return false }
  }
  const counts: Partial<Record<View, number>> = useMemo(() => ({
    cases: activeCases.filter(item => item.status === 'draft').length,
    plans: plans.filter(item => item.status === 'draft').length,
  }), [activeCases, plans])
  const view = visible(route.view) ? route.view : 'overview'
  const page = navItems.find(item => item.key === view)?.label
  const editingCase = canDesign && view === 'cases' && route.edit ? cases.find(item => item.id === route.id) : undefined
  const creatingCase = canDesign && view === 'cases' && route.id === 'new'
  const crumb = view === 'reports' && route.id ? `#${shortId(route.id)}`
    : view === 'api-testing' ? apiSections.find(([key]) => key === (route.id ?? 'workbench'))?.[1] ?? null
    : view === 'plans' && route.id === 'executions' ? uiText("执行状态")
    : creatingCase ? uiText("新建") : editingCase ? uiText("编辑") : null

  // Name the window after the current page so the taskbar and Alt+Tab show where the console is.
  useEffect(() => {
    document.title = [crumb, page, 'AutoRush AITester'].filter(Boolean).join(' · ')
  }, [crumb, page])

  // Desktop shortcuts: F5 / Ctrl+R refresh data instead of reloading the page; Ctrl+, opens settings.
  const shortcuts = useRef({ refresh, navigate })
  shortcuts.current = { refresh, navigate }
  useEffect(() => {
    if (!desktop) return
    const onKey = (event: KeyboardEvent) => {
      const accel = event.ctrlKey || event.metaKey
      if (event.key === 'F5' || (accel && !event.shiftKey && event.key.toLowerCase() === 'r')) {
        event.preventDefault()
        void shortcuts.current.refresh()
      } else if (accel && event.key === ',') {
        event.preventDefault()
        shortcuts.current.navigate('settings')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const caseEditor = (creatingCase || editingCase) && <Suspense fallback={<div className="page-loading" aria-busy="true" />}><CaseEditor
    key={editingCase ? `${editingCase.id}-${editingCase.version}` : `new-${newCasePlatform}`}
    initial={editingCase} initialPlatform={newCasePlatform} providers={providerConfigs}
    onDebug={(read,sessionId)=>openDebug({read,sessionId,source:editingCase,saved:false})}
    onCancel={() => go({ view: 'cases', id: editingCase?.id }, { replace: true })}
    onSave={async payload => {
      let saved: CaseRecord | undefined
      const ok = await action(async () => {
        if (editingCase) { await authorizeLocal(); saved = await api.updateCase(editingCase.id, editingCase.version, payload) }
        else saved = await api.createCase(payload)
      }, editingCase ? uiText("用例已保存为草稿") : uiText("用例草稿已创建"))
      if (ok) go({ view: 'cases', id: saved?.id }, { replace: true })
    }} /></Suspense>

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><BrandMark /><div><strong>AutoRush</strong><span>AI Tester</span></div></div>
      <nav>{navGroups.map(group => <div key={group.label} className="nav-group" role="group" aria-label={group.label}>
        <span className="nav-group-label" aria-hidden="true">{group.label}</span>
        {group.items.filter(item => visible(item.key)).map(item => <a key={item.key} href={routeHash({ view: item.key })} aria-label={item.label} aria-current={view === item.key ? 'page' : undefined}
          className={view === item.key ? 'nav-item active' : 'nav-item'} title={item.label}
          onPointerEnter={() => preloadView(item.key)} onFocus={() => preloadView(item.key)}
          onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return; event.preventDefault(); navigate(item.key) }}>
          {view === item.key && <span className="nav-indicator" aria-hidden="true" />}
          <item.icon size={17} />
          <span className="nav-text">{item.label}</span>
          {Boolean(counts[item.key]) && <span className="nav-count" aria-hidden="true">{counts[item.key]}</span>}
        </a>)}
      </div>)}</nav>
      <div className="sidebar-bottom">
        <div className={`backend-card ${connected ? 'online' : 'offline'}`}>
          <span className="backend-pulse" />
          <div><strong>{connected ? (team ? label('团队服务在线', 'Team online') : uiText("本地后端在线")) : uiText("后端未连接")}</strong>
            <span className="mono" title={team?.username}>{team?.username ?? LOCAL_BACKEND_ADDRESS}</span></div>
        </div>
        <div className="sidebar-version mono">{desktop?.version ? uiText('v{0} · 桌面版', desktop.version) : team ? 'v0.1 · team' : 'v0.1 · local dev'}</div>
      </div>
    </aside>

    <div className="workspace">
      <header className="topbar">
        <div className="breadcrumbs">
          {team ? <button className="text-button team-current" onClick={() => navigate('team')} title={team.project.name}>{team.project.name}</button> : 'AutoRush'}<span>/</span>
          {crumb ? <a href={routeHash({ view })} onClick={event => { event.preventDefault(); go({ view }) }}>{page}</a> : <strong>{page}</strong>}
          {crumb && <><span>/</span><strong className={view === 'reports' ? 'mono' : undefined}>{crumb}</strong></>}
        </div>
        <div className="topbar-actions">
          {progress && <div className="run-progress" title={uiText("运行 #{0}", shortId(progress.runId))}>
            <span className="run-progress-label"><span className="live-dot" />{uiText("运行中 ")}{progress.completed}/{progress.total}</span>
            <span className="run-progress-track"><span style={{ transform: `scaleX(${progress.total ? progress.completed / progress.total : 0})` }} /></span>
          </div>}
          <span className={`connection ${connected ? 'online' : 'offline'}`}>{connected ? <CircleCheck size={14} /> : <CloudOff size={14} />}{connected ? uiText("已连接") : uiText("未连接")}</span>
          <button className="icon-button" aria-label={uiText("切换主题")} title={theme === 'dark' ? uiText("浅色模式") : uiText("深色模式")} onClick={() => changeTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
          <button className="icon-button" aria-label={uiText("刷新数据")} title={uiText("刷新数据")} onClick={() => void refresh()} disabled={loading}><RefreshCw size={16} className={loading ? 'spinning' : ''} /></button>
        </div>
      </header>
      <div className="main-scroll" id="main-scroll">
      <main ref={pageContent} className={view === 'cases' ? 'main-content fill' : view === 'api-testing' ? 'main-content api-main-content' : 'main-content'}>
        <Suspense fallback={<div className="page-loading" aria-busy="true" />}>
          {view === 'team' && <TeamPage plans={plans} />}
          {view === 'overview' && <Overview cases={activeCases} plans={plans} runs={runs} events={events} onNavigate={navigate} onNewCase={() => { setNewCasePlatform('web'); go({ view: 'cases', id: 'new' }) }} onOpenRun={id => go({ view: 'reports', id })} />}
          {view === 'cases' && <Cases cases={cases} selectedId={creatingCase ? null : route.id ?? null} editor={caseEditor || null}
            onImported={refresh}
            onDebug={item=>openDebug({/* Supply the saved case as the debug input. */ read:()=>item,source:item,saved:true,sessionId:crypto.randomUUID()})}
            onDebugHistory={()=>openDebug(null)}
            onSelect={id => go({ view: 'cases', id: id ?? undefined }, { replace: true })}
            onCreate={platform => { setNewCasePlatform(platform); go({ view: 'cases', id: 'new' }, { replace: true }) }}
            onEdit={item => go({ view: 'cases', id: item.id, edit: true }, { replace: true })}
            onArchive={async id=>{await action(async()=>{await authorizeLocal();return api.archiveCase(id)},uiText("用例已删除，可在已删除列表恢复"))}}
            onRestore={async id=>{await action(async()=>{await authorizeLocal();return api.restoreCase(id)},uiText("用例已恢复"))}}
            onApprove={async id => { await action(async () => {
              if (team) await authorizeLocal()
              return api.approveCase(id, team ? cases.find(item => item.id === id)?.version : undefined)
            }, uiText("用例已批准")) }} />}
          {view === 'plans' && <Plans plans={plans} cases={cases} runs={runs} section={route.id}
            onNavigate={id => { if (routeRef.current.view === 'plans') go({view:'plans', id}) }}
            onSave={async (plan, payload) => {
              if (plan) await authorizeLocal()
              const saved = plan ? await api.updatePlan(plan.id, plan.version, payload) : await api.createPlan(payload)
              await refresh()
              notify(!plan ? uiText("计划已创建") : saved.id !== plan.id ? uiText("已创建计划修订草稿") : uiText("计划已保存"))
              return saved
            }}
            onReady={async id => { await action(async()=>{await authorizeLocal();return api.readyPlan(id)}, uiText("计划已就绪")) }}
            onRun={async id => { await action(async()=>{await authorizeLocal();return api.runPlan(id)}, uiText("运行完成，报告已保存")) }} />}
          {view === 'reports' && (route.id
            ? <ReportPage key={route.id} id={route.id} runs={runs} plans={plans} cases={cases}
                onBack={() => go({ view: 'reports' })}
                onOpen={id => go({ view: 'reports', id }, { replace: true })}
                onDownload={async (id, format) => { try { await api.downloadReport(id, format) } catch (error) { notify(error instanceof Error ? error.message : uiText("下载失败"), true) } }} />
            : <Reports runs={runs} plans={plans} onOpen={id => go({ view: 'reports', id })} onDownload={async (id, format) => { try { await api.downloadReport(id, format) } catch (error) { notify(error instanceof Error ? error.message : uiText("下载失败"), true) } }} />)}
          {view === 'devices' && <Devices />}
          {view === 'tutorial' && <Tutorial onNavigate={go} onStartGuide={tour => showGuideStep(tour, 0)} focusGuideEntry={guideSession === 'returning'} />}
          {view === 'api-testing' && <ApiWorkspace section={route.id} onNavigate={id=>go({view:'api-testing',id})} onGuardChange={registerApiGuard} onCaseCreated={async id=>{await refresh();go({view:'cases',id},{bypassApiGuard:true})}}/>}
          {view === 'settings' && <Settings section={route.id} onSection={id => go({ view: 'settings', id })} theme={theme} onTheme={changeTheme} presets={providerPresets} configs={providerConfigs} onCreate={payload => action(() => api.createProviderConfig(payload), uiText("模型配置已保存"))} onPreflight={async id => { try { const result = await api.preflightProvider(id); notify(result.secret_available ? uiText("本地预检查通过，尚未联网") : result.messages.join(' '), !result.secret_available); return result } catch (error) { notify(error instanceof Error ? error.message : uiText("预检查失败"), true); return null } }} />}
        </Suspense>
      </main>
      </div>
    </div>
    {guideSession && guideSession !== 'returning' && <Suspense fallback={null}>
      <TutorialGuide tour={guideSession.tour} index={guideSession.index} onStep={index => showGuideStep(guideSession.tour, index)} onClose={closeGuide} />
    </Suspense>}
    {debugOpen !== null && <Suspense fallback={null}>
      <CaseDebugPanel open={debugOpen} selection={debugSelection} plans={plans} onClose={()=>setDebugOpen(false)}/>
    </Suspense>}
    {notice && <div role="status" className={`toast${notice.error ? ' error' : ''}${notice.leaving ? ' leaving' : ''}`}
      onAnimationEnd={event => { if (event.animationName === 'toast-out') setNotice(null) }}>
      {notice.error ? <CircleAlert size={17} /> : <CircleCheck size={17} />}
      <span>{notice.text}</span>
      <button onClick={dismissNotice} aria-label={uiText("关闭提示")}><X size={14} /></button>
    </div>}
  </div>
}
