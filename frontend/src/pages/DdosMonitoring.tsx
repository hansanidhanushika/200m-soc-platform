import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bell, BellOff, CheckCircle2, Eye, EyeOff, ChevronDown, ChevronUp, Mail, MessageCircle, Plus, Save, Send, Shield, ShieldAlert, ShieldCheck, Trash2, Wifi, WifiOff, X, Zap } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox } from '../components/ui';
import { del, get, patch as apiPatch, post } from '../lib/api';
import { ago } from '../lib/format';
import { useAct } from '../lib/mut';
import { REFRESH_MS } from '../lib/refresh';

type Provider = {
  id: string; name: string; provider_type: string;
  api_url: string; config: Record<string, any>; enabled: boolean;
  status: 'draft' | 'connected' | 'error';
  last_check_at: string | null; last_error: string;
  client_id: string | null; created_by: string;
  created_at: string; updated_at: string;
};
type ProviderDetail = Provider & { has_token: boolean; can_reveal_token: boolean };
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
type Dest = { id: string; name: string; channel: string; address: string; enabled: boolean };
type NRule = { id: string; name: string; event_types: string[]; min_severity: string; destinations: string[]; enabled: boolean; escalate_after_minutes: number };

const PROVIDER_TYPES = [
  { value: 'cloudflare', label: 'Cloudflare' },
  { value: 'aws_shield', label: 'AWS Shield' },
  { value: 'akamai', label: 'Akamai' },
  { value: 'custom', label: 'Custom' },
];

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

// ------------------------------------------------------------------ Active attack banner
function ActiveAttackBanner({ events, providers }: { events: DdosEvent[]; providers: Provider[] }) {
  const active = events.filter((e) => e.event_type === 'attack_started' && !e.ended_at);
  if (active.length === 0) return null;
  return (
    <div className="ddos-active-banner">
      <div className="ddos-active-pulse" />
      <ShieldAlert size={20} />
      <div style={{ flex: 1 }}>
        <strong>{active.length} Active Attack{active.length > 1 ? 's' : ''}</strong>
        <div className="ddos-active-details">
          {active.slice(0, 3).map((a) => {
            const prov = providers.find((p) => p.id === a.provider_id);
            return (
              <span key={a.id} className="ddos-attack-chip">
                <Zap size={12} />
                {a.attack_type || 'Unknown'} → {a.target || 'Unknown target'}
                {prov && <small>via {prov.name}</small>}
                {a.peak_bps && <small>{formatBps(a.peak_bps)}</small>}
              </span>
            );
          })}
          {active.length > 3 && <span className="ddos-attack-chip">+{active.length - 3} more</span>}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ KPI row
function KpiRow({ summary, tab, setTab }: { summary: Summary; tab: string; setTab: (t: string) => void }) {
  return (
    <div className="kpi-row" style={{ marginBottom: 16 }}>
      <button type="button" className={`kpi${tab === 'providers' ? ' kpi-active' : ''}`} onClick={() => setTab('providers')}>
        <Shield size={18} style={{ color: 'var(--accent)' }} />
        <div><strong>{summary.providers}</strong><small>Providers</small></div>
      </button>
      <button type="button" className="kpi">
        <CheckCircle2 size={18} style={{ color: 'var(--ok)' }} />
        <div><strong>{summary.connected}</strong><small>Connected</small></div>
      </button>
      <button type="button" className={`kpi${summary.active_attacks > 0 ? ' kpi-danger' : ''}${tab === 'events' ? ' kpi-active' : ''}`} onClick={() => setTab('events')}>
        <Zap size={18} style={{ color: summary.active_attacks > 0 ? 'var(--bad)' : 'var(--muted)' }} />
        <div><strong>{summary.active_attacks}</strong><small>Active Attacks</small></div>
      </button>
      <button type="button" className={`kpi${tab === 'events' ? ' kpi-active' : ''}`} onClick={() => setTab('events')}>
        <AlertTriangle size={18} style={{ color: 'var(--accent)' }} />
        <div><strong>{summary.events_24h}</strong><small>Events (24h)</small></div>
      </button>
      <button type="button" className="kpi">
        <ShieldCheck size={18} style={{ color: 'var(--ok)' }} />
        <div><strong>{summary.mitigated_24h}</strong><small>Mitigated (24h)</small></div>
      </button>
      <button type="button" className={`kpi${tab === 'notifications' ? ' kpi-active' : ''}`} onClick={() => setTab('notifications')}>
        <Bell size={18} style={{ color: 'var(--accent)' }} />
        <div><strong><Bell size={12} /></strong><small>Notifications</small></div>
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ provider card
function ProviderCard({ provider, onClick }: { provider: Provider; onClick: () => void }) {
  const isConnected = provider.status === 'connected';
  return (
    <button className="uptime-card" data-status={isConnected ? 'up' : provider.status === 'error' ? 'down' : undefined} onClick={onClick} type="button">
      <div className="uptime-card-header">
        <span className="uptime-card-name">{provider.name}</span>
        <span className={`integration-conn-badge${isConnected ? ' connected' : ' disconnected'}`}>
          {isConnected ? <><Wifi size={12} />Connected</> : <><WifiOff size={12} />Disconnected</>}
        </span>
      </div>
      <div className="uptime-card-url">{provider.provider_type === 'cloudflare' ? (provider.config.dataset === 'magic_transit' ? 'Cloudflare Magic Transit' : 'Cloudflare CDN') : provider.provider_type} — {provider.api_url || (provider.provider_type === 'cloudflare' ? 'api.cloudflare.com' : 'No URL configured')}</div>
      <div className="uptime-card-meta">
        {provider.last_check_at && <span>Last check: {ago(provider.last_check_at)}</span>}
        {provider.last_error && <span style={{ color: 'var(--bad)' }}>{provider.last_error}</span>}
      </div>
    </button>
  );
}

// ------------------------------------------------------------------ event row with expand
function EventRow({ event, providers }: { event: DdosEvent; providers: Provider[] }) {
  const [open, setOpen] = useState(false);
  const sev = SEVERITY_META[event.severity] ?? SEVERITY_META.medium;
  const provider = providers.find((p) => p.id === event.provider_id);
  const isActive = event.event_type === 'attack_started' && !event.ended_at;
  return (
    <>
      <tr className={isActive ? 'ddos-row-active' : ''} onClick={() => setOpen(!open)} style={{ cursor: 'pointer' }}>
        <td><span className="uptime-badge" style={{ color: sev.color, background: sev.bg }}>{sev.label}</span></td>
        <td>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {isActive && <span className="ddos-live-dot" />}
            {EVENT_TYPE_LABEL[event.event_type] ?? event.event_type}
          </div>
        </td>
        <td>{event.attack_type || '—'}</td>
        <td>{event.target || '—'}</td>
        <td>{formatRps(event.peak_rps)}</td>
        <td>{formatBps(event.peak_bps)}</td>
        <td>{formatDuration(event.duration_seconds)}</td>
        <td>{event.mitigated ? <ShieldCheck size={14} style={{ color: 'var(--ok)' }} /> : <X size={14} style={{ color: 'var(--muted)' }} />}</td>
        <td>{provider?.name ?? '—'}</td>
        <td style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {ago(event.started_at)}
          {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </td>
      </tr>
      {open && (
        <tr className="ddos-detail-row">
          <td colSpan={10}>
            <div className="ddos-detail-grid">
              <div><small>Source IPs</small><span className="mono">{event.source_ips.length > 0 ? event.source_ips.slice(0, 10).join(', ') + (event.source_ips.length > 10 ? ` +${event.source_ips.length - 10} more` : '') : 'None recorded'}</span></div>
              <div><small>Started</small><span>{new Date(event.started_at).toLocaleString()}</span></div>
              <div><small>Ended</small><span>{event.ended_at ? new Date(event.ended_at).toLocaleString() : 'Ongoing'}</span></div>
              <div><small>Provider</small><span>{provider?.name ?? '—'} ({provider?.provider_type})</span></div>
              {Object.entries(event.details || {}).slice(0, 4).map(([k, v]) => (
                <div key={k}><small>{k}</small><span className="mono">{String(v)}</span></div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function ProviderTokenField({ detail, value, onChange }: { detail?: ProviderDetail; value: string; onChange: (value: string) => void }) {
  const [saved, setSaved] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(''), 30_000);
    const conceal = () => { if (document.hidden) setSaved(''); };
    document.addEventListener('visibilitychange', conceal);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', conceal); };
  }, [saved]);
  const revealSaved = Boolean(!value && detail?.has_token && detail.can_reveal_token);
  const shown = Boolean(saved || (value && visible));
  const label = `${shown ? 'Hide' : 'Show'} ${revealSaved ? 'saved ' : ''}API token`;
  async function toggle() {
    if (saved) { setSaved(''); return; }
    if (!revealSaved || !detail) { setVisible(!visible); return; }
    setError('');
    setBusy(true);
    try {
      const result = await post<{ token: string }>(`/api/ddos/providers/${detail.id}/token/reveal`);
      if (!document.hidden) setSaved(result.token);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not reveal the saved token');
    } finally { setBusy(false); }
  }
  return <div className="ddos-token-field">
    <label htmlFor="ddos-api-token">API Token</label>
    <div className="password-input">
      <input id="ddos-api-token" type={shown ? 'text' : 'password'} value={saved || value}
        readOnly={Boolean(saved) || busy} autoComplete="off" spellCheck={false} maxLength={2000}
        placeholder={detail?.has_token ? 'Saved token · enter a replacement' : 'Enter API token'}
        onChange={(event) => onChange(event.target.value)} />
      <button type="button" className="eye" disabled={busy || (!value && !revealSaved)} aria-label={label} title={label}
        aria-pressed={shown} aria-busy={busy} onClick={() => void toggle()}>{shown ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    </div>
    {saved && <small>Saved token · hides automatically in 30 seconds</small>}
    {error && <div className="error" role="alert">{error}</div>}
  </div>;
}

// ------------------------------------------------------------------ provider drawer
function ProviderDrawer({ id, onClose }: { id: string | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const isNew = id === 'new';
  const { data: detail, isLoading, error: detailError, refetch } = useQuery<ProviderDetail>({
    queryKey: ['ddos-provider', id],
    queryFn: () => get(`/api/ddos/providers/${id}`),
    enabled: !isNew,
    refetchInterval: REFRESH_MS,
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
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ddos-provider', id] }); qc.invalidateQueries({ queryKey: ['ddos-traffic', id] }); qc.invalidateQueries({ queryKey: ['ddos'] }); onClose(); },
  });

  const test = useMutation({
    mutationFn: async () => {
      const result = await post<{ status: string; message: string }>(`/api/ddos/providers/${id}/test`);
      if (result.status !== 'connected') throw new Error(result.message);
      return result;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['ddos'] });
      void qc.invalidateQueries({ queryKey: ['ddos-provider', id] });
      void qc.invalidateQueries({ queryKey: ['ddos-traffic', id] });
    },
  });

  const remove = useMutation({
    mutationFn: () => del(`/api/ddos/providers/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ddos'] }); onClose(); },
  });

  if (!isNew && isLoading) return <Drawer title="Provider" onClose={onClose}><Loading /></Drawer>;

  if (detailError && !detail) return <Drawer title="Provider" onClose={onClose}><ErrorBox error={detailError} onRetry={() => void refetch()} /></Drawer>;

  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Drawer title={isNew ? 'Add DDoS Provider' : `Edit — ${detail?.name ?? ''}`} onClose={onClose} wide>
      <form className="drawer-form ddos-provider-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label>Name<input value={form.name} onChange={(e) => set('name', e.target.value)} required maxLength={200} /></label>
        <label>Provider Type
          <select value={form.provider_type} onChange={(e) => set('provider_type', e.target.value)}>
            {PROVIDER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        {form.provider_type === 'cloudflare' && <>
          <label>Traffic dataset<select value={form.config.dataset ?? 'cdn'} onChange={(e) => set('config', { ...form.config, dataset: e.target.value })}>
            <option value="cdn">Website / CDN response bandwidth</option>
            <option value="magic_transit">Magic Transit tunnel bandwidth</option>
          </select></label>
          {form.config.dataset === 'magic_transit'
            ? <label>Cloudflare account ID<input value={form.config.account_id ?? ''} onChange={(e) => set('config', { ...form.config, account_id: e.target.value.trim() })} pattern="[0-9a-fA-F]{32}" required /></label>
            : <label>Cloudflare zone ID<input value={form.config.zone_id ?? ''} onChange={(e) => set('config', { ...form.config, zone_id: e.target.value.trim() })} pattern="[0-9a-fA-F]{32}" required /></label>}
        </>}
        <label>API URL<input value={form.api_url} onChange={(e) => set('api_url', e.target.value)} placeholder="https://api.cloudflare.com/client/v4" maxLength={2000} /></label>
        <ProviderTokenField detail={detail} value={form.api_token} onChange={(value) => set('api_token', value)} />
        <div className="mfa-card" style={{ marginTop: 4, marginBottom: 8 }}>
          <button type="button" role="switch" className="toggle-switch" aria-checked={form.enabled ? 'true' : 'false'} onClick={() => set('enabled', !form.enabled)} />
          <div>
            <div className="mfa-card-label">Enabled</div>
            <p className="mfa-card-desc">Use one provider per dataset to monitor CDN and Magic Transit separately. Enabled providers collect every five minutes.</p>
          </div>
        </div>

        {save.error && <div className="error" role="alert">{save.error instanceof Error ? save.error.message : 'Save failed'}</div>}

        <div className="drawer-actions">
          <button type="submit" className="btn primary" disabled={save.isPending}>
            <Save size={14} /> {save.isPending ? 'Saving…' : 'Save'}
          </button>
          {!isNew && (
            <>
              <button type="button" className="btn" title="Test saved configuration" onClick={() => test.mutate()} disabled={test.isPending}>
                <Wifi size={14} /> {test.isPending ? 'Testing…' : 'Test saved connection'}
              </button>
              <button type="button" className="btn danger" onClick={() => { if (confirm('Delete this provider?')) remove.mutate(); }} disabled={remove.isPending}>
                <Trash2 size={14} /> Delete
              </button>
            </>
          )}
        </div>
        {test.isSuccess && <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--ok)', fontSize: 13 }}><CheckCircle2 size={14} /> Cloudflare analytics connection verified</div>}
        {test.error && <div className="error" role="alert">{test.error instanceof Error ? test.error.message : 'Test failed'}</div>}
      </form>

      {detail?.last_error && !test.error && <div className="error" role="alert">{detail.last_error}</div>}
      {!isNew && detail && <TrafficChart providerId={id} cdn={detail.provider_type === 'cloudflare' && detail.config.dataset !== 'magic_transit'} />}
    </Drawer>
  );
}

function fmtBpsLabel(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}Gbps`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(0)}Mbps`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}Kbps`;
  return `${v}bps`;
}

function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1], cur = pts[i];
    const cpx = (prev.x + cur.x) / 2;
    d += ` C${cpx.toFixed(1)},${prev.y.toFixed(1)} ${cpx.toFixed(1)},${cur.y.toFixed(1)} ${cur.x.toFixed(1)},${cur.y.toFixed(1)}`;
  }
  return d;
}

const WINDOW_OPTIONS = [
  { label: '30m', ms: 30 * 60_000 },
  { label: '1h', ms: 60 * 60_000 },
  { label: '3h', ms: 3 * 60 * 60_000 },
  { label: '6h', ms: 6 * 60 * 60_000 },
];

function TrafficChart({ providerId, cdn }: { providerId: string; cdn: boolean }) {
  type Sample = { time: string; bps_in: number; bps_out: number };
  const { data, isLoading, error, refetch } = useQuery<Sample[]>({
    queryKey: ['ddos-traffic', providerId],
    queryFn: () => get(`/api/ddos/providers/${providerId}/traffic`),
    refetchInterval: 60_000,
  });
  const [liveSamples, setLiveSamples] = useState<Sample[]>([]);
  const [hover, setHover] = useState<number | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [windowIdx, setWindowIdx] = useState(0);
  const [now, setNow] = useState(Date.now());
  const gradId = `traffic-grad-${providerId.slice(0, 8)}`;

  useEffect(() => {
    const es = new EventSource(`/api/ddos/providers/${providerId}/traffic/stream`);
    es.onopen = () => setSseConnected(true);
    es.onmessage = (e) => {
      try {
        const sample = JSON.parse(e.data);
        if (sample.time) {
          setLiveSamples((prev) => {
            const next = [...prev, sample];
            return next.length > 200 ? next.slice(-200) : next;
          });
        }
        if (sample.connected) setSseConnected(true);
      } catch { /* ignore keepalives */ }
    };
    es.onerror = () => setSseConnected(false);
    return () => es.close();
  }, [providerId]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

  const merged = useMemo(() => {
    const all = [...(data || []), ...liveSamples];
    const seen = new Map<string, Sample>();
    for (const s of all) seen.set(s.time, s);
    return [...seen.values()].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
  }, [data, liveSamples]);

  if (isLoading) return <div style={{ padding: '16px 0' }}><Loading /></div>;
  if (error) return <ErrorBox error={error} onRetry={() => void refetch()} />;

  if (merged.length === 0) {
    return (
      <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
        <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>{cdn ? 'CDN response bandwidth' : 'Magic Transit tunnel bandwidth'}</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>No measured traffic samples in the last six hours.</p>
      </div>
    );
  }

  const windowMs = WINDOW_OPTIONS[windowIdx].ms;
  const tMax = now;
  const tMin = tMax - windowMs;
  const visible = merged.filter((s) => { const t = new Date(s.time).getTime(); return t >= tMin && t <= tMax; });

  const vals = visible.map((d) => cdn ? d.bps_out : d.bps_in);
  const max = Math.max(...vals, ...visible.map((d) => d.bps_out), 1) * 1.15;

  const w = 580, h = 170, px = 48, py = 16;
  const plotW = w - px * 2, plotH = h - py * 2;
  const tRange = tMax - tMin || 1;
  const yPos = (v: number) => py + plotH * (1 - v / max);
  const xPos = (t: string) => px + ((new Date(t).getTime() - tMin) / tRange) * plotW;

  const inPts = visible.map((d, i) => ({ x: xPos(d.time), y: yPos(vals[i]), bps_in: vals[i], bps_out: d.bps_out, time: d.time }));
  const outPts = visible.map((d) => ({ x: xPos(d.time), y: yPos(d.bps_out) }));
  const inLine = smoothPath(inPts);
  const outLine = smoothPath(outPts);
  const area = inPts.length > 1 ? `${inLine} L${inPts[inPts.length - 1].x.toFixed(1)},${(h - py).toFixed(1)} L${inPts[0].x.toFixed(1)},${(h - py).toFixed(1)} Z` : '';

  const fmtLabel = (ms: number) => {
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (windowMs > 3 * 60 * 60_000) return `${hh}:${mm}`;
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  };
  const labelCount = 5;
  const timeLabels = Array.from({ length: labelCount }, (_, i) => {
    const f = i / (labelCount - 1);
    return { x: px + f * plotW, label: fmtLabel(tMin + f * tRange) };
  });

  const latestSample = merged[merged.length - 1];
  const latestVal = cdn ? latestSample.bps_out : latestSample.bps_in;

  return (
    <div style={{ borderTop: '1px solid var(--border)', marginTop: 16, paddingTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '0 0 8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>{cdn ? 'CDN response bandwidth' : 'Magic Transit tunnel bandwidth'}</h3>
          {sseConnected && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--ok)', fontWeight: 500 }}><span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--ok)', animation: 'ddos-pulse 2s ease-in-out infinite' }} /> LIVE</span>}
        </div>
        <div style={{ display: 'flex', gap: 2 }}>
          {WINDOW_OPTIONS.map((opt, i) => (
            <button key={opt.label} onClick={() => setWindowIdx(i)} style={{ padding: '2px 8px', fontSize: 11, borderRadius: 4, border: '1px solid var(--border)', background: i === windowIdx ? 'var(--accent)' : 'transparent', color: i === windowIdx ? '#fff' : 'var(--muted)', cursor: 'pointer', fontFamily: 'var(--font-mono)' }}>{opt.label}</button>
          ))}
        </div>
      </div>
      {!cdn && <p className="field-hint">Solid line: ingress · Dashed line: egress</p>}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>{fmtBpsLabel(latestVal)}</span>
        <small style={{ color: 'var(--muted)' }}>now · updated {new Date(latestSample.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</small>
      </div>
      <div style={{ position: 'relative' }}>
        <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', overflow: 'visible' }}>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.3} />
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
          {area && <path d={area} fill={`url(#${gradId})`} style={{ transition: 'd 0.8s ease' }} />}
          {inLine && <path d={inLine} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinecap="round" style={{ transition: 'd 0.8s ease' }} />}
          {!cdn && outLine && <path d={outLine} fill="none" stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="4 3" strokeLinecap="round" style={{ transition: 'd 0.8s ease' }} />}
          {hover != null && inPts[hover] && (
            <line x1={inPts[hover].x} y1={py} x2={inPts[hover].x} y2={h - py} stroke="var(--muted)" strokeWidth={0.5} strokeDasharray="3,3" />
          )}
          {inPts.map((p, i) => (
            <circle key={p.time} cx={p.x} cy={p.y} r={hover === i ? 5 : 2.5}
              fill={hover === i ? 'var(--accent)' : 'var(--surface)'} stroke="var(--accent)" strokeWidth={hover === i ? 2 : 1.5}
              style={{ cursor: 'pointer', transition: 'cx 0.8s ease, cy 0.8s ease, r .15s, opacity .3s', opacity: 1 }}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            />
          ))}
          {inPts.length > 0 && (
            <circle cx={inPts[inPts.length - 1].x} cy={inPts[inPts.length - 1].y} r={4} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} style={{ transition: 'cx 0.8s ease, cy 0.8s ease', animation: 'ddos-pulse 2s ease-in-out infinite' }} />
          )}
        </svg>
        {hover != null && inPts[hover] && (
          <div className="uptime-chart-tooltip" style={{ left: `${(inPts[hover].x / w) * 100}%`, top: `${(inPts[hover].y / h) * 100 - 8}%` }}>
            <strong style={{ color: 'var(--accent)' }}>{cdn ? 'Response' : 'In'}: {fmtBpsLabel(inPts[hover].bps_in)}</strong>
            {!cdn && <small>Out: {fmtBpsLabel(inPts[hover].bps_out)}</small>}
            <small>{new Date(inPts[hover].time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</small>
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ notification management
const DDOS_EVENTS = ['ddos.attack_started', 'ddos.attack_stopped', 'ddos.mitigation_active'];
const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'];
const CHANNEL_ICON: Record<string, typeof Bell> = { telegram: MessageCircle, email: Mail, slack: Bell };

function NotificationsTab() {
  const dest = useQuery<Dest[]>({ queryKey: ['destinations'], queryFn: () => get('/api/notifications/destinations') });
  const rules = useQuery<NRule[]>({ queryKey: ['nrules'], queryFn: () => get('/api/notifications/rules') });
  const ddosRules = useMemo(() => (rules.data ?? []).filter((r) => r.event_types.some((e) => DDOS_EVENTS.includes(e))), [rules.data]);
  const ddosDests = useMemo(() => {
    const ids = new Set(ddosRules.flatMap((r) => r.destinations));
    return (dest.data ?? []).filter((d) => ids.has(d.id));
  }, [ddosRules, dest.data]);

  const [showAdd, setShowAdd] = useState(false);
  const toggle = useAct((a: { id: string; enabled: boolean }) => post(`/api/notifications/rules/${a.id}/toggle`, { enabled: a.enabled }), ['nrules']);
  const testDest = useAct((id: string) => post(`/api/notifications/destinations/${id}/test`), ['deliveries']);

  return (
    <div className="ddos-notify-section">
      <div className="ddos-notify-header">
        <div>
          <h2 style={{ margin: 0, fontSize: 16 }}>DDoS Notifications</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted)' }}>
            Get notified on Telegram, Email or Slack when DDoS attacks are detected.
          </p>
        </div>
        <button className="btn primary small" onClick={() => setShowAdd(true)}>
          <Plus size={14} /> Add Notification Rule
        </button>
      </div>

      {/* Active destinations */}
      {ddosDests.length > 0 && (
        <div className="ddos-dest-cards">
          {ddosDests.map((d) => {
            const Icon = CHANNEL_ICON[d.channel] || Bell;
            return (
              <div key={d.id} className="ddos-dest-card">
                <Icon size={18} style={{ color: 'var(--accent)' }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{d.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{d.channel} — {d.address || 'default'}</div>
                </div>
                <button className="btn small" onClick={() => testDest.mutate(d.id)} disabled={testDest.isPending}>
                  <Send size={12} /> Test
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Routing rules */}
      {ddosRules.length > 0 ? (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table>
            <thead>
              <tr><th>Rule</th><th>Events</th><th>Min Severity</th><th>Escalation</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {ddosRules.map((r) => (
                <tr key={r.id}>
                  <td style={{ fontWeight: 600 }}>{r.name}</td>
                  <td>{r.event_types.filter((e) => DDOS_EVENTS.includes(e)).map((e) => e.replace('ddos.', '')).join(', ')}</td>
                  <td><span className="uptime-badge" style={{ color: SEVERITY_META[r.min_severity]?.color || 'var(--text)', background: SEVERITY_META[r.min_severity]?.bg || 'var(--soft)' }}>{r.min_severity}</span></td>
                  <td>{r.escalate_after_minutes > 0 ? `${r.escalate_after_minutes} min` : '—'}</td>
                  <td>
                    <button type="button" role="switch" className="toggle-switch-sm toggle-switch" aria-checked={r.enabled ? 'true' : 'false'} onClick={() => toggle.mutate({ id: r.id, enabled: !r.enabled })} disabled={toggle.isPending} />
                  </td>
                  <td>
                    <button className="btn small" onClick={() => toggle.mutate({ id: r.id, enabled: !r.enabled })}>
                      {r.enabled ? <><BellOff size={12} /> Disable</> : <><Bell size={12} /> Enable</>}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ddos-notify-empty">
          <Bell size={32} style={{ color: 'var(--muted)', opacity: 0.4 }} />
          <p>No DDoS notification rules configured.</p>
          <p style={{ color: 'var(--muted)', fontSize: 13 }}>Create a rule to get alerted on Telegram, Email or Slack when attacks are detected.</p>
          <button className="btn primary small" onClick={() => setShowAdd(true)}>
            <Plus size={14} /> Create First Rule
          </button>
        </div>
      )}

      {showAdd && <AddDdosRuleModal dests={dest.data ?? []} onClose={() => setShowAdd(false)} />}
    </div>
  );
}

function AddDdosRuleModal({ dests, onClose }: { dests: Dest[]; onClose: () => void }) {
  const [v, setV] = useState({
    name: 'DDoS Alert',
    event_types: ['ddos.attack_started'] as string[],
    min_severity: 'medium',
    destinations: [] as string[],
    escalate_after_minutes: 0,
    escalation_destinations: [] as string[],
    detail_level: 'full',
  });
  const save = useAct(() => post('/api/notifications/rules', v), ['nrules'], 'DDoS notification rule created', onClose);
  const eligible = dests.filter((d) => d.enabled);

  return (
    <Drawer title="Add DDoS Notification Rule" onClose={onClose} wide>
      <div className="drawer-form">
        <label>Rule Name<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>

        <fieldset style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 12 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, padding: '0 6px' }}>Trigger on</legend>
          {DDOS_EVENTS.map((e) => (
            <label key={e} className="row" style={{ gap: 8, padding: '4px 0' }}>
              <input type="checkbox" checked={v.event_types.includes(e)} onChange={() => setV({ ...v, event_types: v.event_types.includes(e) ? v.event_types.filter((x) => x !== e) : [...v.event_types, e] })} />
              <span style={{ fontSize: 13 }}>{e.replace('ddos.', '').replace(/_/g, ' ')}</span>
            </label>
          ))}
        </fieldset>

        <label>Minimum Severity
          <select value={v.min_severity} onChange={(e) => setV({ ...v, min_severity: e.target.value })}>
            {SEVERITIES.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>

        <fieldset style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 12 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, padding: '0 6px' }}>Send to</legend>
          {eligible.length === 0 && (
            <p style={{ color: 'var(--muted)', fontSize: 13, margin: 0 }}>
              No notification destinations configured. Add Telegram, Email or Slack under Automation → Notifications first.
            </p>
          )}
          {eligible.map((d) => {
            const Icon = CHANNEL_ICON[d.channel] || Bell;
            return (
              <label key={d.id} className="row" style={{ gap: 8, padding: '4px 0' }}>
                <input type="checkbox" checked={v.destinations.includes(d.id)} onChange={() => setV({ ...v, destinations: v.destinations.includes(d.id) ? v.destinations.filter((x) => x !== d.id) : [...v.destinations, d.id] })} />
                <Icon size={14} /> <span style={{ fontSize: 13 }}>{d.name} ({d.channel})</span>
              </label>
            );
          })}
        </fieldset>

        <label>Escalate if unacknowledged after (minutes, 0 = never)
          <input type="number" min={0} max={1440} value={v.escalate_after_minutes} onChange={(e) => setV({ ...v, escalate_after_minutes: Number(e.target.value) })} />
        </label>

        {save.error && <ErrorBox error={save.error} />}

        <div className="drawer-actions">
          <button className="btn primary" disabled={save.isPending || v.name.trim().length < 2 || !v.event_types.length || !v.destinations.length} onClick={() => save.mutate(undefined)}>
            <Bell size={14} /> {save.isPending ? 'Creating…' : 'Create Rule'}
          </button>
          <button className="btn" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Drawer>
  );
}

// ------------------------------------------------------------------ main page
export default function DdosMonitoring() {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<string>('providers');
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
      <PageHead title="DDoS Monitoring" sub="Monitor DDoS protection providers, attack events and notifications" eyebrow="MONITOR" />

      <ActiveAttackBanner events={events} providers={providers} />

      {summaryQ.data && <KpiRow summary={summaryQ.data} tab={tab} setTab={setTab} />}

      <div className="toolbar" style={{ marginBottom: 16 }}>
        {tab !== 'notifications' && <SearchBox value={search} onChange={setSearch} placeholder="Search providers…" />}
        <div role="tablist" style={{ display: 'flex', gap: 2, background: 'var(--soft)', borderRadius: 'var(--radius-sm)', padding: 2 }}>
          <button role="tab" className={`btn small${tab === 'providers' ? ' primary' : ''}`} onClick={() => setTab('providers')}>Providers</button>
          <button role="tab" className={`btn small${tab === 'events' ? ' primary' : ''}`} onClick={() => setTab('events')}>Events</button>
          <button role="tab" className={`btn small${tab === 'notifications' ? ' primary' : ''}`} onClick={() => setTab('notifications')}>
            <Bell size={12} /> Notifications
          </button>
        </div>
        {tab === 'providers' && (
          <button className="btn primary small" onClick={() => setDrawer('new')} style={{ marginLeft: 'auto' }}><Plus size={14} /> Add Provider</button>
        )}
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

      {tab === 'notifications' && <NotificationsTab />}

      {drawer && <ProviderDrawer key={drawer} id={drawer} onClose={() => setDrawer(null)} />}
    </div>
  );
}
