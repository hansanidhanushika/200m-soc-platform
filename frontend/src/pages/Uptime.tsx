import { Activity, AlertTriangle, CheckCircle2, Clock, Globe, PauseCircle, Server, Wifi, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox } from '../components/ui';
import { ago } from '../lib/format';
import { useAuth } from '../lib/auth';

/* ---------------------------------------------------------------- types */
type MonitorStatus = 'up' | 'down' | 'degraded' | 'paused' | 'pending';
type MonitorType = 'http' | 'tcp' | 'ping' | 'dns' | 'docker' | 'database' | 'ssl' | 'keyword' | 'grpc' | 'port';
type Heartbeat = { time: string; status: MonitorStatus; latency: number; message?: string };
type CertInfo = { issuer: string; valid_from: string; valid_to: string; days_remaining: number };
type Monitor = {
  id: string; name: string; url: string; type: MonitorType; status: MonitorStatus;
  interval: number; timeout: number; retries: number;
  uptime_24h: number; uptime_7d: number; uptime_30d: number;
  avg_latency: number; current_latency: number; max_latency: number;
  last_check: string | null; next_check: string | null;
  last_down: string | null; down_count_30d: number;
  heartbeats: Heartbeat[]; cert?: CertInfo;
  tags: string[]; group: string;
};
type UptimeData = {
  monitors: Monitor[];
  summary: { total: number; up: number; down: number; degraded: number; paused: number; avg_uptime_30d: number; avg_latency: number };
};

/* ---------------------------------------------------------------- status meta */
const STATUS_META: Record<MonitorStatus, { color: string; bg: string; icon: typeof CheckCircle2; label: string }> = {
  up:       { color: 'var(--ok)',    bg: 'var(--ok-bg)',   icon: CheckCircle2,  label: 'Up' },
  down:     { color: 'var(--bad)',   bg: 'var(--bad-bg)',  icon: XCircle,       label: 'Down' },
  degraded: { color: 'var(--warn)',  bg: 'var(--warn-bg)', icon: AlertTriangle, label: 'Degraded' },
  paused:   { color: 'var(--muted)', bg: 'var(--soft)',    icon: PauseCircle,   label: 'Paused' },
  pending:  { color: 'var(--muted)', bg: 'var(--soft)',    icon: Clock,         label: 'Pending' },
};

const TYPE_ICON: Record<MonitorType, typeof Globe> = {
  http: Globe, tcp: Server, ping: Wifi, dns: Activity, docker: Server,
  database: Server, ssl: CheckCircle2, keyword: Globe, grpc: Server, port: Server,
};

/* ---------------------------------------------------------------- mock data */
function generateMockData(): UptimeData {
  const now = Date.now();
  const statuses: MonitorStatus[] = ['up', 'up', 'up', 'up', 'up', 'up', 'down', 'degraded', 'paused', 'up', 'up', 'up'];
  const groups = ['Production', 'Production', 'Production', 'Production', 'Staging', 'Staging', 'Production', 'Production', 'Development', 'Production', 'Production', 'Production'];
  const monitors: Monitor[] = [
    { name: 'SOC Dashboard', url: 'https://soc.200m.lk', type: 'http' },
    { name: 'Wazuh Manager', url: 'https://wazuh.200m.lk:55000', type: 'http' },
    { name: 'Keycloak SSO', url: 'https://auth.200m.lk', type: 'http' },
    { name: 'PostgreSQL', url: 'tcp://10.0.0.11:5432', type: 'database' },
    { name: 'Staging API', url: 'https://staging-api.200m.lk', type: 'http' },
    { name: 'Grafana', url: 'https://grafana.200m.lk', type: 'http' },
    { name: 'Mail Server', url: 'smtp://mail.200m.lk:587', type: 'tcp' },
    { name: 'DNS Resolver', url: '10.0.0.1', type: 'dns' },
    { name: 'Dev Server', url: 'https://dev.200m.lk', type: 'http' },
    { name: 'MISP Instance', url: 'https://misp.200m.lk', type: 'http' },
    { name: 'TheHive', url: 'https://thehive.200m.lk', type: 'http' },
    { name: 'Cortex', url: 'https://cortex.200m.lk', type: 'http' },
  ].map((m, i) => {
    const status = statuses[i];
    const latBase = status === 'down' ? 0 : status === 'degraded' ? 800 : 50 + Math.random() * 200;
    const heartbeats: Heartbeat[] = Array.from({ length: 48 }, (_, j) => ({
      time: new Date(now - (47 - j) * 30 * 60_000).toISOString(),
      status: j > 44 && status === 'down' ? 'down' : j > 42 && status === 'degraded' ? 'degraded' : 'up',
      latency: Math.round(latBase + (Math.random() - 0.5) * 40),
      message: j > 44 && status === 'down' ? 'Connection refused' : undefined,
    }));
    return {
      id: `mon-${i + 1}`,
      name: m.name,
      url: m.url,
      type: m.type as MonitorType,
      status,
      interval: 60,
      timeout: 10,
      retries: 3,
      uptime_24h: status === 'down' ? 94.2 : status === 'degraded' ? 97.8 : 99.5 + Math.random() * 0.5,
      uptime_7d: status === 'down' ? 96.1 : status === 'degraded' ? 98.5 : 99.8 + Math.random() * 0.2,
      uptime_30d: status === 'down' ? 97.5 : status === 'degraded' ? 99.1 : 99.9 + Math.random() * 0.1,
      avg_latency: Math.round(latBase),
      current_latency: Math.round(latBase + (Math.random() - 0.5) * 20),
      max_latency: Math.round(latBase * 3),
      last_check: new Date(now - Math.random() * 60_000).toISOString(),
      next_check: new Date(now + 60_000 - Math.random() * 30_000).toISOString(),
      last_down: status === 'down' ? new Date(now - 15 * 60_000).toISOString() : status === 'up' ? new Date(now - (2 + Math.random() * 5) * 86_400_000).toISOString() : null,
      down_count_30d: status === 'down' ? 3 : Math.floor(Math.random() * 2),
      heartbeats,
      cert: m.type === 'http' && m.url.startsWith('https') ? {
        issuer: "Let's Encrypt",
        valid_from: new Date(now - 60 * 86_400_000).toISOString(),
        valid_to: new Date(now + (30 + Math.floor(Math.random() * 60)) * 86_400_000).toISOString(),
        days_remaining: 30 + Math.floor(Math.random() * 60),
      } : undefined,
      tags: [m.type === 'http' ? 'web' : m.type, ...(i < 4 ? ['critical'] : [])],
      group: groups[i],
    };
  });
  const up = monitors.filter(m => m.status === 'up').length;
  const down = monitors.filter(m => m.status === 'down').length;
  const degraded = monitors.filter(m => m.status === 'degraded').length;
  const paused = monitors.filter(m => m.status === 'paused').length;
  return {
    monitors,
    summary: {
      total: monitors.length,
      up, down, degraded, paused,
      avg_uptime_30d: monitors.reduce((s, m) => s + m.uptime_30d, 0) / monitors.length,
      avg_latency: Math.round(monitors.filter(m => m.status !== 'paused').reduce((s, m) => s + m.avg_latency, 0) / monitors.filter(m => m.status !== 'paused').length),
    },
  };
}

const MOCK = generateMockData();

/* ---------------------------------------------------------------- helpers */
function uptimeColor(pct: number): string {
  if (pct >= 99.9) return 'var(--ok)';
  if (pct >= 99) return 'var(--warn)';
  return 'var(--bad)';
}

function latencyColor(ms: number): string {
  if (ms <= 200) return 'var(--ok)';
  if (ms <= 500) return 'var(--warn)';
  return 'var(--bad)';
}

function HeartbeatBar({ beats }: { beats: Heartbeat[] }) {
  const last = beats.slice(-45);
  return (
    <div className="uptime-heartbeat-bar" aria-label="Heartbeat timeline" role="img">
      {last.map((b, i) => {
        const meta = STATUS_META[b.status];
        return (
          <span
            key={i}
            className="uptime-beat"
            style={{ background: meta.color }}
            title={`${new Date(b.time).toLocaleTimeString()} — ${meta.label} (${b.latency}ms)${b.message ? ` — ${b.message}` : ''}`}
          />
        );
      })}
    </div>
  );
}

function UptimePill({ pct }: { pct: number }) {
  return <span className="uptime-pill" style={{ color: uptimeColor(pct) }}>{pct.toFixed(2)}%</span>;
}

/* ---------------------------------------------------------------- main */
export default function Uptime() {
  const { can } = useAuth();
  const [filter, setFilter] = useState<MonitorStatus | ''>('');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [view, setView] = useState<'cards' | 'table'>('cards');

  // Replace with real API call when backend is ready
  // const q = useQuery({ queryKey: ['uptime'], queryFn: () => get<UptimeData>('/api/uptime/monitors'), refetchInterval: REFRESH_MS });
  const data = MOCK;
  const isLoading = false;
  const error = null;

  const groups = useMemo(() => [...new Set(data.monitors.map(m => m.group))].sort(), [data]);

  const rows = useMemo(() => {
    let r = data.monitors;
    if (filter) r = r.filter(m => m.status === filter);
    if (group) r = r.filter(m => m.group === group);
    if (search) {
      const q = search.toLowerCase();
      r = r.filter(m => m.name.toLowerCase().includes(q) || m.url.toLowerCase().includes(q) || m.tags.some(t => t.includes(q)));
    }
    return r;
  }, [data, filter, group, search]);

  const selMon = sel ? data.monitors.find(m => m.id === sel) : null;

  if (isLoading) return <><PageHead title="Uptime Monitoring" sub="Website and service availability monitoring." /><Loading /></>;
  if (error) return <><PageHead title="Uptime Monitoring" sub="Website and service availability monitoring." /><ErrorBox error={error} /></>;

  const s = data.summary;

  return (
    <>
      <PageHead title="Uptime Monitoring" sub="Real-time availability, latency and certificate health across all monitored endpoints." eyebrow="POSTURE">
        {can('integrations.write') && <button className="btn primary" disabled>+ Add Monitor</button>}
      </PageHead>

      {/* KPI strip */}
      <div className="kpi-row" style={{ marginBottom: 16 }}>
        <button type="button" className="kpi" style={{ cursor: 'pointer', border: !filter ? '2px solid var(--accent)' : undefined, textAlign: 'left' }} onClick={() => setFilter('')}>
          <Activity size={18} style={{ color: 'var(--accent)' }} /><div><strong>{s.total}</strong><small>Total monitors</small></div>
        </button>
        {(['up', 'down', 'degraded', 'paused'] as const).map(k => {
          const meta = STATUS_META[k];
          return (
            <button key={k} type="button" className="kpi" style={{ cursor: 'pointer', border: filter === k ? `2px solid ${meta.color}` : undefined, textAlign: 'left' }} onClick={() => setFilter(f => f === k ? '' : k)}>
              <meta.icon size={18} style={{ color: meta.color }} /><div><strong>{s[k]}</strong><small>{meta.label}</small></div>
            </button>
          );
        })}
        <div className="kpi"><div><strong style={{ color: uptimeColor(s.avg_uptime_30d) }}>{s.avg_uptime_30d.toFixed(2)}%</strong><small>Avg uptime (30d)</small></div></div>
        <div className="kpi"><div><strong style={{ color: latencyColor(s.avg_latency) }}>{s.avg_latency}ms</strong><small>Avg latency</small></div></div>
      </div>

      {/* Toolbar */}
      <div className="toolbar" style={{ marginBottom: 16 }}>
        <SearchBox value={search} onChange={setSearch} placeholder="Search monitors…" label="Search monitors" />
        <select value={group} onChange={e => setGroup(e.target.value)} aria-label="Filter by group" style={{ padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}>
          <option value="">All groups</option>
          {groups.map(g => <option key={g} value={g}>{g}</option>)}
        </select>
        <div role="tablist" style={{ display: 'flex', gap: 2, background: 'var(--soft)', borderRadius: 'var(--radius-sm)', padding: 2 }}>
          <button role="tab" aria-selected={view === 'cards'} className={`btn small${view === 'cards' ? ' primary' : ''}`} onClick={() => setView('cards')}>Cards</button>
          <button role="tab" aria-selected={view === 'table'} className={`btn small${view === 'table' ? ' primary' : ''}`} onClick={() => setView('table')}>Table</button>
        </div>
        {(filter || search || group) && <button className="btn small" onClick={() => { setFilter(''); setSearch(''); setGroup(''); }}>Clear filters</button>}
      </div>

      {/* Content */}
      {rows.length === 0 ? <Empty>No monitors match these filters.</Empty> : view === 'cards' ? (
        <div className="uptime-grid">
          {rows.map(m => {
            const meta = STATUS_META[m.status];
            const TypeIcon = TYPE_ICON[m.type] || Globe;
            return (
              <button key={m.id} type="button" className="uptime-card" onClick={() => setSel(m.id)}>
                <div className="uptime-card-header">
                  <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
                    <meta.icon size={13} />{meta.label}
                  </span>
                  <span className="uptime-card-type"><TypeIcon size={13} />{m.type.toUpperCase()}</span>
                </div>
                <div className="uptime-card-name">{m.name}</div>
                <div className="uptime-card-url mono">{m.url}</div>
                <HeartbeatBar beats={m.heartbeats} />
                <div className="uptime-card-stats">
                  <div><small>Uptime</small><strong><UptimePill pct={m.uptime_24h} /></strong></div>
                  <div><small>Latency</small><strong style={{ color: latencyColor(m.current_latency) }}>{m.current_latency}ms</strong></div>
                  <div><small>Checked</small><strong>{m.last_check ? ago(m.last_check) : '—'}</strong></div>
                </div>
                {m.cert && m.cert.days_remaining < 30 && (
                  <div className="uptime-card-cert-warn">
                    <AlertTriangle size={13} /> SSL expires in {m.cert.days_remaining} days
                  </div>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Status</th><th>Name</th><th>URL</th><th>Type</th><th>Uptime 24h</th><th>Uptime 30d</th><th>Latency</th><th>Last check</th><th>SSL</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(m => {
                const meta = STATUS_META[m.status];
                return (
                  <tr key={m.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => setSel(m.id)} onKeyDown={e => e.key === 'Enter' && setSel(m.id)}>
                    <td><span className="row" style={{ gap: 6, alignItems: 'center' }}><meta.icon size={14} style={{ color: meta.color }} />{meta.label}</span></td>
                    <td style={{ fontWeight: 600 }}>{m.name}</td>
                    <td className="mono" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.url}</td>
                    <td>{m.type.toUpperCase()}</td>
                    <td><UptimePill pct={m.uptime_24h} /></td>
                    <td><UptimePill pct={m.uptime_30d} /></td>
                    <td style={{ color: latencyColor(m.current_latency) }}>{m.current_latency}ms</td>
                    <td>{m.last_check ? ago(m.last_check) : '—'}</td>
                    <td>{m.cert ? (
                      <span style={{ color: m.cert.days_remaining < 14 ? 'var(--bad)' : m.cert.days_remaining < 30 ? 'var(--warn)' : 'var(--ok)' }}>
                        {m.cert.days_remaining}d
                      </span>
                    ) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Detail drawer */}
      {selMon && <MonitorDrawer monitor={selMon} onClose={() => setSel(null)} />}
    </>
  );
}

/* ---------------------------------------------------------------- drawer */
function MonitorDrawer({ monitor: m, onClose }: { monitor: Monitor; onClose: () => void }) {
  const meta = STATUS_META[m.status];
  const TypeIcon = TYPE_ICON[m.type] || Globe;
  return (
    <Drawer title={m.name} onClose={onClose}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16 }}>
        <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
          <meta.icon size={14} />{meta.label}
        </span>
        <span style={{ color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
          <TypeIcon size={14} />{m.type.toUpperCase()}
        </span>
      </div>

      <dl className="kv">
        <dt>URL</dt><dd className="mono" style={{ wordBreak: 'break-all' }}>{m.url}</dd>
        <dt>Check interval</dt><dd>Every {m.interval}s</dd>
        <dt>Timeout</dt><dd>{m.timeout}s</dd>
        <dt>Retries</dt><dd>{m.retries}</dd>
        <dt>Group</dt><dd>{m.group}</dd>
        <dt>Tags</dt><dd>{m.tags.length ? m.tags.join(', ') : '—'}</dd>
      </dl>

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Uptime</h3>
      <div className="uptime-drawer-stats">
        <div className="uptime-stat-block">
          <small>24 hours</small>
          <strong style={{ color: uptimeColor(m.uptime_24h), fontSize: 20 }}>{m.uptime_24h.toFixed(2)}%</strong>
        </div>
        <div className="uptime-stat-block">
          <small>7 days</small>
          <strong style={{ color: uptimeColor(m.uptime_7d), fontSize: 20 }}>{m.uptime_7d.toFixed(2)}%</strong>
        </div>
        <div className="uptime-stat-block">
          <small>30 days</small>
          <strong style={{ color: uptimeColor(m.uptime_30d), fontSize: 20 }}>{m.uptime_30d.toFixed(2)}%</strong>
        </div>
      </div>

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Latency</h3>
      <div className="uptime-drawer-stats">
        <div className="uptime-stat-block">
          <small>Current</small>
          <strong style={{ color: latencyColor(m.current_latency), fontSize: 20 }}>{m.current_latency}ms</strong>
        </div>
        <div className="uptime-stat-block">
          <small>Average</small>
          <strong style={{ color: latencyColor(m.avg_latency), fontSize: 20 }}>{m.avg_latency}ms</strong>
        </div>
        <div className="uptime-stat-block">
          <small>Peak</small>
          <strong style={{ color: latencyColor(m.max_latency), fontSize: 20 }}>{m.max_latency}ms</strong>
        </div>
      </div>

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Heartbeat (last 24h)</h3>
      <HeartbeatBar beats={m.heartbeats} />
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11, color: 'var(--muted)' }}>
        <span>24h ago</span><span>Now</span>
      </div>

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Incidents (30d)</h3>
      <dl className="kv">
        <dt>Down count</dt><dd style={{ color: m.down_count_30d ? 'var(--bad)' : 'var(--ok)' }}>{m.down_count_30d}</dd>
        <dt>Last downtime</dt><dd>{m.last_down ? ago(m.last_down) : 'Never'}</dd>
      </dl>

      {m.cert && (
        <>
          <h3 style={{ marginTop: 20, marginBottom: 12 }}>SSL Certificate</h3>
          <dl className="kv">
            <dt>Issuer</dt><dd>{m.cert.issuer}</dd>
            <dt>Valid from</dt><dd>{new Date(m.cert.valid_from).toLocaleDateString()}</dd>
            <dt>Valid to</dt><dd>{new Date(m.cert.valid_to).toLocaleDateString()}</dd>
            <dt>Days remaining</dt><dd style={{ color: m.cert.days_remaining < 14 ? 'var(--bad)' : m.cert.days_remaining < 30 ? 'var(--warn)' : 'var(--ok)', fontWeight: 600 }}>{m.cert.days_remaining} days</dd>
          </dl>
        </>
      )}

      <h3 style={{ marginTop: 20, marginBottom: 12 }}>Recent checks</h3>
      <div className="table-wrap" style={{ maxHeight: 300, overflow: 'auto' }}>
        <table>
          <thead><tr><th>Time</th><th>Status</th><th>Latency</th><th>Message</th></tr></thead>
          <tbody>
            {[...m.heartbeats].reverse().slice(0, 20).map((b, i) => {
              const bm = STATUS_META[b.status];
              return (
                <tr key={i}>
                  <td>{new Date(b.time).toLocaleTimeString()}</td>
                  <td><span className="row" style={{ gap: 4, alignItems: 'center' }}><bm.icon size={12} style={{ color: bm.color }} />{bm.label}</span></td>
                  <td style={{ color: latencyColor(b.latency) }}>{b.latency}ms</td>
                  <td style={{ color: 'var(--muted)' }}>{b.message || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Drawer>
  );
}
