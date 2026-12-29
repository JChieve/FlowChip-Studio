import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Bot, CheckCircle2, CircleAlert, Cpu, Eye, FileSearch, Layers, Loader2,
  Sparkles, Workflow, Waves, X, ArrowDownToLine, Pause, Wrench, ArrowDown, ChartNoAxesCombined } from 'lucide-react';
import { subscribeRunEvents } from '../api';
import { buildTrace, duration, statuses, type TraceEvent, type TraceNode } from '../utils/agentTrace';
import '../styles/agentTrace.css';

const icons = { main: Bot, cad: Cpu, cad_vision: Eye, comsol_vision: Eye, simulation: Waves, review: FileSearch,
  analysis: ChartNoAxesCombined, principle_distiller: Sparkles, build_cad: Wrench, submit_simulation: Waves };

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
      {node.revision > 0 && <span>修订 #{node.revision}</span>}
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
  const [viewMode, setViewMode] = useState<'log' | 'htop'>('log');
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
            <strong>{viewMode === 'htop' ? '线程监控 (htop)' : `执行日志 · ${rows.length}`}</strong>
            <button
              type="button"
              aria-pressed={viewMode === 'htop'}
              onClick={() => setViewMode(viewMode === 'htop' ? 'log' : 'htop')}
            >
              <Layers size={13} />
              {viewMode === 'htop' ? '切回日志' : '线程监控'}
            </button>
            {viewMode === 'log' && (
              <>
                <button type="button" aria-pressed={onlyTools} onClick={() => setTools(!onlyTools)}><Wrench size={13}/>仅工具</button>
                <button type="button" aria-pressed={follow} onClick={() => setFollow(!follow)}>
                  {follow ? <Pause size={13}/> : <ArrowDownToLine size={13}/>}{follow ? '暂停跟随' : '跟随最新'}
                </button>
              </>
            )}
          </div>
          {current && <div className="at-selection">{current.label} · 输出 {current.output.toLocaleString()} Tokens
            <button type="button" aria-label="清除节点筛选" onClick={() => select('')}><X size={14}/></button></div>}
          {viewMode === 'htop' ? (() => {
            const allNodes = [...trace.nodes.values()].filter((n) => Number.isFinite(n.started));
            const minStart = allNodes.length ? Math.min(...allNodes.map((n) => n.started)) : now;
            const maxEnd = allNodes.length ? Math.max(...allNodes.map((n) => n.ended ?? now)) : now + 1000;
            const totalSpan = Math.max(1000, maxEnd - minStart);
            const totalOut = Math.max(1, allNodes.reduce((acc, n) => acc + (n.output || 0), 0));
            const byRole = new Map<string, { label: string; nodes: TraceNode[]; ms: number; output: number }>();
            for (const n of allNodes) {
              const entry = byRole.get(n.role) ?? { label: n.label, nodes: [], ms: 0, output: 0 };
              entry.nodes.push(n);
              entry.ms += Math.max(0, (n.ended ?? now) - n.started);
              entry.output += n.output || 0;
              byRole.set(n.role, entry);
            }
            const lanes = [...byRole.entries()];
            return (
              <div className="at-log fc-scroll" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                {!lanes.length ? (
                  <p className="at-empty">暂无线程调度数据</p>
                ) : (
                  <>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span>
                        总调度跨度：{duration(totalSpan)}
                        {trace.paused && (
                          <strong style={{ marginLeft: 8, color: 'var(--warning)' }}>● 已暂停 (PAUSED)</strong>
                        )}
                        {trace.signals.length > 0 && (
                          <span style={{ marginLeft: 8 }}>· 信号 {trace.signals.length} 次</span>
                        )}
                      </span>
                      <span>点击泳道条可筛选该线程日志</span>
                    </div>
                    {lanes.map(([role, info]) => {
                      const outPct = Math.round((info.output / totalOut) * 100);
                      const cg = trace.roleUsage[role];
                      const quotaPct = cg && cg.max_calls > 0 ? Math.min(100, Math.round((cg.calls / cg.max_calls) * 100)) : null;
                      return (
                        <div
                          key={role}
                          style={{
                            border: '1px solid var(--border)',
                            borderRadius: 8,
                            padding: '8px 10px',
                            background: 'var(--surface-2)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, gap: 8 }}>
                            <strong style={{ color: 'var(--text)' }}>{info.label}</strong>
                            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-2)' }}>
                              {cg && cg.max_calls > 0 ? `配额 ${cg.calls}/${cg.max_calls} · ` : `${info.nodes.length} 线程 · `}
                              {duration(info.ms)} · {info.output.toLocaleString()} tok ({outPct}%)
                            </span>
                          </div>
                          {quotaPct !== null && (
                            <div
                              title={`cgroups 角色调用配额：${cg.calls} / ${cg.max_calls} 步`}
                              style={{ height: 3, borderRadius: 2, background: 'var(--border)', overflow: 'hidden' }}
                            >
                              <div
                                style={{
                                  width: `${quotaPct}%`,
                                  height: '100%',
                                  background: quotaPct >= 85 ? 'var(--warning)' : 'var(--accent)',
                                }}
                              />
                            </div>
                          )}
                          <div
                            style={{
                              position: 'relative',
                              height: 16,
                              borderRadius: 4,
                              background: 'var(--surface)',
                              border: '1px solid var(--border)',
                              overflow: 'hidden',
                            }}
                          >
                            {trace.signals.map((sig) => {
                              if (!Number.isFinite(sig.time)) return null;
                              const sPct = Math.max(0, Math.min(100, ((sig.time - minStart) / totalSpan) * 100));
                              return (
                                <span
                                  key={`sig-${sig.id}`}
                                  title={`${sig.kind === 'pause' ? '暂停' : sig.kind === 'resume' ? '恢复' : '热插话'}${sig.message ? '：' + sig.message : ''}`}
                                  style={{
                                    position: 'absolute',
                                    left: `${sPct}%`,
                                    top: 0,
                                    bottom: 0,
                                    width: 1.5,
                                    background: sig.kind === 'pause' ? 'var(--warning)' : 'var(--accent)',
                                    zIndex: 2,
                                    pointerEvents: 'none',
                                  }}
                                />
                              );
                            })}
                            {info.nodes.map((n) => {
                              const leftPct = Math.max(0, Math.min(98, ((n.started - minStart) / totalSpan) * 100));
                              const widthPct = Math.max(2, Math.min(100 - leftPct, (((n.ended ?? now) - n.started) / totalSpan) * 100));
                              const barCol =
                                n.state === 'running'
                                  ? trace.paused
                                    ? 'var(--warning)'
                                    : 'var(--accent)'
                                  : n.state === 'completed'
                                    ? 'var(--success)'
                                    : n.state === 'rework'
                                      ? 'var(--warning)'
                                      : 'var(--danger)';
                              return (
                                <button
                                  key={n.id}
                                  type="button"
                                  onClick={() => {
                                    select(n.id);
                                    setViewMode('log');
                                  }}
                                  title={`${n.label} · ${statuses[n.state] || n.state} · ${duration((n.ended ?? now) - n.started)} · ${n.output.toLocaleString()} Tokens`}
                                  style={{
                                    position: 'absolute',
                                    left: `${leftPct}%`,
                                    width: `${widthPct}%`,
                                    top: 2,
                                    bottom: 2,
                                    borderRadius: 3,
                                    border: selected === n.id ? '1.5px solid var(--text)' : 'none',
                                    background: barCol,
                                    opacity: 0.88,
                                    cursor: 'pointer',
                                    padding: 0,
                                  }}
                                />
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            );
          })() : (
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
          )}
        </section>
      </div>
      <footer className="at-footer"><ArrowDown size={13}/> 按执行顺序排列 · 点击节点筛选日志
        <span>{active ? '实时更新中' : '任务 ' + runId.slice(0, 8)}</span></footer>
    </dialog>, document.body);
}
