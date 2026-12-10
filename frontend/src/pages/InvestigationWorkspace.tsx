import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Bot, Check, CheckCircle2, ChevronRight, Circle, Eye, Flame, Loader2, Plus, Sparkles, Target, UserCheck, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ErrorBox, Loading, Modal, Sev, Status } from '../components/ui';
import { get, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ago } from '../lib/format';

const PHASES = ['detection', 'containment', 'eradication', 'recovery', 'lessons_learned'] as const;
const PHASE_LABELS: Record<string, string> = {
  detection: 'Detection & Analysis',
  containment: 'Containment',
  eradication: 'Eradication',
  recovery: 'Recovery',
  lessons_learned: 'Lessons Learned',
};
const PHASE_ICONS: Record<string, typeof Eye> = {
  detection: Eye,
  containment: Target,
  eradication: Flame,
  recovery: ArrowRight,
  lessons_learned: CheckCircle2,
};
const ITEM_STATUS_LABELS: Record<string, string> = { pending: 'Pending', in_progress: 'In Progress', done: 'Done', skipped: 'Skipped', not_applicable: 'N/A' };

function MarkdownContent({ content }: { content: string }) {
  const html = content
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/```(\w*)\n([\s\S]*?)```/g, (_m, lang, code) => `<pre><code class="lang-${lang}">${code.trim()}</code></pre>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/^\s*###\s+(.+)$/gm, '<h4>$1</h4>')
    .replace(/^\s*##\s+(.+)$/gm, '<h3>$1</h3>')
    .replace(/^\s*#\s+(.+)$/gm, '<h3>$1</h3>')
    .replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>)/gs, '<ul>$1</ul>')
    .replace(/<\/ul>\s*<ul>/g, '')
    .replace(/^\s*(\d+)\.\s+(.+)$/gm, '<li>$2</li>')
    .replace(/\n{2,}/g, '<br/><br/>')
    .replace(/\n/g, '<br/>');
  return <div className="copilot-md" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function InvestigationWorkspace() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const { can, me } = useAuth();
  const qc = useQueryClient();
  const [selectedPhase, setSelectedPhase] = useState<string | null>(null);
  const [addingItem, setAddingItem] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiRecs, setAiRecs] = useState<string | null>(null);
  const [editSummary, setEditSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [assigning, setAssigning] = useState(false);

  const [acting, setActing] = useState(false);
  const analysts = useQuery({ queryKey: ['assignable-users'], queryFn: () => get<{ id: string; name: string }[]>('/api/users/assignable'), enabled: assigning });

  const q = useQuery({
    queryKey: ['investigation', id],
    queryFn: () => get<any>(`/api/investigations/${id}`),
    refetchInterval: 10000,
  });

  const doAct = async (fn: () => Promise<any>) => {
    setActing(true);
    try { await fn(); await qc.invalidateQueries({ queryKey: ['investigation', id] }); } finally { setActing(false); }
  };

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const inv = q.data!;
  const phase = selectedPhase || inv.investigation_phase;
  const progress = inv.progress || { overall: 0, phases: {} };
  const checklist: any[] = inv.checklist?.[phase] || [];
  const phaseIdx = PHASES.indexOf(phase as any);
  const currentIdx = PHASES.indexOf(inv.investigation_phase as any);

  const toggleItem = (item: any) => {
    const next = item.status === 'done' ? 'pending' : 'done';
    doAct(() => patch(`/api/investigations/${id}/checklist/${item.id}`, { status: next }));
  };

  const cycleStatus = (item: any) => {
    const order = ['pending', 'in_progress', 'done', 'skipped'];
    const idx = order.indexOf(item.status);
    const next = order[(idx + 1) % order.length];
    doAct(() => patch(`/api/investigations/${id}/checklist/${item.id}`, { status: next }));
  };

  const advancePhase = () => {
    doAct(() => patch(`/api/investigations/${id}/phase`, { force: false }));
  };

  const addItem = () => {
    if (!newTitle.trim()) return;
    doAct(() => post(`/api/investigations/${id}/checklist`, { phase, title: newTitle.trim(), required: false }));
    setNewTitle('');
    setAddingItem(false);
  };

  const fetchAI = async () => {
    setAiLoading(true);
    try {
      const res = await post<{ recommendations: string }>(`/api/investigations/${id}/ai-recommend`, {});
      setAiRecs(res.recommendations);
    } catch { setAiRecs('Failed to get AI recommendations.'); }
    setAiLoading(false);
  };

  const saveSummary = () => {
    doAct(() => patch(`/api/investigations/${id}/summary`, { summary: summaryDraft }));
    setEditSummary(false);
  };

  return (
    <div className="inv-workspace">
      <div className="inv-workspace-header">
        <button className="btn ghost" onClick={() => nav('/app/investigations')}><ArrowLeft size={16} /> Investigations</button>
        <div className="inv-title-row">
          <span className="mono" style={{ opacity: .6 }}>#{inv.number}</span>
          <h2>{inv.title}</h2>
          <Sev v={inv.severity} />
          <Status v={inv.status} />
        </div>
      </div>

      {/* Phase Stepper */}
      <div className="inv-stepper">
        {PHASES.map((p, i) => {
          const pProgress = progress.phases?.[p] || { total: 0, done: 0, pct: 0 };
          const isCurrent = p === inv.investigation_phase;
          const isDone = i < currentIdx;
          const isSelected = p === phase;
          const Icon = PHASE_ICONS[p] || Circle;
          return (
            <button
              key={p}
              className={`inv-step${isCurrent ? ' current' : ''}${isDone ? ' done' : ''}${isSelected ? ' selected' : ''}`}
              onClick={() => setSelectedPhase(p)}
            >
              <div className={`inv-step-dot${isDone ? ' done' : isCurrent ? ' current' : ''}`}>
                {isDone ? <Check size={14} /> : <Icon size={14} />}
              </div>
              <div className="inv-step-label">{PHASE_LABELS[p]}</div>
              <div className="inv-step-pct">{pProgress.pct}%</div>
              {i < PHASES.length - 1 && <ChevronRight size={14} className="inv-step-arrow" />}
            </button>
          );
        })}
      </div>

      {/* Progress Bar */}
      <div className="inv-progress-wrap">
        <div className="inv-progress-bar">
          <div className="inv-progress-fill" style={{ width: `${progress.overall}%` }} />
        </div>
        <span className="inv-progress-label">{progress.overall}% complete</span>
      </div>

      {/* Main Content */}
      <div className="inv-grid">
        {/* Left Panel */}
        <div className="inv-main">
          {/* Phase Checklist */}
          <section className="inv-section">
            <div className="inv-section-head">
              <h3>{PHASE_LABELS[phase]} Checklist</h3>
              {can('cases.write') && phase === inv.investigation_phase && phaseIdx < PHASES.length - 1 && (
                <button className="btn primary sm" onClick={advancePhase} disabled={acting}>
                  Advance to {PHASE_LABELS[PHASES[phaseIdx + 1]]} <ArrowRight size={14} />
                </button>
              )}
            </div>
            {checklist.length === 0 ? (
              <p className="muted">No checklist items for this phase.</p>
            ) : (
              <div className="inv-checklist">
                {checklist.map((item: any) => (
                  <div key={item.id} className={`inv-check-item${item.status === 'done' ? ' done' : ''}${item.required ? ' required' : ''}`}>
                    <button
                      className={`inv-check-toggle ${item.status}`}
                      onClick={() => toggleItem(item)}
                      title={ITEM_STATUS_LABELS[item.status]}
                      disabled={!can('cases.write')}
                    >
                      {item.status === 'done' ? <Check size={14} /> : item.status === 'in_progress' ? <Loader2 size={14} className="spin" /> : <Circle size={14} />}
                    </button>
                    <div className="inv-check-content">
                      <span className="inv-check-title">{item.title}</span>
                      {item.description && <small className="muted">{item.description}</small>}
                      {item.notes && <small className="inv-check-note">{item.notes}</small>}
                    </div>
                    <div className="inv-check-meta">
                      {item.required && <span className="inv-badge required">Required</span>}
                      <button className="inv-status-cycle" onClick={() => cycleStatus(item)} title="Cycle status" disabled={!can('cases.write')}>
                        {ITEM_STATUS_LABELS[item.status]}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {can('cases.write') && (
              <div className="inv-add-item">
                {addingItem ? (
                  <div className="row" style={{ gap: 8 }}>
                    <input value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="Checklist item title…" className="input" onKeyDown={e => e.key === 'Enter' && addItem()} autoFocus />
                    <button className="btn primary sm" onClick={addItem} disabled={!newTitle.trim()}>Add</button>
                    <button className="btn sm" onClick={() => { setAddingItem(false); setNewTitle(''); }}><X size={14} /></button>
                  </div>
                ) : (
                  <button className="btn ghost sm" onClick={() => setAddingItem(true)}><Plus size={14} /> Add item</button>
                )}
              </div>
            )}
          </section>

          {/* Observables */}
          <section className="inv-section">
            <h3>Observables ({inv.observables?.length || 0})</h3>
            {inv.observables?.length > 0 ? (
              <div className="table-wrap"><table><thead><tr><th>Type</th><th>Value</th><th>Verdict</th></tr></thead>
                <tbody>{inv.observables.map((o: any) => (
                  <tr key={o.id}><td className="mono">{o.type}</td><td className="mono wrap">{o.value}</td><td><span className={`inv-badge ${o.verdict}`}>{o.verdict}</span></td></tr>
                ))}</tbody></table></div>
            ) : <p className="muted">No observables extracted yet.</p>}
          </section>

          {/* Timeline */}
          <section className="inv-section">
            <h3>Timeline</h3>
            {inv.timeline?.length > 0 ? (
              <div className="inv-timeline">
                {inv.timeline.map((e: any) => (
                  <div key={e.id} className={`inv-tl-item${e.kind === 'phase_change' || e.kind === 'investigation' ? ' highlight' : ''}`}>
                    <div className="inv-tl-dot" />
                    <div className="inv-tl-content">
                      <span className="inv-tl-msg">{e.message}</span>
                      <small className="muted">{e.actor} &middot; {ago(e.at)}</small>
                    </div>
                  </div>
                ))}
              </div>
            ) : <p className="muted">No events yet.</p>}
          </section>
        </div>

        {/* Side Rail */}
        <aside className="inv-rail">
          {/* Summary */}
          <section className="inv-rail-section">
            <div className="inv-section-head">
              <h4>Investigation Summary</h4>
              {can('cases.write') && !editSummary && (
                <button className="btn ghost sm" onClick={() => { setEditSummary(true); setSummaryDraft(inv.investigation_summary || ''); }}>Edit</button>
              )}
            </div>
            {editSummary ? (
              <div>
                <textarea className="input" rows={4} value={summaryDraft} onChange={e => setSummaryDraft(e.target.value)} />
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <button className="btn primary sm" onClick={saveSummary}>Save</button>
                  <button className="btn sm" onClick={() => setEditSummary(false)}>Cancel</button>
                </div>
              </div>
            ) : (
              <p className={inv.investigation_summary ? '' : 'muted'}>{inv.investigation_summary || 'No summary yet.'}</p>
            )}
          </section>

          {/* AI Recommendations */}
          {can('copilot.read') && (
            <section className="inv-rail-section">
              <div className="inv-section-head">
                <h4><Bot size={14} /> AI Recommendations</h4>
              </div>
              <button className="btn ghost sm" onClick={fetchAI} disabled={aiLoading} style={{ marginBottom: 8 }}>
                {aiLoading ? <><Loader2 size={14} className="spin" /> Analyzing…</> : <><Sparkles size={14} /> Get recommendations</>}
              </button>
              {aiRecs && <div className="inv-ai-recs"><MarkdownContent content={aiRecs} /></div>}
            </section>
          )}

          {/* Linked Alerts */}
          <section className="inv-rail-section">
            <h4>Linked Alerts ({inv.alerts?.length || 0})</h4>
            {inv.alerts?.length > 0 ? (
              <div className="inv-alert-list">
                {inv.alerts.map((a: any) => (
                  <div key={a.id} className="inv-alert-item">
                    <Sev v={a.severity} />
                    <span className="inv-alert-title">{a.title}</span>
                    <Status v={a.status} />
                  </div>
                ))}
              </div>
            ) : <p className="muted">No linked alerts.</p>}
          </section>

          {/* Quick Info */}
          <section className="inv-rail-section">
            <h4>Details</h4>
            <div className="inv-detail-grid">
              <span className="muted">Phase</span><span>{PHASE_LABELS[inv.investigation_phase] || inv.investigation_phase}</span>
              <span className="muted">Started</span><span>{inv.investigation_started_at ? ago(inv.investigation_started_at) : '—'}</span>
              <span className="muted">Template</span><span>{inv.investigation_template_id ? 'Applied' : 'None'}</span>
              <span className="muted">Owner</span><span>{inv.owner_name || (inv.owner_id === me?.id ? 'You' : inv.owner_id ? 'Unknown' : 'Unassigned')}</span>
            </div>
            {can('cases.write') && (
              <div className="row" style={{ marginTop: 8, gap: 6 }}>
                {inv.owner_id !== me?.id && <button className="btn small" disabled={acting} onClick={() => doAct(() => patch(`/api/investigations/${id}/assign`, { owner_id: me!.id }))}><UserCheck size={13} style={{ verticalAlign: -2 }} /> Claim</button>}
                <button className="btn small" onClick={() => setAssigning(true)}>Assign</button>
              </div>
            )}
          </section>
        </aside>
      </div>
      {assigning && (
        <Modal title="Assign investigation" onClose={() => setAssigning(false)}>
          <p>Assign <strong>#{inv.number}</strong> to an analyst:</p>
          {analysts.isLoading ? <Loading /> : analysts.error ? <ErrorBox error={analysts.error} /> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {analysts.data?.map((u) => (
                <button key={u.id} className="btn" style={{ justifyContent: 'flex-start' }} disabled={acting} onClick={() => { doAct(() => patch(`/api/investigations/${id}/assign`, { owner_id: u.id })); setAssigning(false); }}>
                  {u.id === me?.id ? `${u.name} (you)` : u.name}
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
