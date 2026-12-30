import { uiText } from '../shared/i18n.ts'
import Delivery from '../features/team/Delivery'
import { useTeam } from '../features/team/team'
import {lazy,memo,Suspense,useEffect,useMemo,useState} from 'react'
import {ArrowLeft,ChevronLeft,ChevronRight,Download,FileText,KeyRound} from '../components/icons'
import {api,ApiRequestError,type CaseRecord,type PlanRecord,type ResultStatus,type RunRecord,type RunSummary} from '../shared/api'
import {EmptyState,ResultBar,StatusBadge} from '../components/ui'
import {countStatuses,date,resultOrder,shortId,statusLabel} from '../shared/format'
import StepScreenshot from '../components/StepScreenshot'
import AgentTrace from '../features/runs/AgentTrace'
import {ApiEvidence} from '../features/api-testing/ResponsePanel'

type CaseResult=RunRecord['cases'][number]
// Load the model output viewer only when a report's transcript is requested.
const AgentLiveDialog = lazy(() => import('../features/runs/AgentLiveDialog'))

// Render the raw step evidence only while its disclosure is open.
function RawEvidence({value}:{value:unknown}) {
  const [open,setOpen]=useState(false)
  return <details className="raw-evidence" onToggle={event=>setOpen(event.currentTarget.open)}><summary>{uiText("原始证据 JSON")}</summary>{open&&<pre className="evidence-preview">{JSON.stringify(value,null,2)}</pre>}</details>
}

// Show a case result and optionally limit its visible steps to issues.
const CaseSection = memo(function CaseSection({item,index,title,authEpoch,onlyIssues}:{item:CaseResult;index:number;title:string;authEpoch:number;onlyIssues:boolean}) {
  const issueSteps=item.steps.filter(step=>step.status!=='passed')
  const steps=onlyIssues?issueSteps:item.steps
  const issues=issueSteps.length
  return <section className={`report-case report-case-${item.status}`} id={`case-${index}`}>
    <header className="report-case-heading">
      <span className="report-case-index mono">{String(index+1).padStart(2,'0')}</span>
      <div><h3>{title}</h3><p>{item.steps.length}{uiText(" 个步骤")}{issues>0&&<> · <span className="text-fail">{issues}{uiText(" 个未通过")}</span></>}</p></div>
      <StatusBadge status={item.status}/>
    </header>
    {steps.length?<ol className="timeline">{steps.map((step,i)=><li className={`timeline-step step-${step.status}`} key={`${step.order}-${i}`}>
      <span className="timeline-node" aria-hidden="true"/>
      <div className="timeline-body">
        <div className="timeline-title"><span className="mono">{String(step.order).padStart(2,'0')}</span><strong>{step.intent}</strong><StatusBadge status={step.status}/></div>
        {step.detail&&<p className="timeline-detail">{step.detail}</p>}
        {step.assertions.length>0&&<ul className="timeline-assertions">{step.assertions.map((assertion,k)=><li key={k}>{assertion}</li>)}</ul>}
        {step.evidence&&<StepScreenshot key={authEpoch} evidence={step.evidence}/>}
        {step.evidence&&<AgentTrace evidence={step.evidence} authEpoch={authEpoch}/>}
        {Boolean(step.evidence?.api)&&<ApiEvidence value={step.evidence.api}/>}
        {step.evidence&&Object.keys(step.evidence).length>0&&<RawEvidence value={step.evidence}/>}
      </div>
    </li>)}</ol>:<p className="quiet-note report-case-empty">{uiText("所有步骤均已通过。")}</p>}
  </section>
})

// Display a run report with per-case evidence, filters, and export actions.
export default function ReportPage({id,runs,plans,cases,onBack,onOpen,onDownload}:{
  id:string;runs:RunSummary[];plans:PlanRecord[];cases:CaseRecord[]
  onBack:()=>void;onOpen:(id:string)=>void;onDownload:(id:string,format:'json'|'html'|'junit')=>Promise<void>
}) {
  const { team } = useTeam()
  const index=runs.findIndex(run=>run.id===id)
  const [run,setRun]=useState<RunRecord|null>(null)
  const [loadState,setLoadState]=useState<'loading'|'missing'|'error'|'ready'>('loading')
  const [loadError,setLoadError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const plan=plans.find(item=>item.id===run?.plan_id)
  const [authEpoch,setAuthEpoch]=useState(0)
  const [connecting,setConnecting]=useState(false)
  const [error,setError]=useState('')
  const [outputId,setOutputId]=useState<string|null>(null)
  const [onlyIssues,setOnlyIssues]=useState(false)
  const {counts, issueSteps, stepTotal}=useMemo(()=>{
    let issues=0, total=0
    for (const item of run?.cases??[]) {
      total+=item.steps.length
      for (const step of item.steps) if (step.status!=='passed') issues+=1
    }
    return {counts:countStatuses(run?.cases??[]),issueSteps:issues,stepTotal:total}
  },[run])
  const caseTitles=useMemo(()=>new Map(cases.map(item=>[item.id,item.title])),[cases])
  // Prefer the recorded title, then fall back to the saved case or its short ID.
  const caseTitle=(item:CaseResult)=>item.title||caseTitles.get(item.case_id)||shortId(item.case_id)
  useEffect(()=>{
    const abort=new AbortController()
    void api.run(id,abort.signal).then(value=>{
      if (abort.signal.aborted) return
      setRun(value)
      setLoadState('ready')
    }).catch(cause=>{
      if (abort.signal.aborted) return
      setLoadError(cause instanceof Error ? cause.message : String(cause))
      setLoadState(cause instanceof ApiRequestError && cause.status===404 ? 'missing' : 'error')
    })
    return ()=>abort.abort()
  },[id,attempt])
  useEffect(()=>{
    // Return to the report list on Escape outside editable controls.
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||outputId===id||(event.target as HTMLElement).closest('input,textarea,select,[contenteditable]'))return
      onBack()
    }
    window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey)
  },[id,onBack,outputId])
  // Refresh local authorization and reload evidence that needs operator access.
  const connect=async()=>{setConnecting(true);setError('');try{api.setOperatorToken((await api.operatorSession()).operator_token);setAuthEpoch(v=>v+1)}catch(cause){setError(cause instanceof Error?cause.message:uiText("本地连接失败"))}finally{setConnecting(false)}}

  const back=<button className="back-link" onClick={onBack}><ArrowLeft size={15}/>{uiText("运行报告")}</button>
  if(!run) return <div className="report-page">{back}<section className="surface">{loadState==='missing'
    ?<EmptyState icon={FileText} title={uiText("找不到这份报告")} description={uiText("批次 #{0} 不存在或已被清理。", shortId(id))}/>
    :loadState==='error' ? <p role="alert" className="inline-alert error">{loadError} <button type="button" className="text-button" onClick={()=>{setLoadState('loading');setAttempt(value=>value+1)}}>{uiText('重试')}</button></p>
    :<div className="page-loading" aria-busy="true"/>}</section></div>

  const passRate=run.cases.length?Math.round(counts.passed/run.cases.length*100):0
  const newer=runs[index-1],older=index<0?undefined:runs[index+1]
  return <div className="report-page">
    <div className="report-nav">
      {back}
      {index>=0&&<div className="report-pager">
        <button className="icon-button" disabled={!newer} onClick={()=>newer&&onOpen(newer.id)} aria-label={uiText("较新的报告")} title={uiText("较新的报告")}><ChevronLeft size={16}/></button>
        <span className="num">{index+1} / {runs.length}</span>
        <button className="icon-button" disabled={!older} onClick={()=>older&&onOpen(older.id)} aria-label={uiText("较早的报告")} title={uiText("较早的报告")}><ChevronRight size={16}/></button>
      </div>}
    </div>

    <header className={`report-hero hero-${run.status}`}>
      <div className="report-hero-main">
        <p className="eyebrow mono">#{shortId(run.id)} · {date(run.created_at)}{plan&&<> · {plan.environment}</>}</p>
        <h1>{plan?.name??uiText("测试运行")}</h1>
        <div className="report-hero-actions">
          <button type="button" className="primary-button" aria-haspopup="dialog" onClick={()=>setOutputId(run.id)}>{uiText('查看模型原文')}</button>
          <div className="report-downloads">{(['json','html','junit'] as const).map(format=><button key={format} className="download-chip" onClick={()=>void onDownload(run.id,format)}><Download size={12}/>{format.toUpperCase()}</button>)}</div>
          <button className="text-button" disabled={connecting} onClick={()=>void connect()}><KeyRound size={13}/>{connecting?uiText("连接中…"):authEpoch?uiText("已连接本地执行"):uiText("连接本地执行以查看截图")}</button>
        </div>
      </div>
      <div className="report-score">
        <span className="report-score-label">{uiText("用例通过率")}</span>
        <strong className="num">{passRate}<em>%</em></strong>
        <StatusBadge status={run.status}/>
      </div>
    </header>
    {outputId===run.id&&<Suspense fallback={null}><AgentLiveDialog executionId={run.id} source="report" initialFilter="output" onClose={()=>setOutputId(null)}/></Suspense>}

    {team && <Delivery key={run.id} run={run} />}
    <section className="report-stats" aria-label={uiText("结果统计")}>
      <ResultBar items={run.cases}/>
      <dl>
        <div><dt>{uiText("用例")}</dt><dd className="num">{run.cases.length}</dd></div>
        <div><dt>{uiText("执行步骤")}</dt><dd className="num">{stepTotal}</dd></div>
        {resultOrder.map(key=><div key={key} className={`stat-${key}${counts[key]?'':' is-zero'}`}><dt>{statusLabel[key]}</dt><dd className="num">{counts[key]}</dd></div>)}
      </dl>
    </section>

    {error&&<p role="alert" className="inline-alert error page-alert">{error}</p>}
    {run.termination_reason&&<p role="status" className="inline-alert warn page-alert">{uiText("结束原因：")}{run.termination_reason}</p>}

    <div className={run.cases.length>1?'report-body has-index':'report-body'}>
      {run.cases.length>1&&<nav className="report-index" aria-label={uiText("用例目录")}>
        <p>{uiText("用例目录")}</p>
        {run.cases.map((item,i)=><a key={item.case_id+i} href={`#case-${i}`} onClick={event=>{event.preventDefault();document.getElementById(`case-${i}`)?.scrollIntoView({behavior:'smooth',block:'start'})}}>
          <span className={`run-status-dot dot-${item.status as ResultStatus}`}/><span>{caseTitle(item)}</span>
        </a>)}
      </nav>}
      <div className="report-cases">
        {issueSteps>0&&<label className="check-line report-filter"><input type="checkbox" checked={onlyIssues} onChange={event=>setOnlyIssues(event.target.checked)}/>{uiText("只看未通过的步骤（")}{issueSteps}）</label>}
        {run.cases.map((item,i)=><CaseSection key={item.case_id+i} item={item} index={i} title={caseTitle(item)} authEpoch={authEpoch} onlyIssues={onlyIssues}/>)}
      </div>
    </div>
  </div>
}
