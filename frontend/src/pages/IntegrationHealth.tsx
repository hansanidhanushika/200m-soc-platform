import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, CheckCircle2, ExternalLink, Pause, Power, Server, Wifi, WifiOff, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox } from '../components/ui';
import { get } from '../lib/api';
import { ago } from '../lib/format';
import { REFRESH_MS } from '../lib/refresh';

type ToolHealth = {
  id: string; name: string; label: string; type: string; enabled: boolean; status: string;
  health_status: 'healthy' | 'degraded' | 'down' | 'paused' | 'disabled';
  config: Record<string, unknown>;
  poll_interval: number;
  webhook: { enabled: boolean; url: string | null };
  capabilities: string[];
  health: {
    last_success_at: string | null; last_attempt_at: string | null;
    last_error: string; error_count: number;
    items_today: number; items_total: number;
    lag_seconds: number | null;
  } | null;
};
type HealthData = {
  total: number; counts: Record<string, number>;
  avg_lag_seconds: number | null; total_errors: number; total_items_today: number;
  tools: ToolHealth[];
};

const STATUS_META: Record<string, { color: string; bg: string; icon: typeof CheckCircle2; label: string }> = {
  healthy:  { color: 'var(--ok)',    bg: 'var(--ok-bg)',   icon: CheckCircle2,  label: 'Healthy' },
  degraded: { color: 'var(--warn)',  bg: 'var(--warn-bg)', icon: AlertTriangle, label: 'Degraded' },
  down:     { color: 'var(--bad)',   bg: 'var(--bad-bg)',  icon: XCircle,       label: 'Down' },
  paused:   { color: 'var(--muted)', bg: 'var(--soft)',    icon: Pause,         label: 'Paused' },
  disabled: { color: 'var(--muted)', bg: 'var(--soft)',    icon: Pause,         label: 'Disabled' },
};

function lagColor(s: number): string {
  if (s <= 30) return 'var(--ok)';
  if (s <= 120) return 'var(--warn)';
  return 'var(--bad)';
}

function HealthBar({ tool }: { tool: ToolHealth }) {
  const h = tool.health;
  if (!h) return <span style={{ color: 'var(--muted)' }}>—</span>;
  const meta = STATUS_META[tool.health_status] ?? STATUS_META.disabled;
  const segments = 20;
  const errorRatio = Math.min(h.error_count / Math.max(segments, 1), 1);
  const errorSegs = Math.round(errorRatio * segments);
  return (
    <div className="uptime-heartbeat-bar" aria-label={`${meta.label} — ${h.error_count} errors`} role="img" style={{ height: 18 }}>
      {Array.from({ length: segments }, (_, i) => (
        <span
          key={i}
          className="uptime-beat"
          style={{ background: i >= segments - errorSegs ? 'var(--bad)' : meta.color }}
          title={i >= segments - errorSegs ? `Error period` : meta.label}
        />
      ))}
    </div>
  );
}

export default function IntegrationHealth() {
  const [filter, setFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'cards' | 'table'>('cards');
  const [sel, setSel] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['integration-health'], queryFn: () => get<HealthData>('/api/integrations/health'), refetchInterval: REFRESH_MS });

  const rows = useMemo(() => {
    if (!q.data) return [];
    let r = q.data.tools;
    if (filter) r = r.filter((t) => t.health_status === filter);
    if (search) {
      const s = search.toLowerCase();
      r = r.filter((t) => t.name.toLowerCase().includes(s) || t.label.toLowerCase().includes(s) || t.type.toLowerCase().includes(s));
    }
    return r;
  }, [q.data, filter, search]);

  const selTool = sel && q.data ? q.data.tools.find((t) => t.id === sel) : null;

  if (q.isLoading) return <><PageHead title="Integration Health" sub="Live status of every connected tool." /><Loading /></>;
  if (q.error) return <><PageHead title="Integration Health" sub="Live status of every connected tool." /><ErrorBox error={q.error} /></>;
  const d = q.data!;

  return (
    <>
      <PageHead title="Integration Health" sub="Live status, sync lag, error counts and health across every connected tool." eyebrow="WORKSPACE" />

      {/* KPI strip */}
      <div className="kpi-row" style={{ marginBottom: 16 }}>
        <button type="button" className="kpi" style={{ cursor: 'pointer', border: !filter ? '2px solid var(--accent)' : undefined, textAlign: 'left' }} onClick={() => setFilter('')}>
          <Activity size={18} style={{ color: 'var(--accent)' }} /><div><strong>{d.total}</strong><small>Tools linked</small></div>
        </button>
        {(['healthy', 'degraded', 'down', 'paused'] as const).map((k) => {
          const meta = STATUS_META[k];
          return (
            <button key={k} type="button" className="kpi" style={{ cursor: 'pointer', border: filter === k ? `2px solid ${meta.color}` : undefined, textAlign: 'left' }} onClick={() => setFilter((f) => (f === k ? '' : k))}>
              <meta.icon size={18} style={{ color: meta.color }} /><div><strong>{d.counts[k] ?? 0}</strong><small>{meta.label}</small></div>
            </button>
          );
        })}
        <div className="kpi"><div><strong style={{ color: d.avg_lag_seconds != null ? lagColor(d.avg_lag_seconds) : undefined }}>{d.avg_lag_seconds != null ? `${Math.round(d.avg_lag_seconds)}s` : '—'}</strong><small>Avg sync lag</small></div></div>
        <div className="kpi"><div><strong style={{ color: d.total_errors ? 'var(--bad)' : undefined }}>{d.total_errors}</strong><small>Active errors</small></div></div>
        <div className="kpi"><div><strong>{d.total_items_today.toLocaleString()}</strong><small>Items today</small></div></div>
      </div>

      {/* Toolbar */}
      <div className="toolbar" style={{ marginBottom: 16 }}>
        <SearchBox value={search} onChange={setSearch} placeholder="Search tools…" label="Search tools" />
        <div role="tablist" style={{ display: 'flex', gap: 2, background: 'var(--soft)', borderRadius: 'var(--radius-sm)', padding: 2 }}>
          <button role="tab" aria-selected={view === 'cards'} className={`btn small${view === 'cards' ? ' primary' : ''}`} onClick={() => setView('cards')}>Cards</button>
          <button role="tab" aria-selected={view === 'table'} className={`btn small${view === 'table' ? ' primary' : ''}`} onClick={() => setView('table')}>Table</button>
        </div>
        {(filter || search) && <button className="btn small" onClick={() => { setFilter(''); setSearch(''); }}>Clear filters</button>}
      </div>

      {/* Content */}
      {rows.length === 0 ? <Empty>No tools match this filter.</Empty> : view === 'cards' ? (
        <div className="uptime-grid">
          {rows.map((t) => {
            const meta = STATUS_META[t.health_status] ?? STATUS_META.disabled;
            const isConnected = t.enabled && (t.health_status === 'healthy' || t.health_status === 'degraded');
            const url = (t.config as Record<string, unknown>)?.url as string | undefined;
            return (
              <button key={t.id} type="button" className="uptime-card" data-status={t.health_status === 'healthy' ? 'up' : t.health_status === 'down' ? 'down' : undefined} onClick={() => setSel(t.id)}>
                <div className="uptime-card-header">
                  <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
                    <meta.icon size={13} />{meta.label}
                  </span>
                  <span className={`integration-conn-badge${isConnected ? ' connected' : ' disconnected'}`}>
                    {isConnected ? <><Wifi size={12} />Connected</> : <><WifiOff size={12} />Disconnected</>}
                  </span>
                </div>
                <div className="uptime-card-name">{t.name}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="uptime-card-type"><Server size={13} />{t.label}</span>
                  {url && <span className="uptime-card-url">{url}</span>}
                </div>
                <HealthBar tool={t} />
                <div className="uptime-card-stats">
                  <div><small>Lag</small><strong style={{ color: t.health?.lag_seconds != null ? lagColor(t.health.lag_seconds) : undefined }}>{t.health?.lag_seconds != null ? `${Math.round(t.health.lag_seconds)}s` : '—'}</strong></div>
                  <div><small>Items today</small><strong>{t.health?.items_today ?? 0}</strong></div>
                  <div><small>Last check</small><strong>{t.health?.last_attempt_at ? ago(t.health.last_attempt_at) : '—'}</strong></div>
                  <div><small>Errors</small><strong style={{ color: t.health?.error_count ? 'var(--bad)' : undefined }}>{t.health?.error_count ?? 0}</strong></div>
                </div>
                {t.health?.last_error && (
                  <div className="uptime-card-cert-warn">
                    <AlertTriangle size={13} /> {t.health.last_error.slice(0, 80)}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Status</th><th>Tool</th><th>Type</th><th>Connection</th><th>Last check</th><th>Lag</th><th>Items today</th><th>Total</th><th>Errors</th></tr></thead>
            <tbody>{rows.map((t) => {
              const meta = STATUS_META[t.health_status] ?? STATUS_META.disabled;
              const isConnected = t.enabled && (t.health_status === 'healthy' || t.health_status === 'degraded');
              return (
                <tr key={t.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => setSel(t.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(t.id)}>
                  <td><span className="row" style={{ gap: 6, alignItems: 'center' }}><meta.icon size={14} style={{ color: meta.color }} />{meta.label}</span></td>
                  <td style={{ fontWeight: 600 }}>{t.name}</td>
                  <td>{t.label}</td>
                  <td><span className={`integration-conn-badge${isConnected ? ' connected' : ' disconnected'}`} style={{ fontSize: 11 }}>{isConnected ? <><Wifi size={11} />Connected</> : <><WifiOff size={11} />Disconnected</>}</span></td>
                  <td>{t.health?.last_attempt_at ? ago(t.health.last_attempt_at) : '—'}</td>
                  <td style={{ color: t.health?.lag_seconds != null ? lagColor(t.health.lag_seconds) : undefined }}>{t.health?.lag_seconds != null ? `${Math.round(t.health.lag_seconds)}s` : '—'}</td>
                  <td>{t.health?.items_today ?? 0}</td>
                  <td>{t.health?.items_total?.toLocaleString() ?? 0}</td>
                  <td>{t.health?.error_count ? <span style={{ color: 'var(--bad)' }}>{t.health.error_count}{t.health.last_error ? ` — ${t.health.last_error.slice(0, 50)}` : ''}</span> : 0}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}

      {/* Detail drawer */}
      {selTool && <ToolDrawer tool={selTool} onClose={() => setSel(null)} />}
    </>
  );
}

function ToolDrawer({ tool: t, onClose }: { tool: ToolHealth; onClose: () => void }) {
  const meta = STATUS_META[t.health_status] ?? STATUS_META.disabled;
  const h = t.health;
  const isConnected = t.enabled && (t.health_status === 'healthy' || t.health_status === 'degraded');
  const url = (t.config as Record<string, unknown>)?.url as string | undefined;
  return (
    <Drawer title={t.name} onClose={onClose}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
          <meta.icon size={14} />{meta.label}
        </span>
        <span style={{ color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
          <Server size={14} />{t.label}
        </span>
        <span className={`integration-conn-badge${isConnected ? ' connected' : ' disconnected'}`}>
          {isConnected ? <><Wifi size={12} />Connected</> : <><WifiOff size={12} />Disconnected</>}
        </span>
      </div>
      {url && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 16, padding: '6px 10px', borderRadius: 'var(--radius-sm)', background: 'var(--soft)', fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--muted)', overflow: 'hidden' }}>
          <ExternalLink size={13} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{url}</span>
        </div>
      )}

      <dl className="kv">
        <dt>Type</dt><dd>{t.type}</dd>
        <dt>Connector</dt><dd>{t.label}</dd>
        <dt>Enabled</dt><dd>{t.enabled ? 'Yes' : 'No'}</dd>
        <dt>Status</dt><dd>{t.status}</dd>
        <dt>Poll interval</dt><dd>{t.poll_interval}s</dd>
        <dt>Webhook</dt><dd>{t.webhook?.enabled ? 'Enabled' : 'Disabled'}{t.webhook?.url ? ` — ${t.webhook.url}` : ''}</dd>
        {t.capabilities?.length > 0 && <><dt>Capabilities</dt><dd>{t.capabilities.join(', ')}</dd></>}
      </dl>

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Health</h3>
      <HealthBar tool={t} />
      {h ? (
        <>
          <div className="uptime-drawer-stats" style={{ marginTop: 12 }}>
            <div className="uptime-stat-block">
              <small>Sync lag</small>
              <strong style={{ fontSize: 20, color: h.lag_seconds != null ? lagColor(h.lag_seconds) : undefined }}>{h.lag_seconds != null ? `${Math.round(h.lag_seconds)}s` : '—'}</strong>
            </div>
            <div className="uptime-stat-block">
              <small>Items today</small>
              <strong style={{ fontSize: 20 }}>{h.items_today.toLocaleString()}</strong>
            </div>
            <div className="uptime-stat-block">
              <small>Items total</small>
              <strong style={{ fontSize: 20 }}>{h.items_total.toLocaleString()}</strong>
            </div>
          </div>

          <dl className="kv" style={{ marginTop: 16 }}>
            <dt>Last success</dt><dd>{h.last_success_at ? ago(h.last_success_at) : 'Never'}</dd>
            <dt>Last attempt</dt><dd>{h.last_attempt_at ? ago(h.last_attempt_at) : 'Never'}</dd>
            <dt>Error count</dt><dd style={{ color: h.error_count ? 'var(--bad)' : 'var(--ok)' }}>{h.error_count}</dd>
          </dl>

          {h.last_error && (
            <>
              <h3 style={{ marginTop: 20, marginBottom: 8 }}>Last error</h3>
              <div style={{ padding: '8px 12px', borderRadius: 'var(--radius-sm)', background: 'var(--bad-bg)', color: 'var(--bad)', fontSize: 13, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                {h.last_error}
              </div>
            </>
          )}
        </>
      ) : (
        <p style={{ color: 'var(--muted)', marginTop: 8 }}>No health data available yet.</p>
      )}
    </Drawer>
  );
}
