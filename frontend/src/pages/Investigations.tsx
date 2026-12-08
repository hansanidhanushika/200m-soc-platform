import { useQuery } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Chips } from '../components/manage';
import { Empty, ErrorBox, Loading, PageHead, Pager, Sev, Status } from '../components/ui';
import { get, post, type Page } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ago } from '../lib/format';

const PHASE_LABELS: Record<string, string> = {
  detection: 'Detection',
  containment: 'Containment',
  eradication: 'Eradication',
  recovery: 'Recovery',
  lessons_learned: 'Lessons Learned',
};

export default function Investigations() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const [page, setPage] = useState(1);
  const [starting, setStarting] = useState(false);
  const phase = sp.get('phase') ?? '';
  const status = sp.get('status') ?? '';
  const setF = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); setPage(1); };

  const q = useQuery({
    queryKey: ['investigations', phase, status, page],
    queryFn: () => get<Page<any>>('/api/investigations', { phase, status, page, limit: 50 }),
  });
  useEffect(() => { setPage(1); }, [phase, status]);

  return (
    <>
      <PageHead title="Investigations" sub="NIST IR-aligned investigation workflows with guided checklists.">
        {can('cases.write') && <button className="btn primary" onClick={() => setStarting(true)}><Plus size={14} /> Start Investigation</button>}
      </PageHead>

      <div className="toolbar">
        <Chips items={[
          { label: 'All', active: !phase && !status, onClick: () => { setSp(new URLSearchParams(), { replace: true }); setPage(1); } },
          { label: 'Detection', active: phase === 'detection', onClick: () => setF('phase', 'detection') },
          { label: 'Containment', active: phase === 'containment', onClick: () => setF('phase', 'containment') },
          { label: 'Eradication', active: phase === 'eradication', onClick: () => setF('phase', 'eradication') },
          { label: 'Recovery', active: phase === 'recovery', onClick: () => setF('phase', 'recovery') },
          { label: 'Lessons Learned', active: phase === 'lessons_learned', onClick: () => setF('phase', 'lessons_learned') },
        ]} />
      </div>

      <div className="filters compact">
        <select aria-label="Status" value={status} onChange={(e) => setF('status', e.target.value)}>
          <option value="">Any status</option>
          {['open', 'in_progress', 'resolved', 'closed'].map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </select>
        {(phase || status) && <button className="btn" onClick={() => { setSp(new URLSearchParams(), { replace: true }); setPage(1); }}>Clear filters</button>}
      </div>

      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.items.length === 0 ? (
        <Empty onAction={() => { setSp(new URLSearchParams()); setPage(1); }}>
          {phase || status ? 'No investigations match these filters.' : 'No investigations yet. Start one from an alert or the button above.'}
        </Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>#</th><th>Title</th><th>Severity</th><th>Phase</th><th>Progress</th><th>Status</th><th>Created</th></tr>
              </thead>
              <tbody>
                {q.data!.items.map((inv: any) => (
                  <tr key={inv.id} tabIndex={0} style={{ cursor: 'pointer' }}
                    onClick={() => nav(`/app/investigations/${inv.id}`)}
                    onKeyDown={e => { if (e.key === 'Enter') nav(`/app/investigations/${inv.id}`); }}
                  >
                    <td className="mono">{inv.number}</td>
                    <td className="wrap">{inv.title}</td>
                    <td><Sev v={inv.severity} /></td>
                    <td><span className={`inv-phase-badge ${inv.investigation_phase}`}>{PHASE_LABELS[inv.investigation_phase] || inv.investigation_phase}</span></td>
                    <td>
                      <div className="inv-progress-mini">
                        <div className="inv-progress-mini-bar"><div className="inv-progress-mini-fill" style={{ width: `${inv.progress?.overall || 0}%` }} /></div>
                        <span>{inv.progress?.overall || 0}%</span>
                      </div>
                    </td>
                    <td><Status v={inv.status} /></td>
                    <td>{ago(inv.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} limit={50} total={q.data!.total} set={setPage} />
        </>
      )}

      {starting && <StartInvestigationModal onClose={() => setStarting(false)} onStarted={(id) => { setStarting(false); nav(`/app/investigations/${id}`); }} />}
    </>
  );
}

function StartInvestigationModal({ onClose, onStarted }: { onClose: () => void; onStarted: (id: string) => void }) {
  const [alertSearch, setAlertSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [loading, setLoading] = useState(false);

  const alertsQ = useQuery({
    queryKey: ['alerts-for-inv', alertSearch],
    queryFn: () => get<Page<any>>('/api/alerts', { status: ['new', 'acknowledged', 'investigating'], q: alertSearch, limit: 20 }),
  });

  const templatesQ = useQuery({
    queryKey: ['investigation-templates'],
    queryFn: () => get<any[]>('/api/investigations/templates'),
  });

  const toggle = (id: string) => setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  const start = async () => {
    if (!selected.length) return;
    const res = await post<any>('/api/investigations/start', {
      alert_ids: selected,
      title: title || undefined,
      template_id: templateId || undefined,
    });
    onStarted(res.id);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 640 }}>
        <div className="modal-head">
          <h3>Start Investigation</h3>
          <button className="btn ghost" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <label className="label">Investigation Title (optional)</label>
            <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="Auto-generated from alert if blank" />
          </div>
          <div>
            <label className="label">Template</label>
            <select className="input" value={templateId} onChange={e => setTemplateId(e.target.value)}>
              <option value="">Auto-detect from alerts</option>
              {templatesQ.data?.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Select Alerts ({selected.length} selected)</label>
            <div className="row" style={{ gap: 8, marginBottom: 8 }}>
              <Search size={14} />
              <input className="input" value={alertSearch} onChange={e => setAlertSearch(e.target.value)} placeholder="Search alerts…" style={{ flex: 1 }} />
            </div>
            <div className="inv-alert-picker">
              {alertsQ.isLoading ? <Loading /> : alertsQ.data?.items.map((a: any) => (
                <label key={a.id} className={`inv-pick-row${selected.includes(a.id) ? ' selected' : ''}`}>
                  <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} />
                  <Sev v={a.severity} />
                  <span className="wrap">{a.title}</span>
                  <small className="muted">{ago(a.created_at)}</small>
                </label>
              ))}
              {alertsQ.data?.items.length === 0 && <p className="muted">No matching alerts.</p>}
            </div>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!selected.length || loading} onClick={async () => { setLoading(true); try { await start(); } finally { setLoading(false); } }}>
            Start Investigation ({selected.length} alert{selected.length !== 1 ? 's' : ''})
          </button>
        </div>
      </div>
    </div>
  );
}
