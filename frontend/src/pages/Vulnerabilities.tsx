import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Drawer, Empty, ErrorBox, Field, Loading, Modal, PageHead, Pager, SearchBox, Sev } from '../components/ui';
import { get, patch, type Page } from '../lib/api';
import { useAuth } from '../lib/auth';
import { SEVERITIES, ago, titleCase, until } from '../lib/format';
import { useAct } from '../lib/mut';

const STATUSES = ['open', 'in_progress', 'remediated', 'accepted_risk', 'false_positive'];

const SRC_LABELS: Record<string, string> = { openvas: 'OpenVAS', wazuh: 'Wazuh', nessus: 'Nessus', qualys: 'Qualys', rapid7: 'Rapid7' };

export default function Vulnerabilities() {
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const [f, setF] = useState(() => ({ q: '', severity: params.get('severity') ?? '', status: params.get('status') ?? 'open' }));
  const [edit, setEdit] = useState<any>(null);
  const { can } = useAuth();
  const sum = useQuery({ queryKey: ['vuln-summary'], queryFn: () => get<any>('/api/vulnerabilities/summary') });
  const q = useQuery({ queryKey: ['vulns', f, page], queryFn: () => get<Page<any>>('/api/vulnerabilities', { q: f.q, severity: f.severity ? [f.severity] : [], status: f.status ? [f.status] : [], page, limit: 50 }) });
  const open = (s: string) => Object.entries(sum.data?.by_severity?.[s] ?? {}).filter(([k]) => k === 'open' || k === 'in_progress').reduce((n, [, v]) => n + (v as number), 0);
  const upd = (k: string, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  const openId = params.get('open');
  const openDetail = (id: string | null) => { const n = new URLSearchParams(params); if (id) n.set('open', id); else n.delete('open'); setParams(n, { replace: true }); };
  return (
    <>
      <PageHead title="Vulnerabilities" sub="Findings merged from OpenVAS and Wazuh, tracked to remediation deadlines." />
      <div className="grid cols-4" style={{ marginBottom: 14 }}>
        {SEVERITIES.filter((s) => s !== 'info').map((s) => <div key={s} className="stat"><span className="label">{titleCase(s)} open</span><span className="value">{sum.data ? open(s) : "—"}</span></div>)}
        <div className="stat"><span className="label">Overdue</span><span className="value">{sum.data?.overdue ?? "—"}</span></div>
      </div>
      <div className="filters">
        <SearchBox value={f.q} onChange={(v) => upd('q', v)} placeholder="CVE or title…" label="Search findings" />
        <select aria-label="Severity" value={f.severity} onChange={(e) => upd('severity', e.target.value)}><option value="">Any severity</option>{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</select>
        <select aria-label="Status" value={f.status} onChange={(e) => upd('status', e.target.value)}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.items.length === 0 ? <Empty>No findings match.</Empty> : (
        <>
          <div className="table-wrap"><table><thead><tr><th>ID</th><th>Title</th><th>Severity</th><th>CVSS</th><th>Component</th><th>Source</th><th>Status</th><th>Deadline</th><th /></tr></thead>
            <tbody>{q.data!.items.map((x) => <tr key={x.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => openDetail(x.id)} onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); openDetail(x.id); } }}>
              <td className="mono">{x.vuln_id}</td><td className="wrap">{x.title}</td><td><Sev v={x.severity} /></td><td>{x.cvss != null ? Number(x.cvss).toFixed(1) : '—'}</td><td>{x.component}</td>
              <td>{(x.sources ?? []).map((s: string) => SRC_LABELS[s] ?? titleCase(s)).join(', ') || '—'}</td>
              <td>{titleCase(x.status)}</td><td>{x.status === 'open' || x.status === 'in_progress' ? until(x.deadline) : '—'}</td>
              <td>{can('vulns.write') && <button className="btn small" onClick={(e) => { e.stopPropagation(); setEdit(x); }}>Update</button>}</td></tr>)}</tbody></table></div>
          <Pager page={page} limit={50} total={q.data!.total} set={setPage} />
        </>
      )}
      {openId && <VulnDrawer key={openId} id={openId} onClose={() => openDetail(null)} onEdit={(v: any) => { openDetail(null); setEdit(v); }} />}
      {edit && <Update f={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function VulnDrawer({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (v: any) => void }) {
  const v = useQuery({ queryKey: ['vuln', id], queryFn: () => get<any>(`/api/vulnerabilities/${id}`) });
  const { can } = useAuth();
  if (v.isLoading) return <Drawer title="Loading…" onClose={onClose}><Loading /></Drawer>;
  if (v.error) return <Drawer title="Error" onClose={onClose}><ErrorBox error={v.error} /></Drawer>;
  const d = v.data!;
  return (
    <Drawer title={d.vuln_id} onClose={onClose} wide>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>{d.title}</h3>

        <div className="grid cols-2" style={{ gap: 12 }}>
          <div className="card" style={{ padding: 14 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>Severity</div>
            <Sev v={d.severity} />
          </div>
          <div className="card" style={{ padding: 14 }}>
            <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>CVSS Score</div>
            <span style={{ fontSize: 20, fontWeight: 700 }}>{d.cvss != null ? Number(d.cvss).toFixed(1) : '—'}</span>
          </div>
        </div>

        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>Source</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(d.sources ?? []).length > 0 ? (d.sources as string[]).map((s) => (
              <span key={s} style={{ padding: '3px 10px', borderRadius: 12, background: 'var(--accent-bg)', color: 'var(--accent)', fontSize: 12, fontWeight: 600 }}>
                {SRC_LABELS[s] ?? titleCase(s)}
              </span>
            )) : <span style={{ color: 'var(--muted)' }}>Unknown</span>}
          </div>
        </div>

        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>Details</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 16px', fontSize: 13 }}>
            <div><span style={{ color: 'var(--muted)' }}>Status</span><div style={{ fontWeight: 600 }}>{titleCase(d.status)}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>Component</span><div style={{ fontWeight: 600 }}>{d.component || '—'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>Owner</span><div style={{ fontWeight: 600 }}>{d.owner || 'Unassigned'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>Deadline</span><div style={{ fontWeight: 600 }}>{d.deadline ? until(d.deadline) : '—'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>Asset</span><div style={{ fontWeight: 600 }}>{d.asset_hostname || d.asset_id}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>IP</span><div style={{ fontWeight: 600 }}>{(d.asset_ips ?? []).join(', ') || '—'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>OS</span><div style={{ fontWeight: 600 }}>{d.asset_os || '—'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>First seen</span><div style={{ fontWeight: 600 }}>{d.first_seen ? ago(d.first_seen) : '—'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>Last seen</span><div style={{ fontWeight: 600 }}>{d.last_seen ? ago(d.last_seen) : '—'}</div></div>
            <div><span style={{ color: 'var(--muted)' }}>Vuln ID</span><div className="mono" style={{ fontWeight: 600 }}>{d.vuln_id}</div></div>
          </div>
        </div>

        {can('vulns.write') && (
          <button className="btn primary" onClick={() => onEdit(d)} style={{ alignSelf: 'flex-start' }}>Update status</button>
        )}
      </div>
    </Drawer>
  );
}

function Update({ f, onClose }: { f: any; onClose: () => void }) {
  const [status, setStatus] = useState(f.status);
  const [owner, setOwner] = useState(f.owner ?? '');
  const [note, setNote] = useState('');
  const m = useAct(() => patch(`/api/vulnerabilities/${f.id}`, { status, owner: owner || null, note }), ['vulns', 'vuln-summary'], 'Finding updated', onClose);
  const needNote = status === 'accepted_risk' || status === 'false_positive';
  return (
    <Modal title={f.vuln_id} onClose={onClose}>
      <p>{f.title}</p>
      <Field label="Status" id="vs"><select id="vs" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select></Field>
      <Field label="Owner" id="vo"><input id="vo" value={owner} onChange={(e) => setOwner(e.target.value)} /></Field>
      <Field label={needNote ? 'Justification (required)' : 'Note'} id="vn"><textarea id="vn" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {m.error && <ErrorBox error={m.error} />}
      <button className="btn primary" disabled={m.isPending || (needNote && note.trim().length < 5)} onClick={() => m.mutate(undefined)}>Save</button>
    </Modal>
  );
}
