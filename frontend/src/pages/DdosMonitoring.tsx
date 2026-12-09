import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Cloud, Plus, Save, Shield, Trash2, Wifi, WifiOff, X, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox } from '../components/ui';
import { del, get, patch as apiPatch, post } from '../lib/api';
import { ago } from '../lib/format';
import { REFRESH_MS } from '../lib/refresh';

type Provider = {
  id: string; name: string; provider_type: string;
  api_url: string; config: Record<string, any>; enabled: boolean;
  status: 'draft' | 'connected' | 'error';
  last_check_at: string | null; last_error: string;
  client_id: string | null; created_by: string;
  created_at: string; updated_at: string;
};
type ProviderDetail = Provider & { has_token: boolean };
type DdosEvent = {
  id: string; provider_id: string; event_type: string; severity: string;
  attack_type: string; source_ips: string[]; target: string;
  peak_rps: number | null; peak_bps: number | null;
  duration_seconds: number | null; mitigated: boolean;
  details: Record<string, any>;
  started_at: string; ended_at: string | null; created_at: string;
};
type Summary = {
  providers: number; connected: number; error: number; draft: number;
  events_24h: number; active_attacks: number; mitigated_24h: number;
};
type PagedProviders = { items: Provider[]; total: number; page: number; limit: number };
type PagedEvents = { items: DdosEvent[]; total: number; page: number; limit: number };

const PROVIDER_TYPES = [
  { value: 'cloudflare', label: 'Cloudflare' },
  { value: 'aws_shield', label: 'AWS Shield' },
  { value: 'akamai', label: 'Akamai' },
  { value: 'custom', label: 'Custom' },
];

const STATUS_META: Record<string, { color: string; bg: string; icon: typeof CheckCircle2; label: string }> = {
  connected: { color: 'var(--ok)', bg: 'var(--ok-bg)', icon: CheckCircle2, label: 'Connected' },
  error: { color: 'var(--bad)', bg: 'var(--bad-bg)', icon: AlertTriangle, label: 'Error' },
  draft: { color: 'var(--muted)', bg: 'var(--soft)', icon: Cloud, label: 'Draft' },
};

const SEVERITY_META: Record<string, { label: string; color: string; bg: string }> = {
  critical: { label: 'Critical', color: '#ef4444', bg: 'rgba(239,68,68,.12)' },
  high: { label: 'High', color: '#f97316', bg: 'rgba(249,115,22,.12)' },
  medium: { label: 'Medium', color: '#eab308', bg: 'rgba(234,179,8,.12)' },
  low: { label: 'Low', color: 'var(--ok)', bg: 'var(--ok-bg)' },
};

const EVENT_TYPE_LABEL: Record<string, string> = {
  attack_started: 'Attack Started',
  attack_stopped: 'Attack Stopped',
  mitigation_active: 'Mitigation Active',
  traffic_spike: 'Traffic Spike',
};

function formatBps(bps: number | null): string {
  if (bps === null) return '—';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(1)} Gbps`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mbps`;
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(1)} Kbps`;
  return `${bps} bps`;
}

function formatRps(rps: number | null): string {
  if (rps === null) return '—';
  if (rps >= 1e6) return `${(rps / 1e6).toFixed(1)}M req/s`;
  if (rps >= 1e3) return `${(rps / 1e3).toFixed(1)}K req/s`;
  return `${rps} req/s`;
}

function formatDuration(s: number | null): string {
  if (s === null) return '—';
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

// ------------------------------------------------------------------ KPI row
function KpiRow({ summary, tab, setTab }: { summary: Summary; tab: string; setTab: (t: 'providers' | 'events') => void }) {
  return (
    <div className="kpi-row" style={{ marginBottom: 16 }}>
      <button type="button" className="kpi" style={{ cursor: 'pointer', border: tab === 'providers' ? '2px solid var(--accent)' : undefined, textAlign: 'left' }} onClick={() => setTab('providers')}>
        <Shield size={18} style={{ color: 'var(--accent)' }} />
        <div><strong>{summary.providers}</strong><small>Providers</small></div>
      </button>
      <button type="button" className="kpi" style={{ cursor: 'pointer', textAlign: 'left' }}>
        <CheckCircle2 size={18} style={{ color: 'var(--ok)' }} />
        <div><strong>{summary.connected}</strong><small>Connected</small></div>
      </button>
      <button type="button" className="kpi" style={{ cursor: 'pointer', border: tab === 'events' ? '2px solid var(--bad)' : undefined, textAlign: 'left' }} onClick={() => setTab('events')}>
        <Zap size={18} style={{ color: summary.active_attacks > 0 ? 'var(--bad)' : 'var(--muted)' }} />
        <div><strong>{summary.active_attacks}</strong><small>Active Attacks</small></div>
      </button>
      <button type="button" className="kpi" style={{ cursor: 'pointer', border: tab === 'events' ? '2px solid var(--accent)' : undefined, textAlign: 'left' }} onClick={() => setTab('events')}>
        <AlertTriangle size={18} style={{ color: 'var(--accent)' }} />
        <div><strong>{summary.events_24h}</strong><small>Events (24h)</small></div>
      </button>
      <div className="kpi">
        <CheckCircle2 size={18} style={{ color: 'var(--ok)' }} />
        <div><strong>{summary.mitigated_24h}</strong><small>Mitigated (24h)</small></div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ provider card
function ProviderCard({ provider, onClick }: { provider: Provider; onClick: () => void }) {
  const meta = STATUS_META[provider.status] ?? STATUS_META.draft;
  const isConnected = provider.status === 'connected';
  return (
    <button className="uptime-card" data-status={isConnected ? 'up' : provider.status === 'error' ? 'down' : undefined} onClick={onClick} type="button">
      <div className="uptime-card-header">
        <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
          <meta.icon size={13} />{meta.label}
        </span>
        <span className={`integration-conn-badge${isConnected ? ' connected' : ' disconnected'}`}>
          {isConnected ? <><Wifi size={12} />Connected</> : <><WifiOff size={12} />Disconnected</>}
        </span>
      </div>
      <div className="uptime-card-name">{provider.name}</div>
      <div className="uptime-card-url">{provider.provider_type} — {provider.api_url || 'No URL configured'}</div>
      <div className="uptime-card-meta">
        {provider.last_check_at && <span>Last check: {ago(provider.last_check_at)}</span>}
        {provider.last_error && <span style={{ color: 'var(--bad)' }}>{provider.last_error}</span>}
      </div>
    </button>
  );
}

// ------------------------------------------------------------------ event row
function EventRow({ event, providers }: { event: DdosEvent; providers: Provider[] }) {
  const sev = SEVERITY_META[event.severity] ?? SEVERITY_META.medium;
  const provider = providers.find((p) => p.id === event.provider_id);
  return (
    <tr>
      <td><span className="uptime-badge" style={{ color: sev.color, background: sev.bg }}>{sev.label}</span></td>
      <td>{EVENT_TYPE_LABEL[event.event_type] ?? event.event_type}</td>
      <td>{event.attack_type || '—'}</td>
      <td>{event.target || '—'}</td>
      <td>{formatRps(event.peak_rps)}</td>
      <td>{formatBps(event.peak_bps)}</td>
      <td>{formatDuration(event.duration_seconds)}</td>
      <td>{event.mitigated ? <CheckCircle2 size={14} style={{ color: 'var(--ok)' }} /> : <X size={14} style={{ color: 'var(--muted)' }} />}</td>
      <td>{provider?.name ?? '—'}</td>
      <td>{ago(event.started_at)}</td>
    </tr>
  );
}

// ------------------------------------------------------------------ provider drawer
function ProviderDrawer({ id, onClose }: { id: string | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const isNew = id === 'new';
  const { data: detail, isLoading } = useQuery<ProviderDetail>({
    queryKey: ['ddos-provider', id],
    queryFn: () => get(`/api/ddos/providers/${id}`),
    enabled: !isNew,
  });

  const [form, setForm] = useState({
    name: '', provider_type: 'cloudflare', api_url: '', api_token: '', enabled: true, config: {} as Record<string, any>,
  });
  const [inited, setInited] = useState(false);
  if (!isNew && detail && !inited) {
    setForm({ name: detail.name, provider_type: detail.provider_type, api_url: detail.api_url, api_token: '', enabled: detail.enabled, config: detail.config });
    setInited(true);
  }

  const save = useMutation({
    mutationFn: () => isNew
      ? post('/api/ddos/providers', form)
      : apiPatch(`/api/ddos/providers/${id}`, form),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ddos'] }); onClose(); },
  });

  const test = useMutation({
    mutationFn: () => post(`/api/ddos/providers/${id}/test`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ddos'] }),
  });

  const remove = useMutation({
    mutationFn: () => del(`/api/ddos/providers/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ddos'] }); onClose(); },
  });

  if (!isNew && isLoading) return <Drawer title="Provider" onClose={onClose}><Loading /></Drawer>;

  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Drawer title={isNew ? 'Add DDoS Provider' : `Edit — ${detail?.name ?? ''}`} onClose={onClose} wide>
      <form className="drawer-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label>Name<input value={form.name} onChange={(e) => set('name', e.target.value)} required maxLength={200} /></label>
        <label>Provider Type
          <select value={form.provider_type} onChange={(e) => set('provider_type', e.target.value)}>
            {PROVIDER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label>API URL<input value={form.api_url} onChange={(e) => set('api_url', e.target.value)} placeholder="https://api.cloudflare.com/client/v4" maxLength={2000} /></label>
        <label>
          API Token
          <input type="password" value={form.api_token} onChange={(e) => set('api_token', e.target.value)} placeholder={isNew ? 'Enter API token' : 'Leave blank to keep existing'} maxLength={2000} autoComplete="off" />
          {!isNew && detail?.has_token && <span className="field-hint">Token is set. Enter a new value to replace.</span>}
        </label>
        <div className="mfa-card" style={{ marginTop: 4, marginBottom: 0 }}>
          <button type="button" role="switch" className="toggle-switch" aria-checked={form.enabled} onClick={() => set('enabled', !form.enabled)} />
          <div>
            <div className="mfa-card-label">Enabled</div>
            <p className="mfa-card-desc">When enabled, this provider will be polled for DDoS events on schedule.</p>
          </div>
        </div>

        {save.error && <div className="error" role="alert">{save.error instanceof Error ? save.error.message : 'Save failed'}</div>}

        <div className="drawer-actions">
          <button type="submit" className="btn primary" disabled={save.isPending}>
            <Save size={14} /> {save.isPending ? 'Saving…' : 'Save'}
          </button>
          {!isNew && (
            <>
              <button type="button" className="btn" onClick={() => test.mutate()} disabled={test.isPending}>
                <Wifi size={14} /> {test.isPending ? 'Testing…' : 'Test Connection'}
              </button>
              <button type="button" className="btn danger" onClick={() => { if (confirm('Delete this provider?')) remove.mutate(); }} disabled={remove.isPending}>
                <Trash2 size={14} /> Delete
              </button>
            </>
          )}
        </div>
        {test.isSuccess && <div className="success-msg"><CheckCircle2 size={14} /> Connection successful</div>}
        {test.error && <div className="error" role="alert">{test.error instanceof Error ? test.error.message : 'Test failed'}</div>}
      </form>

      {!isNew && <TrafficChart providerId={id} />}
    </Drawer>
  );
}

function fmtBpsLabel(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}Gbps`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(0)}Mbps`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}Kbps`;
  return `${v}bps`;
}

function TrafficChart({ providerId }: { providerId: string }) {
  const { data, isLoading } = useQuery<{ time: string; bps_in: number; bps_out: number }[]>({
    queryKey: ['ddos-traffic', providerId],
    queryFn: () => get(`/api/ddos/providers/${providerId}/traffic`),
    refetchInterval: 300_000,
  });
  const [hover, setHover] = useState<number | null>(null);

  if (isLoading) return <div style={{ padding: '16px 0' }}><Loading /></div>;
  if (!data || data.length === 0) {
    return (
      <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
        <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Network Traffic</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>No traffic data recorded yet.</p>
      </div>
    );
  }

  const sorted = [...data].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
  const vals = sorted.map((d) => d.bps_in);
  const max = Math.max(...vals, 1) * 1.1;

  const w = 520, h = 160, px = 48, py = 16;
  const plotW = w - px * 2, plotH = h - py * 2;
  const tMin = new Date(sorted[0].time).getTime();
  const tMax = new Date(sorted[sorted.length - 1].time).getTime();
  const tRange = tMax - tMin || 1;
  const yPos = (v: number) => py + plotH * (1 - v / max);
  const xPos = (t: string) => px + ((new Date(t).getTime() - tMin) / tRange) * plotW;

  const points = sorted.map((d, i) => ({ x: xPos(d.time), y: yPos(vals[i]), bps_in: vals[i], bps_out: d.bps_out, time: d.time }));
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L${points[points.length - 1].x.toFixed(1)},${h - py} L${points[0].x.toFixed(1)},${h - py} Z`;

  const spanHours = tRange / 3_600_000;
  const fmtLabel = (ms: number) => {
    const d = new Date(ms);
    if (spanHours > 48) {
      const mon = d.toLocaleString('en', { month: 'short' });
      return `${mon} ${d.getDate()}`;
    }
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  };
  const timeLabels = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
    x: px + f * plotW,
    label: fmtLabel(tMin + f * tRange),
  }));

  return (
    <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
      <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Network Traffic</h3>
      <div style={{ position: 'relative' }}>
        <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', overflow: 'visible' }}>
          <defs>
            <linearGradient id="traffic-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.25} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line x1={px} y1={py + plotH * (1 - f)} x2={w - px} y2={py + plotH * (1 - f)} stroke="var(--border)" strokeWidth={0.5} strokeDasharray="3,3" />
              <text x={px - 6} y={py + plotH * (1 - f) + 3} fill="var(--muted)" fontSize={8} textAnchor="end" fontFamily="var(--font-mono)">{fmtBpsLabel(Math.round(max * f))}</text>
            </g>
          ))}
          {timeLabels.map((tl, i) => (
            <text key={i} x={tl.x} y={h - 2} fill="var(--muted)" fontSize={8} textAnchor="middle" fontFamily="var(--font-mono)">{tl.label}</text>
          ))}
          <path d={area} fill="url(#traffic-grad)" />
          <path d={line} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinejoin="round" />
          {hover != null && points[hover] && (
            <line x1={points[hover].x} y1={py} x2={points[hover].x} y2={h - py} stroke="var(--muted)" strokeWidth={0.5} strokeDasharray="3,3" />
          )}
          {points.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={hover === i ? 5 : 2}
              fill="var(--accent)" stroke="var(--surface)" strokeWidth={hover === i ? 2 : 1}
              style={{ cursor: 'pointer', transition: 'r .12s' }}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            />
          ))}
        </svg>
        {hover != null && points[hover] && (
          <div className="uptime-chart-tooltip" style={{ left: `${(points[hover].x / w) * 100}%`, top: `${(points[hover].y / h) * 100 - 8}%` }}>
            <strong style={{ color: 'var(--accent)' }}>In: {fmtBpsLabel(points[hover].bps_in)}</strong>
            <small>Out: {fmtBpsLabel(points[hover].bps_out)}</small>
            <small>{new Date(points[hover].time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ main page
export default function DdosMonitoring() {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'providers' | 'events'>('providers');
  const [drawer, setDrawer] = useState<string | null>(null);

  const summaryQ = useQuery<Summary>({ queryKey: ['ddos', 'summary'], queryFn: () => get('/api/ddos/summary'), refetchInterval: REFRESH_MS });
  const providersQ = useQuery<PagedProviders>({ queryKey: ['ddos', 'providers', search], queryFn: () => get('/api/ddos/providers', { q: search || undefined }), refetchInterval: REFRESH_MS });
  const eventsQ = useQuery<PagedEvents>({ queryKey: ['ddos', 'events'], queryFn: () => get('/api/ddos/events'), refetchInterval: REFRESH_MS });

  const providers = useMemo(() => providersQ.data?.items ?? [], [providersQ.data]);
  const events = useMemo(() => eventsQ.data?.items ?? [], [eventsQ.data]);

  if (summaryQ.isLoading) return <Loading />;
  if (summaryQ.error) return <ErrorBox error={summaryQ.error} onRetry={() => summaryQ.refetch()} />;

  return (
    <div className="page-ddos">
      <PageHead title="DDoS Monitoring" sub="Monitor DDoS protection providers and attack events" eyebrow="MONITOR" />

      {summaryQ.data && <KpiRow summary={summaryQ.data} tab={tab} setTab={setTab} />}

      <div className="toolbar" style={{ marginBottom: 16 }}>
        <SearchBox value={search} onChange={setSearch} placeholder="Search providers…" />
        <div role="tablist" style={{ display: 'flex', gap: 2, background: 'var(--soft)', borderRadius: 'var(--radius-sm)', padding: 2 }}>
          <button role="tab" className={`btn small${tab === 'providers' ? ' primary' : ''}`} onClick={() => setTab('providers')}>Providers</button>
          <button role="tab" className={`btn small${tab === 'events' ? ' primary' : ''}`} onClick={() => setTab('events')}>Events</button>
        </div>
        <button className="btn primary small" onClick={() => setDrawer('new')} style={{ marginLeft: 'auto' }}><Plus size={14} /> Add Provider</button>
      </div>

      {tab === 'providers' && (
        <>
          {providersQ.isLoading && <Loading />}
          {providersQ.error && <ErrorBox error={providersQ.error} onRetry={() => providersQ.refetch()} />}
          {!providersQ.isLoading && providers.length === 0 && (
            <Empty action="Add Provider" onAction={() => setDrawer('new')}>No DDoS providers configured yet.</Empty>
          )}
          <div className="uptime-grid">
            {providers.map((p) => (
              <ProviderCard key={p.id} provider={p} onClick={() => setDrawer(p.id)} />
            ))}
          </div>
        </>
      )}

      {tab === 'events' && (
        <>
          {eventsQ.isLoading && <Loading />}
          {eventsQ.error && <ErrorBox error={eventsQ.error} onRetry={() => eventsQ.refetch()} />}
          {!eventsQ.isLoading && events.length === 0 && <Empty>No DDoS events recorded yet.</Empty>}
          {events.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Severity</th><th>Type</th><th>Attack</th><th>Target</th>
                    <th>Peak RPS</th><th>Peak BPS</th><th>Duration</th><th>Mitigated</th>
                    <th>Provider</th><th>Started</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => <EventRow key={e.id} event={e} providers={providers} />)}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {drawer && <ProviderDrawer id={drawer} onClose={() => setDrawer(null)} />}
    </div>
  );
}
