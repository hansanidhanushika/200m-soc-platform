import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, Pause, Wifi, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox } from '../components/ui';
import { get } from '../lib/api';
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
        <strong style={{ color }}>{pct}%</strong>
      </div>
    </div>
  );
}

function HeartbeatBar({ status, failures }: { status: string; failures: number }) {
  const meta = STATUS_META[status] ?? STATUS_META.unknown;
  const segments = 24;
  const failSegs = Math.min(failures, segments);
  return (
    <div className="uptime-heartbeat-bar" aria-label={`${meta.label} — ${failures} failures`} role="img">
      {Array.from({ length: segments }, (_, i) => {
        const isFail = i >= segments - failSegs;
        const h = isFail ? 60 + Math.random() * 40 : 80 + Math.random() * 20;
        return (
          <span
            key={i}
            className="uptime-beat"
            style={{ background: isFail ? 'var(--bad)' : meta.color, height: `${h}%` }}
            title={isFail ? `Failure #${i - (segments - failSegs) + 1}` : meta.label}
          />
        );
      })}
    </div>
  );
}

export default function Uptime() {
  const [filter, setFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'cards' | 'table'>('cards');
  const [sel, setSel] = useState<string | null>(null);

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

      {/* KPI strip */}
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

      {/* Toolbar */}
      <div className="toolbar" style={{ marginBottom: 16 }}>
        <SearchBox value={search} onChange={setSearch} placeholder="Search monitors…" label="Search monitors" />
        <div role="tablist" style={{ display: 'flex', gap: 2, background: 'var(--soft)', borderRadius: 'var(--radius-sm)', padding: 2 }}>
          <button role="tab" aria-selected={view === 'cards'} className={`btn small${view === 'cards' ? ' primary' : ''}`} onClick={() => setView('cards')}>Cards</button>
          <button role="tab" aria-selected={view === 'table'} className={`btn small${view === 'table' ? ' primary' : ''}`} onClick={() => setView('table')}>Table</button>
        </div>
        {(filter || search) && <button className="btn small" onClick={() => { setFilter(''); setSearch(''); }}>Clear filters</button>}
      </div>

      {/* Content */}
      {rows.length === 0 ? <Empty>No monitors match this filter.</Empty> : view === 'cards' ? (
        <div className="uptime-grid">
          {rows.map((m, i) => {
            const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
            const pct = uptimePercent(m);
            return (
              <button
                key={m.id}
                type="button"
                className="uptime-card"
                data-status={m.status}
                style={{ '--_accent': meta.color, animationDelay: `${i * 40}ms` } as React.CSSProperties}
                onClick={() => setSel(m.id)}
              >
                <div className="uptime-card-header">
                  <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
                    <span className="uptime-status-dot" />
                    {meta.label}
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

                <HeartbeatBar status={m.status} failures={m.consecutive_failures} />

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
    </>
  );
}

function MonitorDrawer({ monitor: m, onClose }: { monitor: Monitor; onClose: () => void }) {
  const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
  const pct = uptimePercent(m);
  return (
    <Drawer title={m.name} onClose={onClose}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 20 }}>
        <UptimeRing pct={pct} color={meta.color} size={72} />
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
            <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
              <span className="uptime-status-dot" />{meta.label}
            </span>
          </div>
          <a href={m.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
            {m.url}<ExternalLink size={12} />
          </a>
        </div>
      </div>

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

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Health</h3>
      <HeartbeatBar status={m.status} failures={m.consecutive_failures} />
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
