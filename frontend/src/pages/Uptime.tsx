import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, Pause, XCircle } from 'lucide-react';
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

function HeartbeatBar({ status, failures }: { status: string; failures: number }) {
  const meta = STATUS_META[status] ?? STATUS_META.unknown;
  const segments = 20;
  const failSegs = Math.min(failures, segments);
  return (
    <div className="uptime-heartbeat-bar" aria-label={`${meta.label} — ${failures} failures`} role="img" style={{ height: 18 }}>
      {Array.from({ length: segments }, (_, i) => (
        <span
          key={i}
          className="uptime-beat"
          style={{ background: i >= segments - failSegs ? 'var(--bad)' : meta.color }}
          title={i >= segments - failSegs ? 'Failure' : meta.label}
        />
      ))}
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
          {rows.map((m) => {
            const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
            return (
              <button key={m.id} type="button" className="uptime-card" onClick={() => setSel(m.id)}>
                <div className="uptime-card-header">
                  <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
                    <meta.icon size={13} />{meta.label}
                  </span>
                  <span className="uptime-card-type">{m.method}</span>
                </div>
                <div className="uptime-card-name">{m.name}</div>
                <div className="uptime-card-url">{m.url}</div>
                <HeartbeatBar status={m.status} failures={m.consecutive_failures} />
                <div className="uptime-card-stats">
                  <div><small>Interval</small><strong>{m.interval_seconds}s</strong></div>
                  <div><small>Last check</small><strong>{m.last_checked_at ? ago(m.last_checked_at) : '—'}</strong></div>
                  <div><small>Failures</small><strong style={{ color: m.consecutive_failures ? 'var(--bad)' : undefined }}>{m.consecutive_failures}</strong></div>
                  <div><small>Threshold</small><strong>{m.fail_threshold}</strong></div>
                </div>
                {m.consecutive_failures >= m.fail_threshold && (
                  <div className="uptime-card-cert-warn">
                    <AlertTriangle size={13} /> Failure threshold reached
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
                  <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.url}</td>
                  <td>{m.method}</td>
                  <td>{m.interval_seconds}s</td>
                  <td>{m.last_checked_at ? ago(m.last_checked_at) : '—'}</td>
                  <td style={{ color: m.consecutive_failures ? 'var(--bad)' : undefined }}>{m.consecutive_failures}</td>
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
  return (
    <Drawer title={m.name} onClose={onClose}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16 }}>
        <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
          <meta.icon size={14} />{meta.label}
        </span>
        <a href={m.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
          {m.url}<ExternalLink size={12} />
        </a>
      </div>

      <dl className="kv">
        <dt>Method</dt><dd>{m.method}</dd>
        <dt>Expected status</dt><dd>{m.expected_status}</dd>
        <dt>Interval</dt><dd>{m.interval_seconds}s</dd>
        <dt>Timeout</dt><dd>{m.timeout_seconds}s</dd>
        <dt>Fail threshold</dt><dd>{m.fail_threshold}</dd>
        <dt>Enabled</dt><dd>{m.enabled ? 'Yes' : 'No'}</dd>
        {m.tags.length > 0 && <><dt>Tags</dt><dd>{m.tags.join(', ')}</dd></>}
        {m.notify_channels.length > 0 && <><dt>Notify</dt><dd>{m.notify_channels.join(', ')}</dd></>}
      </dl>

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Health</h3>
      <HeartbeatBar status={m.status} failures={m.consecutive_failures} />
      <div className="uptime-drawer-stats" style={{ marginTop: 12 }}>
        <div className="uptime-stat-block">
          <small>Consecutive failures</small>
          <strong style={{ fontSize: 20, color: m.consecutive_failures ? 'var(--bad)' : 'var(--ok)' }}>{m.consecutive_failures}</strong>
        </div>
        <div className="uptime-stat-block">
          <small>Last checked</small>
          <strong style={{ fontSize: 14 }}>{m.last_checked_at ? ago(m.last_checked_at) : 'Never'}</strong>
        </div>
        <div className="uptime-stat-block">
          <small>Last status change</small>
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
