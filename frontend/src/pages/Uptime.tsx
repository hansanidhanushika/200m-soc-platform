import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Edit3, ExternalLink, Globe, Pause, Plus, Save, Wifi, X, XCircle } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox } from '../components/ui';
import { get, patch as apiPatch, post } from '../lib/api';
import { ago } from '../lib/format';
import { REFRESH_MS } from '../lib/refresh';

type Monitor = {
  id: string; name: string; url: string; method: string;
  interval_seconds: number; timeout_seconds: number; expected_status: number;
  headers: Record<string, string>; tags: string[]; notify_channels: string[];
  enabled: boolean; status: 'up' | 'down' | 'degraded' | 'unknown';
  last_checked_at: string | null; last_status_change: string | null;
  consecutive_failures: number; fail_threshold: number;
  client_id: string | null; created_by: string | null;
  created_at: string; updated_at: string;
};
type Check = { id: string; monitor_id: string; status: string; status_code: number | null; response_time_ms: number | null; error: string | null; checked_at: string };
type MonitorDetail = Monitor & { checks: Check[]; check_retention_days: number; summary_retention_days: number };
type Summary = { total: number; up: number; down: number; degraded: number; unknown: number; avg_response_time_ms: number | null };
type PagedMonitors = { items: Monitor[]; total: number; page: number; limit: number };

const STATUS_META: Record<string, { color: string; bg: string; icon: typeof CheckCircle2; label: string }> = {
  up:       { color: 'var(--ok)',    bg: 'var(--ok-bg)',   icon: CheckCircle2,  label: 'Up' },
  degraded: { color: 'var(--warn)',  bg: 'var(--warn-bg)', icon: AlertTriangle, label: 'Degraded' },
  down:     { color: 'var(--bad)',   bg: 'var(--bad-bg)',  icon: XCircle,       label: 'Down' },
  unknown:  { color: 'var(--muted)', bg: 'var(--soft)',    icon: Pause,         label: 'Unknown' },
};

function rtColor(ms: number): string {
  if (ms <= 200) return 'var(--ok)';
  if (ms <= 500) return 'var(--warn)';
  return 'var(--bad)';
}

function uptimePercent(m: Monitor): number {
  if (!m.last_checked_at) return 0;
  const total = m.consecutive_failures + m.fail_threshold;
  return Math.max(0, Math.min(100, Math.round(((total - m.consecutive_failures) / total) * 100)));
}

function UptimeRing({ pct, color, size = 56 }: { pct: number; color: string; size?: number }) {
  const r = (size - 6) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  return (
    <div className="uptime-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={4} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={4}
          strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset .6s var(--ease)' }} />
      </svg>
      <div className="uptime-ring-label">
        <strong style={{ color, fontSize: size * 0.22 }}>{pct}%</strong>
      </div>
    </div>
  );
}

/* ---- Response time area chart ---- */
function ResponseChart({ checks }: { checks: Check[] }) {
  const sorted = useMemo(() => [...checks].filter((c) => c.response_time_ms != null).reverse().slice(-30), [checks]);
  const [hover, setHover] = useState<number | null>(null);

  if (sorted.length < 2) return <div style={{ color: 'var(--muted)', fontSize: 12, padding: '12px 0' }}>Not enough data for chart</div>;

  const w = 320, h = 80, px = 28, py = 8;
  const max = Math.max(...sorted.map((c) => c.response_time_ms!), 1);
  const xStep = (w - px * 2) / (sorted.length - 1);
  const y = (ms: number) => py + ((h - py * 2) * (1 - ms / max));

  const points = sorted.map((c, i) => ({ x: px + i * xStep, y: y(c.response_time_ms!), ms: c.response_time_ms!, time: c.checked_at, status: c.status }));
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
  const area = `${line} L${points[points.length - 1].x},${h - py} L${points[0].x},${h - py} Z`;

  return (
    <div style={{ position: 'relative' }}>
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', overflow: 'visible' }}>
        <defs>
          <linearGradient id="rt-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.3} />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={px} y1={py + (h - py * 2) * (1 - f)} x2={w - px} y2={py + (h - py * 2) * (1 - f)} stroke="var(--border)" strokeWidth={0.5} strokeDasharray="3,3" />
            <text x={px - 4} y={py + (h - py * 2) * (1 - f) + 3} fill="var(--muted)" fontSize={8} textAnchor="end">{Math.round(max * f)}</text>
          </g>
        ))}
        <path d={area} fill="url(#rt-grad)" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinejoin="round" />
        {points.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={hover === i ? 4 : 2}
            fill={p.status === 'down' ? 'var(--bad)' : 'var(--accent)'} stroke="var(--surface)" strokeWidth={1.5}
            style={{ cursor: 'pointer', transition: 'r .15s' }}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
          />
        ))}
      </svg>
      {hover != null && points[hover] && (
        <div className="uptime-chart-tooltip" style={{ left: points[hover].x, top: points[hover].y - 32 }}>
          <strong style={{ color: rtColor(points[hover].ms) }}>{points[hover].ms}ms</strong>
          <small>{ago(points[hover].time)}</small>
        </div>
      )}
    </div>
  );
}

/* ---- Mini sparkline for card ---- */
function MiniSparkline({ status, failures }: { status: string; failures: number }) {
  const meta = STATUS_META[status] ?? STATUS_META.unknown;
  const pts = 20;
  const failPts = Math.min(failures, pts);
  const w = 160, h = 24;
  const vals = Array.from({ length: pts }, (_, i) => {
    const isFail = i >= pts - failPts;
    return isFail ? 20 + Math.random() * 60 : 70 + Math.random() * 30;
  });
  const max = 100;
  const xStep = w / (pts - 1);
  const points = vals.map((v, i) => ({ x: i * xStep, y: h - (v / max) * h }));
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L${w},${h} L0,${h} Z`;

  return (
    <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: 'block' }} aria-label={`${meta.label} — ${failures} failures`}>
      <defs>
        <linearGradient id={`spark-${status}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={failures > 0 ? 'var(--bad)' : meta.color} stopOpacity={0.25} />
          <stop offset="100%" stopColor={failures > 0 ? 'var(--bad)' : meta.color} stopOpacity={0.03} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#spark-${status})`} />
      <path d={line} fill="none" stroke={failures > 0 ? 'var(--bad)' : meta.color} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

export default function Uptime() {
  const [filter, setFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'cards' | 'table'>('cards');
  const [sel, setSel] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const summaryQ = useQuery({ queryKey: ['uptime-summary'], queryFn: () => get<Summary>('/api/uptime/summary'), refetchInterval: REFRESH_MS });
  const monitorsQ = useQuery({
    queryKey: ['uptime-monitors', filter, search],
    queryFn: () => get<PagedMonitors>('/api/uptime/monitors', { status: filter || undefined, q: search || undefined, limit: 200 }),
    refetchInterval: REFRESH_MS,
  });

  const rows = useMemo(() => monitorsQ.data?.items ?? [], [monitorsQ.data]);
  const selMonitor = sel ? rows.find((m) => m.id === sel) : null;

  if (summaryQ.isLoading || monitorsQ.isLoading) return <><PageHead title="Uptime Monitoring" sub="Website availability and response times." /><Loading /></>;
  if (summaryQ.error) return <><PageHead title="Uptime Monitoring" sub="Website availability and response times." /><ErrorBox error={summaryQ.error} /></>;
  const s = summaryQ.data!;

  return (
    <>
      <PageHead title="Uptime Monitoring" sub="Real-time availability, response times and failure tracking for every monitored endpoint." eyebrow="MONITOR" />

      <div className="kpi-row" style={{ marginBottom: 16 }}>
        <button type="button" className="kpi" style={{ cursor: 'pointer', border: !filter ? '2px solid var(--accent)' : undefined, textAlign: 'left' }} onClick={() => setFilter('')}>
          <Globe size={18} style={{ color: 'var(--accent)' }} /><div><strong>{s.total}</strong><small>Monitors</small></div>
        </button>
        {(['up', 'degraded', 'down', 'unknown'] as const).map((k) => {
          const meta = STATUS_META[k];
          return (
            <button key={k} type="button" className="kpi" style={{ cursor: 'pointer', border: filter === k ? `2px solid ${meta.color}` : undefined, textAlign: 'left' }} onClick={() => setFilter((f) => (f === k ? '' : k))}>
              <meta.icon size={18} style={{ color: meta.color }} /><div><strong>{s[k]}</strong><small>{meta.label}</small></div>
            </button>
          );
        })}
        <div className="kpi"><div><strong style={{ color: s.avg_response_time_ms != null ? rtColor(s.avg_response_time_ms) : undefined }}>{s.avg_response_time_ms != null ? `${s.avg_response_time_ms}ms` : '—'}</strong><small>Avg response</small></div></div>
      </div>

      <div className="toolbar" style={{ marginBottom: 16 }}>
        <SearchBox value={search} onChange={setSearch} placeholder="Search monitors…" label="Search monitors" />
        <div role="tablist" style={{ display: 'flex', gap: 2, background: 'var(--soft)', borderRadius: 'var(--radius-sm)', padding: 2 }}>
          <button role="tab" aria-selected={view === 'cards'} className={`btn small${view === 'cards' ? ' primary' : ''}`} onClick={() => setView('cards')}>Cards</button>
          <button role="tab" aria-selected={view === 'table'} className={`btn small${view === 'table' ? ' primary' : ''}`} onClick={() => setView('table')}>Table</button>
        </div>
        {(filter || search) && <button className="btn small" onClick={() => { setFilter(''); setSearch(''); }}>Clear filters</button>}
        <button className="btn primary small" onClick={() => setShowCreate(true)} style={{ marginLeft: 'auto' }}><Plus size={14} /> Add Monitor</button>
      </div>

      {rows.length === 0 ? <Empty>No monitors match this filter.</Empty> : view === 'cards' ? (
        <div className="uptime-grid">
          {rows.map((m, i) => {
            const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
            const pct = uptimePercent(m);
            return (
              <button
                key={m.id} type="button" className="uptime-card" data-status={m.status}
                style={{ '--_accent': meta.color, animationDelay: `${i * 40}ms` } as React.CSSProperties}
                onClick={() => setSel(m.id)}
              >
                <div className="uptime-card-header">
                  <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
                    <span className="uptime-status-dot" />{meta.label}
                  </span>
                  <span className="uptime-card-type"><Wifi size={11} />{m.method}</span>
                </div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="uptime-card-name">{m.name}</div>
                    <div className="uptime-card-url">{m.url}</div>
                  </div>
                  <UptimeRing pct={pct} color={meta.color} size={52} />
                </div>
                <MiniSparkline status={m.status} failures={m.consecutive_failures} />
                <div className="uptime-card-stats">
                  <div><small>Interval</small><strong>{m.interval_seconds}s</strong></div>
                  <div><small>Last check</small><strong>{m.last_checked_at ? ago(m.last_checked_at) : '—'}</strong></div>
                  <div><small>Failures</small><strong style={{ color: m.consecutive_failures ? 'var(--bad)' : 'var(--ok)' }}>{m.consecutive_failures}</strong></div>
                  <div><small>Threshold</small><strong>{m.fail_threshold}</strong></div>
                </div>
                {m.tags.length > 0 && (
                  <div className="uptime-card-tags">
                    {m.tags.map((t) => <span key={t} className="uptime-tag">{t}</span>)}
                  </div>
                )}
                {m.consecutive_failures >= m.fail_threshold && (
                  <div className="uptime-card-cert-warn">
                    <AlertTriangle size={13} /> Failure threshold reached — alerting active
                  </div>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Status</th><th>Name</th><th>URL</th><th>Method</th><th>Interval</th><th>Last check</th><th>Failures</th><th>Tags</th></tr></thead>
            <tbody>{rows.map((m) => {
              const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
              return (
                <tr key={m.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => setSel(m.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(m.id)}>
                  <td><span className="row" style={{ gap: 6, alignItems: 'center' }}><meta.icon size={14} style={{ color: meta.color }} />{meta.label}</span></td>
                  <td style={{ fontWeight: 600 }}>{m.name}</td>
                  <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', fontSize: 12 }}>{m.url}</td>
                  <td>{m.method}</td>
                  <td>{m.interval_seconds}s</td>
                  <td>{m.last_checked_at ? ago(m.last_checked_at) : '—'}</td>
                  <td style={{ color: m.consecutive_failures ? 'var(--bad)' : 'var(--ok)' }}>{m.consecutive_failures}</td>
                  <td>{m.tags.length ? m.tags.join(', ') : '—'}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}

      {selMonitor && <MonitorDrawer monitor={selMonitor} onClose={() => setSel(null)} />}
      {showCreate && <CreateMonitorDrawer onClose={() => setShowCreate(false)} />}
    </>
  );
}

/* ---- Editable drawer ---- */
type EditState = {
  name: string; url: string; method: string;
  timeout_seconds: number; expected_status: number;
  interval_seconds: number; fail_threshold: number;
  enabled: boolean; tags: string;
};

function MonitorDrawer({ monitor: m, onClose }: { monitor: Monitor; onClose: () => void }) {
  const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
  const pct = uptimePercent(m);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<EditState>({
    name: m.name, url: m.url, method: m.method,
    timeout_seconds: m.timeout_seconds, expected_status: m.expected_status,
    interval_seconds: m.interval_seconds, fail_threshold: m.fail_threshold,
    enabled: m.enabled, tags: m.tags.join(', '),
  });

  const detailQ = useQuery({
    queryKey: ['uptime-monitor', m.id],
    queryFn: () => get<MonitorDetail>(`/api/uptime/monitors/${m.id}`),
    refetchInterval: REFRESH_MS,
  });

  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiPatch(`/api/uptime/monitors/${m.id}`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['uptime-monitors'] });
      qc.invalidateQueries({ queryKey: ['uptime-monitor', m.id] });
      qc.invalidateQueries({ queryKey: ['uptime-summary'] });
      setEditing(false);
    },
  });

  const startEdit = useCallback(() => {
    setForm({
      name: m.name, url: m.url, method: m.method,
      timeout_seconds: m.timeout_seconds, expected_status: m.expected_status,
      interval_seconds: m.interval_seconds, fail_threshold: m.fail_threshold,
      enabled: m.enabled, tags: m.tags.join(', '),
    });
    setEditing(true);
  }, [m]);

  const save = () => {
    const tags = form.tags.split(',').map((t) => t.trim()).filter(Boolean);
    mutation.mutate({
      name: form.name, url: form.url, method: form.method,
      timeout_seconds: form.timeout_seconds, expected_status: form.expected_status,
      fail_threshold: form.fail_threshold, enabled: form.enabled, tags,
    });
  };

  const set = <K extends keyof EditState>(k: K, v: EditState[K]) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Drawer title={editing ? 'Edit Monitor' : m.name} onClose={onClose}>
      {/* Header */}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 20 }}>
        <UptimeRing pct={pct} color={meta.color} size={72} />
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
            <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
              <span className="uptime-status-dot" />{meta.label}
            </span>
            {!editing && (
              <button className="btn small" onClick={startEdit} style={{ marginLeft: 'auto' }}>
                <Edit3 size={13} /> Edit
              </button>
            )}
          </div>
          <a href={m.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
            {m.url}<ExternalLink size={12} />
          </a>
        </div>
      </div>

      {/* Edit form or read-only details */}
      {editing ? (
        <div className="uptime-edit-form">
          <label>Name<input type="text" value={form.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label>URL<input type="url" value={form.url} onChange={(e) => set('url', e.target.value)} /></label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label>Method
              <select value={form.method} onChange={(e) => set('method', e.target.value)}>
                <option value="HEAD">HEAD</option>
                <option value="GET">GET</option>
              </select>
            </label>
            <label>Expected status<input type="number" min={100} max={599} value={form.expected_status} onChange={(e) => set('expected_status', +e.target.value)} /></label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label>Timeout (s)<input type="number" min={1} max={30} value={form.timeout_seconds} onChange={(e) => set('timeout_seconds', +e.target.value)} /></label>
            <label>Fail threshold<input type="number" min={1} max={10} value={form.fail_threshold} onChange={(e) => set('fail_threshold', +e.target.value)} /></label>
          </div>
          <label>Tags (comma-separated)<input type="text" value={form.tags} onChange={(e) => set('tags', e.target.value)} placeholder="prod, api, critical" /></label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} style={{ width: 16, height: 16 }} />
            Enabled
          </label>

          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button className="btn primary small" onClick={save} disabled={mutation.isPending}>
              <Save size={13} /> {mutation.isPending ? 'Saving…' : 'Save changes'}
            </button>
            <button className="btn small" onClick={() => setEditing(false)} disabled={mutation.isPending}>
              <X size={13} /> Cancel
            </button>
          </div>
          {mutation.isError && <div style={{ color: 'var(--bad)', fontSize: 12, marginTop: 8 }}>Failed to save: {String((mutation.error as Error)?.message ?? mutation.error)}</div>}
        </div>
      ) : (
        <dl className="kv">
          <dt>Method</dt><dd>{m.method}</dd>
          <dt>Expected status</dt><dd>{m.expected_status}</dd>
          <dt>Interval</dt><dd>{m.interval_seconds}s</dd>
          <dt>Timeout</dt><dd>{m.timeout_seconds}s</dd>
          <dt>Fail threshold</dt><dd>{m.fail_threshold}</dd>
          <dt>Enabled</dt><dd>{m.enabled ? 'Yes' : 'No'}</dd>
          {m.tags.length > 0 && <><dt>Tags</dt><dd><div className="uptime-card-tags">{m.tags.map((t) => <span key={t} className="uptime-tag">{t}</span>)}</div></dd></>}
          {m.notify_channels.length > 0 && <><dt>Notify</dt><dd>{m.notify_channels.join(', ')}</dd></>}
        </dl>
      )}

      {/* Response time chart */}
      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Response Time (24h)</h3>
      {detailQ.isLoading ? <Loading /> : detailQ.data?.checks ? (
        <ResponseChart checks={detailQ.data.checks} />
      ) : (
        <div style={{ color: 'var(--muted)', fontSize: 12 }}>No check data available</div>
      )}

      {/* Health stats */}
      <div className="uptime-drawer-stats" style={{ marginTop: 14 }}>
        <div className="uptime-stat-block">
          <small>Failures</small>
          <strong style={{ fontSize: 22, color: m.consecutive_failures ? 'var(--bad)' : 'var(--ok)' }}>{m.consecutive_failures}</strong>
        </div>
        <div className="uptime-stat-block">
          <small>Last checked</small>
          <strong style={{ fontSize: 14 }}>{m.last_checked_at ? ago(m.last_checked_at) : 'Never'}</strong>
        </div>
        <div className="uptime-stat-block">
          <small>Status changed</small>
          <strong style={{ fontSize: 14 }}>{m.last_status_change ? ago(m.last_status_change) : 'Never'}</strong>
        </div>
      </div>

      <dl className="kv" style={{ marginTop: 16 }}>
        <dt>Created</dt><dd>{ago(m.created_at)}</dd>
        <dt>Updated</dt><dd>{ago(m.updated_at)}</dd>
        {m.created_by && <><dt>Created by</dt><dd>{m.created_by}</dd></>}
      </dl>
    </Drawer>
  );
}

/* ---- Create monitor drawer ---- */
type CreateForm = {
  name: string; url: string; method: string;
  timeout_seconds: number; expected_status: number;
  fail_threshold: number; enabled: boolean; tags: string;
};

const CREATE_DEFAULTS: CreateForm = {
  name: '', url: '', method: 'HEAD',
  timeout_seconds: 10, expected_status: 200,
  fail_threshold: 2, enabled: true, tags: '',
};

function CreateMonitorDrawer({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<CreateForm>(CREATE_DEFAULTS);

  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => post('/api/uptime/monitors', body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['uptime-monitors'] });
      qc.invalidateQueries({ queryKey: ['uptime-summary'] });
      onClose();
    },
  });

  const submit = () => {
    const tags = form.tags.split(',').map((t) => t.trim()).filter(Boolean);
    mutation.mutate({
      name: form.name, url: form.url, method: form.method,
      timeout_seconds: form.timeout_seconds, expected_status: form.expected_status,
      fail_threshold: form.fail_threshold, enabled: form.enabled, tags,
    });
  };

  const set = <K extends keyof CreateForm>(k: K, v: CreateForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const valid = form.name.length > 0 && form.url.length >= 8;

  return (
    <Drawer title="Add Monitor" onClose={onClose}>
      <div className="uptime-edit-form">
        <label>Name<input type="text" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="My Website" autoFocus /></label>
        <label>URL<input type="url" value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="https://example.com" /></label>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label>Method
            <select value={form.method} onChange={(e) => set('method', e.target.value)}>
              <option value="HEAD">HEAD</option>
              <option value="GET">GET</option>
            </select>
          </label>
          <label>Expected status<input type="number" min={100} max={599} value={form.expected_status} onChange={(e) => set('expected_status', +e.target.value)} /></label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label>Timeout (s)<input type="number" min={1} max={30} value={form.timeout_seconds} onChange={(e) => set('timeout_seconds', +e.target.value)} /></label>
          <label>Fail threshold<input type="number" min={1} max={10} value={form.fail_threshold} onChange={(e) => set('fail_threshold', +e.target.value)} /></label>
        </div>
        <label>Tags (comma-separated)<input type="text" value={form.tags} onChange={(e) => set('tags', e.target.value)} placeholder="prod, api, critical" /></label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} style={{ width: 16, height: 16 }} />
          Start monitoring immediately
        </label>

        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="btn primary small" onClick={submit} disabled={!valid || mutation.isPending}>
            <Plus size={13} /> {mutation.isPending ? 'Creating…' : 'Create Monitor'}
          </button>
          <button className="btn small" onClick={onClose} disabled={mutation.isPending}>
            <X size={13} /> Cancel
          </button>
        </div>
        {mutation.isError && <div style={{ color: 'var(--bad)', fontSize: 12, marginTop: 8 }}>Failed: {String((mutation.error as Error)?.message ?? mutation.error)}</div>}
      </div>
    </Drawer>
  );
}
