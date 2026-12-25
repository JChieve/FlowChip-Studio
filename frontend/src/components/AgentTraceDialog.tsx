import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Bot, CheckCircle2, CircleAlert, Cpu, FileSearch, Loader2, ShieldCheck,
  Workflow, Waves, X, ArrowDownToLine, Pause, Wrench, ArrowDown, ChartNoAxesCombined } from 'lucide-react';
import { subscribeRunEvents } from '../api';
import { buildTrace, duration, statuses, type TraceEvent, type TraceNode } from '../utils/agentTrace';
import '../styles/agentTrace.css';

const icons = { main: Bot, cad: Cpu, simulation: Waves, review: FileSearch, audit: ShieldCheck,
  analysis: ChartNoAxesCombined, build_cad: Wrench, submit_simulation: Waves };

function Connectors({ previous, current }: { previous: TraceNode[]; current: TraceNode[] }) {
  return <svg className="at-lines" viewBox="0 0 400 36" preserveAspectRatio="none" aria-hidden="true">
    {current.map((node, j) => node.parents.map(parent => {
      const i = previous.findIndex(p => p.id === parent);
      if (i < 0) return null;
      const x = 400 * (i + .5) / previous.length;
      const y = 400 * (j + .5) / current.length;
      return <g key={node.id + parent} data-state={node.state}>
        <path d={`M${x} 0 V6 C${x} 20 ${y} 14 ${y} 28 V34`} />
        <path d={`M${y-4} 29 l4 5 4 -5`} />
      </g>;
    }))}
  </svg>;
}

function Node({ node, selected, select, now }: {
  node: TraceNode; selected: boolean; select: () => void; now: number;
}) {
  const Icon = icons[node.role as keyof typeof icons] || Bot;
  const active = node.state === 'running';
  const State = active ? Loader2 : node.state === 'completed' ? CheckCircle2 : CircleAlert;
  const elapsed = (node.ended ?? now) - node.started;
  return <button type="button" className="at-node" data-state={node.state} onClick={select}
    aria-pressed={selected} title={node.label + ' · ' + node.activity}>
    <span className="at-node-title"><Icon size={16}/><strong>{node.label}</strong>
      <State size={14} aria-label={statuses[node.state]} className={active ? 'fc-spin' : ''}/></span>
    <span className="at-activity">{node.activity}</span>
    <span className="at-meta">
      {node.attempt > 0 && <span>第 {node.attempt} 次</span>}
      {node.revision > 0 && <span>草稿 #{node.revision}</span>}
      {Number.isFinite(elapsed) && <span>{duration(elapsed)}</span>}
    </span>
  </button>;
}

export function AgentTraceDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const graph = useRef<HTMLDivElement>(null);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [selected, select] = useState('');
  const [onlyTools, setTools] = useState(false);
  const [follow, setFollow] = useState(true);
  const [now, setNow] = useState(Date.now);
  const [connectionError, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const trace = useMemo(() => buildTrace(events), [events]);
  const current = trace.nodes.get(selected);
  const rows = trace.rows.filter(row => (!selected || row.node === selected) && (!onlyTools || row.tool));
  const active = [...trace.nodes.values()].some(n => n.state === 'running');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    setEvents([]);
    setError(false);
    return subscribeRunEvents(runId, 0, {
      onTrace(id, type, data) {
        setError(false);
        setEvents(prev => [...prev, { id, type, data }]);
      },
      onConnectionError: () => setError(true),
      onReconnect: () => setError(false),
    });
  }, [runId, reload]);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  useEffect(() => {
    if (follow && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [follow, rows.length, selected, onlyTools]);
  useEffect(() => {
    if (follow && !selected && graph.current) graph.current.scrollTop = graph.current.scrollHeight;
  }, [follow, selected, trace.levels.length]);
  return createPortal(
    <dialog className="at-dialog" ref={dialog} aria-labelledby="at-title"
      onCancel={e => { e.preventDefault(); onClose(); }}>
      <header className="at-header">
        <Workflow size={19} /><h2 id="at-title">Agent 执行流程</h2>
        <span className="at-badge" data-state={trace.status}>{statuses[trace.status] || '正在同步'}</span>
        <button type="button" aria-label="关闭执行流程" onClick={onClose}><X size={18}/></button>
      </header>
      <div className="at-stats">
        <span>任务节点 <b>{trace.nodes.size}</b></span>
        <span>模型调用 <b>{trace.steps}</b></span>
        <span>工具调用 <b>{trace.tools}</b></span>
        {(trace.budget > 0 || trace.used > 0) && <span title="累计所有 Agent 的输出，单次请求另受模型连接设置限制">任务累计输出 <b>{trace.used.toLocaleString()}{trace.budget > 0 ? ' / ' + trace.budget.toLocaleString() : ''}</b> Tokens{trace.budget === 0 && '（不限累计）'}</span>}
      </div>
      {connectionError && <div className="at-alert" role="alert">事件连接中断
        <button type="button" onClick={() => setReload(n => n+1)}>重新连接</button></div>}
      {trace.legacy && <div className="at-alert">早期记录缺少工具明细，连线按任务顺序推断。</div>}
      <div className="at-columns">
        <section>
          <div className="at-toolbar"><strong>执行路径</strong>
            <button type="button" onClick={() => select('')} disabled={!selected}>全部节点</button>
          </div>
          <div className="at-graph fc-scroll" ref={graph} onWheel={e => { if (e.deltaY < 0) setFollow(false); }}>
            {!trace.nodes.size && <p className="at-empty">暂无任务节点</p>}
            {trace.levels.map((group, i) => <div key={i}>
              {i > 0 && <Connectors current={group} previous={trace.levels[i-1]} />}
              <div className="at-level">{group.map(n => <Node key={n.id} node={n} now={now}
                selected={selected === n.id} select={() => select(selected === n.id ? '' : n.id)} />)}</div>
            </div>)}
          </div>
        </section>
        <section>
          <div className="at-toolbar">
            <strong>执行日志 · {rows.length}</strong>
            <button type="button" aria-pressed={onlyTools} onClick={() => setTools(!onlyTools)}><Wrench size={13}/>仅工具</button>
            <button type="button" aria-pressed={follow} onClick={() => setFollow(!follow)}>
              {follow ? <Pause size={13}/> : <ArrowDownToLine size={13}/>}{follow ? '暂停跟随' : '跟随最新'}
            </button>
          </div>
          {current && <div className="at-selection">{current.label} · 输出 {current.output.toLocaleString()} Tokens
            <button type="button" aria-label="清除节点筛选" onClick={() => select('')}><X size={14}/></button></div>}
          <div className="at-log fc-scroll" ref={log} onWheel={e => { if (e.deltaY < 0) setFollow(false); }}
            onScroll={e => {
              const el = e.currentTarget;
              if (el.scrollTop + el.clientHeight < el.scrollHeight - 32) setFollow(false);
            }}>
            {!rows.length && <p className="at-empty">{onlyTools ? '当前范围暂无工具调用' : '等待执行记录'}</p>}
            {rows.map(row => <div className="at-entry" key={row.id} data-state={row.tone}>
              <time>{Number.isFinite(row.time) ? new Date(row.time).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}</time>
              {row.tool ? <Wrench size={13}/> : <Activity size={13}/>}
              <div><span>{row.label}</span> {row.title}
                {row.detail && <small>{row.detail}</small>}</div>
            </div>)}
          </div>
        </section>
      </div>
      <footer className="at-footer"><ArrowDown size={13}/> 按执行顺序排列 · 点击节点筛选日志
        <span>{active ? '实时更新中' : '任务 ' + runId.slice(0, 8)}</span></footer>
    </dialog>, document.body);
}
