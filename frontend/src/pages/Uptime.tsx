import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, Clock, Edit3, ExternalLink, Globe, Loader2, Pause, Play, Plus, Save, Trash2, Wifi, X, XCircle } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Drawer, Empty, ErrorBox, Loading, PageHead, SearchBox, useToast } from '../components/ui';
import { del, get, patch as apiPatch, post } from '../lib/api';
import { ago, SEVERITIES } from '../lib/format';
import { REFRESH_MS } from '../lib/refresh';

type Monitor = {
  id: string; name: string; url: string; method: string; category: string;
  interval_seconds: number; timeout_seconds: number; expected_status: number;
  headers: Record<string, string>; tags: string[]; notify_channels: string[];
  enabled: boolean; status: 'up' | 'down' | 'degraded' | 'unknown';
  last_checked_at: string | null; last_status_change: string | null;
  consecutive_failures: number; fail_threshold: number;
  client_id: string | null; created_by: string | null; created_by_name: string | null;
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

type Severity = 'critical' | 'high' | 'medium' | 'low';
const SEVERITY_META: Record<Severity, { label: string; color: string; bg: string }> = {
  critical: { label: 'Critical', color: '#ef4444', bg: 'rgba(239,68,68,.12)' },
  high:     { label: 'High',     color: '#f97316', bg: 'rgba(249,115,22,.12)' },
  medium:   { label: 'Medium',   color: '#eab308', bg: 'rgba(234,179,8,.12)' },
  low:      { label: 'Low',      color: 'var(--ok)', bg: 'var(--ok-bg)' },
};

function getSeverity(m: Monitor): Severity {
  if (m.status === 'down' && m.consecutive_failures >= m.fail_threshold) return 'critical';
  if (m.status === 'down') return 'high';
  if (m.status === 'degraded') return 'medium';
  return 'low';
}

function groupByCategory(monitors: Monitor[], order: string[]): { category: string; monitors: Monitor[] }[] {
  const groups = new Map<string, Monitor[]>();
  for (const m of monitors) {
    const cat = m.category || 'Uncategorized';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat)!.push(m);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => {
      const ai = order.indexOf(a);
      const bi = order.indexOf(b);
      return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    })
    .map(([category, monitors]) => ({ category, monitors }));
}

function MonitorTags({ tags }: { tags: string[] }) {
  return (
    <div className="uptime-card-tags">
      {tags.map((tag, index) => {
        const name = tag.trim().toLowerCase().replace(/^severity:\s*/, '');
        const severity = SEVERITIES.find((value) => value === name);
        return <span key={`${tag}-${index}`} className={severity ? `badge sev-${severity}` : 'uptime-tag'}>{tag}</span>;
      })}
    </div>
  );
}

function uptimePercent(m: Monitor): number {
  if (!m.last_checked_at) return 0;
  const total = m.consecutive_failures + m.fail_threshold;
  return Math.max(0, Math.min(100, Math.round(((total - m.consecutive_failures) / total) * 100)));
}

function durationSince(iso: string | null): string {
  if (!iso) return 'Unknown';
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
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

/* ---- Status Timeline Bar — shows up/down/degraded segments over 24h ---- */
function StatusTimeline({ checks, height = 32 }: { checks: Check[]; height?: number }) {
  const [hover, setHover] = useState<{ idx: number; x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const sorted = useMemo(() => [...checks].sort((a, b) => new Date(a.checked_at).getTime() - new Date(b.checked_at).getTime()), [checks]);

  if (sorted.length < 2) return <div style={{ color: 'var(--muted)', fontSize: 12, padding: '8px 0' }}>Not enough check data</div>;

  const tMin = new Date(sorted[0].checked_at).getTime();
  const tMax = new Date(sorted[sorted.length - 1].checked_at).getTime();
  const span = Math.max(tMax - tMin, 1);

  const segments = sorted.map((c, i) => {
    const t = new Date(c.checked_at).getTime();
    const nextT = i < sorted.length - 1 ? new Date(sorted[i + 1].checked_at).getTime() : tMax;
    const left = ((t - tMin) / span) * 100;
    const width = Math.max(((nextT - t) / span) * 100, 0.5);
    const color = c.status === 'up' ? 'var(--ok)' : c.status === 'degraded' ? 'var(--warn)' : c.status === 'down' ? 'var(--bad)' : 'var(--muted)';
    return { left, width, color, check: c, idx: i };
  });

  const handleMove = (e: React.MouseEvent, idx: number) => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    setHover({ idx, x: e.clientX - rect.left, y: e.clientY - rect.top });
  };

  const hCheck = hover != null ? sorted[hover.idx] : null;

  return (
    <div ref={ref} className="uptime-timeline" style={{ position: 'relative', height, borderRadius: 6, overflow: 'hidden', background: 'var(--soft)' }}>
      {segments.map((seg) => (
        <div
          key={seg.idx}
          style={{
            position: 'absolute', left: `${seg.left}%`, width: `${seg.width}%`, top: 0, bottom: 0,
            background: seg.color, opacity: hover?.idx === seg.idx ? 1 : 0.7,
            transition: 'opacity .12s',
            cursor: 'pointer',
          }}
          onMouseEnter={(e) => handleMove(e, seg.idx)}
          onMouseMove={(e) => handleMove(e, seg.idx)}
          onMouseLeave={() => setHover(null)}
        />
      ))}
      {/* time labels */}
      <span className="uptime-timeline-label" style={{ left: 4 }}>
        {new Date(tMin).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </span>
      <span className="uptime-timeline-label" style={{ right: 4 }}>
        {new Date(tMax).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </span>
      {/* tooltip */}
      {hCheck && hover && (
        <div className="uptime-chart-tooltip" style={{ left: hover.x, top: -6, transform: 'translate(-50%, -100%)' }}>
          <strong style={{ color: hCheck.status === 'up' ? 'var(--ok)' : hCheck.status === 'degraded' ? 'var(--warn)' : 'var(--bad)' }}>
            {hCheck.status.toUpperCase()}{hCheck.response_time_ms != null && ` — ${hCheck.response_time_ms}ms`}
          </strong>
          <small>{new Date(hCheck.checked_at).toLocaleString()}</small>
          {hCheck.error && <small style={{ color: 'var(--bad)' }}>{hCheck.error.slice(0, 60)}</small>}
        </div>
      )}
    </div>
  );
}

/* ---- Response time chart with status coloring ---- */
function ResponseChart({ checks }: { checks: Check[] }) {
  const sorted = useMemo(() => [...checks].filter((c) => c.response_time_ms != null).sort((a, b) => new Date(a.checked_at).getTime() - new Date(b.checked_at).getTime()).slice(-60), [checks]);
  const [hover, setHover] = useState<number | null>(null);

  if (sorted.length < 2) return <div style={{ color: 'var(--muted)', fontSize: 12, padding: '12px 0' }}>Not enough data for chart</div>;

  const w = 480, h = 140, px = 36, py = 16;
  const max = Math.max(...sorted.map((c) => c.response_time_ms!), 1) * 1.1;
  const plotW = w - px * 2;
  const plotH = h - py * 2;
  const xStep = plotW / (sorted.length - 1);
  const y = (ms: number) => py + plotH * (1 - ms / max);

  const points = sorted.map((c, i) => ({ x: px + i * xStep, y: y(c.response_time_ms!), ms: c.response_time_ms!, time: c.checked_at, status: c.status }));
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L${points[points.length - 1].x.toFixed(1)},${h - py} L${points[0].x.toFixed(1)},${h - py} Z`;

  const tMin = new Date(sorted[0].checked_at).getTime();
  const tMax = new Date(sorted[sorted.length - 1].checked_at).getTime();
  const timeLabels = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
    x: px + f * plotW,
    label: new Date(tMin + f * (tMax - tMin)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  }));

  return (
    <div style={{ position: 'relative' }}>
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', overflow: 'visible' }}>
        <defs>
          <linearGradient id="rt-grad2" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.25} />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        {/* horizontal grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={px} y1={py + plotH * (1 - f)} x2={w - px} y2={py + plotH * (1 - f)} stroke="var(--border)" strokeWidth={0.5} strokeDasharray="3,3" />
            <text x={px - 6} y={py + plotH * (1 - f) + 3} fill="var(--muted)" fontSize={8} textAnchor="end" fontFamily="var(--font-mono)">{Math.round(max * f)}ms</text>
          </g>
        ))}
        {/* time axis */}
        {timeLabels.map((tl, i) => (
          <text key={i} x={tl.x} y={h - 2} fill="var(--muted)" fontSize={8} textAnchor="middle" fontFamily="var(--font-mono)">{tl.label}</text>
        ))}
        {/* down check zones — red background bands */}
        {sorted.map((c, i) => c.status === 'down' ? (
          <rect key={`d${i}`} x={px + i * xStep - xStep / 2} y={py} width={xStep} height={plotH} fill="var(--bad)" opacity={0.08} rx={2} />
        ) : null)}
        {/* area + line */}
        <path d={area} fill="url(#rt-grad2)" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinejoin="round" />
        {/* hover vertical line */}
        {hover != null && points[hover] && (
          <line x1={points[hover].x} y1={py} x2={points[hover].x} y2={h - py} stroke="var(--muted)" strokeWidth={0.5} strokeDasharray="3,3" />
        )}
        {/* data points */}
        {points.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={hover === i ? 5 : p.status === 'down' ? 3 : 2}
            fill={p.status === 'down' ? 'var(--bad)' : p.status === 'degraded' ? 'var(--warn)' : 'var(--accent)'}
            stroke="var(--surface)" strokeWidth={hover === i ? 2 : 1}
            style={{ cursor: 'pointer', transition: 'r .12s' }}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
          />
        ))}
      </svg>
      {hover != null && points[hover] && (
        <div className="uptime-chart-tooltip" style={{ left: `${(points[hover].x / w) * 100}%`, top: `${(points[hover].y / h) * 100 - 8}%` }}>
          <strong style={{ color: rtColor(points[hover].ms) }}>{points[hover].ms}ms</strong>
          <span style={{ fontSize: 10, fontWeight: 600, color: points[hover].status === 'up' ? 'var(--ok)' : points[hover].status === 'degraded' ? 'var(--warn)' : 'var(--bad)' }}>
            {points[hover].status.toUpperCase()}
          </span>
          <small>{new Date(points[hover].time).toLocaleString()}</small>
        </div>
      )}
    </div>
  );
}

/* ---- Incidents list from checks ---- */
function IncidentList({ checks }: { checks: Check[] }) {
  const incidents = useMemo(() => {
    const sorted = [...checks].sort((a, b) => new Date(b.checked_at).getTime() - new Date(a.checked_at).getTime());
    const result: { start: string; end: string | null; count: number; error: string | null }[] = [];
    let current: typeof result[0] | null = null;

    for (const c of sorted) {
      if (c.status === 'down') {
        if (current) {
          current.start = c.checked_at;
          current.count++;
          if (!current.error && c.error) current.error = c.error;
        } else {
          current = { start: c.checked_at, end: c.checked_at, count: 1, error: c.error };
        }
      } else {
        if (current) {
          result.push(current);
          current = null;
        }
      }
    }
    if (current) result.push(current);
    return result;
  }, [checks]);

  if (incidents.length === 0) return <div style={{ color: 'var(--muted)', fontSize: 12, padding: '8px 0' }}>No incidents in the last 24h</div>;

  return (
    <div className="uptime-incidents">
      {incidents.map((inc, i) => {
        const dur = inc.end ? Math.round((new Date(inc.end).getTime() - new Date(inc.start).getTime()) / 60000) : 0;
        return (
          <div key={i} className="uptime-incident-row">
            <div className="uptime-incident-dot" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 12 }}>Downtime</strong>
                <span className="uptime-incident-badge">{inc.count} failed check{inc.count > 1 ? 's' : ''}</span>
                {dur > 0 && <span className="uptime-incident-badge" style={{ background: 'var(--bad-bg)', color: 'var(--bad)' }}>{dur}m duration</span>}
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                {new Date(inc.start).toLocaleString()} → {inc.end ? new Date(inc.end).toLocaleTimeString() : 'ongoing'}
              </div>
              {inc.error && <div style={{ fontSize: 11, color: 'var(--bad)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inc.error}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---- Mini status bar for cards (uses monitor data to simulate) ---- */
function MiniStatusBar({ status, failures }: { status: string; failures: number }) {
  const meta = STATUS_META[status] ?? STATUS_META.unknown;
  const segments = 30;
  const failSegs = Math.min(failures, segments);

  return (
    <div className="uptime-mini-bar">
      {Array.from({ length: segments }, (_, i) => {
        const isFail = i >= segments - failSegs;
        return (
          <div
            key={i}
            className="uptime-mini-seg"
            style={{ background: isFail ? 'var(--bad)' : meta.color, opacity: isFail ? 0.9 : 0.5 }}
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
  const [showCreate, setShowCreate] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const toast = useToast();
  const qc = useQueryClient();

  const summaryQ = useQuery({ queryKey: ['uptime-summary'], queryFn: () => get<Summary>('/api/uptime/summary'), refetchInterval: REFRESH_MS });
  const monitorsQ = useQuery({
    queryKey: ['uptime-monitors', filter, search],
    queryFn: () => get<PagedMonitors>('/api/uptime/monitors', { status: filter || undefined, q: search || undefined, limit: 200 }),
    refetchInterval: REFRESH_MS,
  });
  const categoriesQ = useQuery({ queryKey: ['uptime-categories'], queryFn: () => get<string[]>('/api/uptime/categories') });
  const categoryOrder = useMemo(() => [...(categoriesQ.data ?? []), 'Uncategorized'], [categoriesQ.data]);

  const rows = useMemo(() => monitorsQ.data?.items ?? [], [monitorsQ.data]);
  const grouped = useMemo(() => groupByCategory(rows, categoryOrder), [rows, categoryOrder]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('uptime-collapsed') ?? '{}'); } catch { return {}; }
  });
  const toggleCat = (cat: string) => setCollapsed((c) => {
    const next = { ...c, [cat]: !c[cat] };
    localStorage.setItem('uptime-collapsed', JSON.stringify(next));
    return next;
  });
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
        <div className="uptime-category-groups">
          {grouped.map((group) => {
            const isCollapsed = collapsed[group.category];
            const upCount = group.monitors.filter((m) => m.status === 'up').length;
            const downCount = group.monitors.filter((m) => m.status === 'down').length;
            return (
              <div key={group.category} className="uptime-category-section">
                <button
                  type="button" className="uptime-category-header"
                  onClick={() => toggleCat(group.category)}
                >
                  {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                  <span className="uptime-category-title">{group.category}</span>
                  <span className="uptime-category-count">{group.monitors.length} monitor{group.monitors.length !== 1 ? 's' : ''}</span>
                  <span className="uptime-category-stats">
                    {upCount > 0 && <span style={{ color: 'var(--ok)' }}>{upCount} up</span>}
                    {downCount > 0 && <span style={{ color: 'var(--bad)' }}>{downCount} down</span>}
                  </span>
                </button>
                {!isCollapsed && (
                  <div className="uptime-grid">
                    {group.monitors.map((m, i) => {
                      const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
                      const pct = uptimePercent(m);
                      const sev = getSeverity(m);
                      const sevMeta = SEVERITY_META[sev];
                      return (
                        <button
                          key={m.id} type="button" className="uptime-card" data-status={m.status} data-severity={sev}
                          style={{ '--_accent': meta.color, animationDelay: `${i * 40}ms` } as React.CSSProperties}
                          onClick={() => setSel(m.id)}
                        >
                          <div className="uptime-card-header">
                            <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
                              <span className="uptime-status-dot" />{meta.label}
                            </span>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              {sev !== 'low' && (
                                <span className="uptime-severity-badge" style={{ background: sevMeta.bg, color: sevMeta.color, borderColor: sevMeta.color }}>
                                  {sevMeta.label}
                                </span>
                              )}
                              <span className="uptime-card-type"><Wifi size={11} />{m.method}</span>
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="uptime-card-name">{m.name}</div>
                              <div className="uptime-card-url">{m.url}</div>
                            </div>
                            <UptimeRing pct={pct} color={meta.color} size={52} />
                          </div>

                          <div className="uptime-status-duration">
                            <Clock size={11} />
                            <span>
                              {m.status === 'up' ? 'Up for ' : m.status === 'down' ? 'Down for ' : m.status === 'degraded' ? 'Degraded for ' : 'Unknown for '}
                              <strong>{durationSince(m.last_status_change)}</strong>
                            </span>
                            {m.last_checked_at && (
                              <span style={{ marginLeft: 'auto', opacity: 0.6 }}>checked {ago(m.last_checked_at)}</span>
                            )}
                          </div>

                          <MiniStatusBar status={m.status} failures={m.consecutive_failures} />

                          <div className="uptime-card-stats">
                            <div><small>Interval</small><strong>{m.interval_seconds}s</strong></div>
                            <div><small>Failures</small><strong style={{ color: m.consecutive_failures ? 'var(--bad)' : 'var(--ok)' }}>{m.consecutive_failures}/{m.fail_threshold}</strong></div>
                            <div><small>Timeout</small><strong>{m.timeout_seconds}s</strong></div>
                            <div><small>Expected</small><strong>{m.expected_status}</strong></div>
                          </div>
                          <div className="uptime-card-actions" onClick={e => e.stopPropagation()}>
                            <button
                              className="uptime-test-btn"
                              disabled={testingId === m.id}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setTestingId(m.id);
                                try {
                                  const res = await post<Check & { monitor_status: string }>(`/api/uptime/monitors/${m.id}/check`);
                                  const ms = res.response_time_ms != null ? ` (${res.response_time_ms}ms)` : '';
                                  toast(`${m.name}: ${res.status}${ms}`, res.status !== 'up');
                                  qc.invalidateQueries({ queryKey: ['uptime-monitors'] });
                                  qc.invalidateQueries({ queryKey: ['uptime-summary'] });
                                } catch {
                                  toast(`Test failed for ${m.name}`, true);
                                } finally {
                                  setTestingId(null);
                                }
                              }}
                            >
                              {testingId === m.id ? <Loader2 size={13} className="spin" /> : <Play size={13} />}
                              {testingId === m.id ? 'Testing…' : 'Test Now'}
                            </button>
                          </div>
                          {m.tags.length > 0 && <MonitorTags tags={m.tags} />}
                          {m.consecutive_failures >= m.fail_threshold && (
                            <div className="uptime-card-cert-warn">
                              <AlertTriangle size={13} /> Failure threshold reached — alerting active
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Status</th><th>Severity</th><th>Category</th><th>Name</th><th>URL</th><th>Since</th><th>Failures</th><th>Last check</th><th>Tags</th></tr></thead>
            <tbody>{rows.map((m) => {
              const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
              const sev = getSeverity(m);
              const sevMeta = SEVERITY_META[sev];
              return (
                <tr key={m.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => setSel(m.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(m.id)}>
                  <td><span className="row" style={{ gap: 6, alignItems: 'center' }}><meta.icon size={14} style={{ color: meta.color }} />{meta.label}</span></td>
                  <td><span className="uptime-severity-badge" style={{ background: sevMeta.bg, color: sevMeta.color, borderColor: sevMeta.color }}>{sevMeta.label}</span></td>
                  <td><span className="uptime-tag">{m.category || 'Uncategorized'}</span></td>
                  <td style={{ fontWeight: 600 }}>{m.name}</td>
                  <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', fontSize: 12 }}>{m.url}</td>
                  <td style={{ fontSize: 12 }}>{durationSince(m.last_status_change)}</td>
                  <td style={{ color: m.consecutive_failures ? 'var(--bad)' : 'var(--ok)' }}>{m.consecutive_failures}/{m.fail_threshold}</td>
                  <td>{m.last_checked_at ? ago(m.last_checked_at) : '—'}</td>
                  <td>{m.tags.length ? <MonitorTags tags={m.tags} /> : '—'}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}

      {selMonitor && <MonitorDrawer monitor={selMonitor} categories={categoryOrder} onClose={() => setSel(null)} />}
      {showCreate && <CreateMonitorDrawer categories={categoryOrder} onClose={() => setShowCreate(false)} />}
    </>
  );
}

/* ---- Editable drawer ---- */
type EditState = {
  name: string; url: string; method: string; category: string;
  timeout_seconds: number; expected_status: number;
  interval_seconds: number; fail_threshold: number;
  enabled: boolean; tags: string;
};

function MonitorDrawer({ monitor: m, categories, onClose }: { monitor: Monitor; categories: string[]; onClose: () => void }) {
  const meta = STATUS_META[m.status] ?? STATUS_META.unknown;
  const pct = uptimePercent(m);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [form, setForm] = useState<EditState>({
    name: m.name, url: m.url, method: m.method, category: m.category || 'Uncategorized',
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

  const deleteMut = useMutation({
    mutationFn: () => del(`/api/uptime/monitors/${m.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['uptime-monitors'] });
      qc.invalidateQueries({ queryKey: ['uptime-summary'] });
      onClose();
    },
  });

  const startEdit = useCallback(() => {
    setForm({
      name: m.name, url: m.url, method: m.method, category: m.category || 'Uncategorized',
      timeout_seconds: m.timeout_seconds, expected_status: m.expected_status,
      interval_seconds: m.interval_seconds, fail_threshold: m.fail_threshold,
      enabled: m.enabled, tags: m.tags.join(', '),
    });
    setEditing(true);
  }, [m]);

  const save = () => {
    const tags = form.tags.split(',').map((t) => t.trim()).filter(Boolean);
    mutation.mutate({
      name: form.name, url: form.url, method: form.method, category: form.category,
      timeout_seconds: form.timeout_seconds, expected_status: form.expected_status,
      fail_threshold: form.fail_threshold, enabled: form.enabled, tags,
    });
  };

  const set = <K extends keyof EditState>(k: K, v: EditState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const checks = detailQ.data?.checks ?? [];
  const upChecks = checks.filter((c) => c.status === 'up').length;
  const downChecks = checks.filter((c) => c.status === 'down').length;
  const avgRt = checks.filter((c) => c.response_time_ms != null).reduce((s, c) => s + c.response_time_ms!, 0) / (checks.filter((c) => c.response_time_ms != null).length || 1);

  return (
    <Drawer title={editing ? 'Edit Monitor' : m.name} onClose={onClose}>
      {/* Header */}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <UptimeRing pct={pct} color={meta.color} size={72} />
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
            <span className="uptime-card-status" style={{ background: meta.bg, color: meta.color }}>
              <span className="uptime-status-dot" />{meta.label}
            </span>
            {(() => { const sev = getSeverity(m); const sm = SEVERITY_META[sev]; return sev !== 'low' ? (
              <span className="uptime-severity-badge" style={{ background: sm.bg, color: sm.color, borderColor: sm.color }}>{sm.label}</span>
            ) : null; })()}
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>for {durationSince(m.last_status_change)}</span>
            {!editing && (
              <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
                <button className="btn small" onClick={startEdit}>
                  <Edit3 size={13} /> Edit
                </button>
                <button className="btn small" onClick={() => setConfirmDelete(true)} style={{ color: 'var(--bad)' }}>
                  <Trash2 size={13} />
                </button>
              </div>
            )}
          </div>
          <a href={m.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
            {m.url}<ExternalLink size={12} />
          </a>
        </div>
      </div>

      {confirmDelete && (
        <div style={{ marginBottom: 16, padding: 14, background: 'var(--bad-bg)', borderRadius: 8, border: '1px solid var(--bad)' }}>
          <strong style={{ color: 'var(--bad)', fontSize: 13 }}>Delete "{m.name}"?</strong>
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '6px 0 10px' }}>This will permanently remove this monitor and all its check history. This action cannot be undone.</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn small" onClick={() => deleteMut.mutate()} disabled={deleteMut.isPending}
              style={{ background: 'var(--bad)', color: '#fff', border: 'none' }}>
              <Trash2 size={13} /> {deleteMut.isPending ? 'Deleting…' : 'Delete'}
            </button>
            <button className="btn small" onClick={() => setConfirmDelete(false)} disabled={deleteMut.isPending}>Cancel</button>
          </div>
          {deleteMut.isError && <div style={{ color: 'var(--bad)', fontSize: 12, marginTop: 8 }}>Failed: {String((deleteMut.error as Error)?.message ?? deleteMut.error)}</div>}
        </div>
      )}

      {/* 24h stats strip */}
      {checks.length > 0 && (
        <div className="uptime-drawer-stats" style={{ marginBottom: 16 }}>
          <div className="uptime-stat-block">
            <small>24h checks</small>
            <strong style={{ fontSize: 20 }}>{checks.length}</strong>
          </div>
          <div className="uptime-stat-block">
            <small>Successful</small>
            <strong style={{ fontSize: 20, color: 'var(--ok)' }}>{upChecks}</strong>
          </div>
          <div className="uptime-stat-block">
            <small>Failed</small>
            <strong style={{ fontSize: 20, color: downChecks > 0 ? 'var(--bad)' : 'var(--ok)' }}>{downChecks}</strong>
          </div>
          <div className="uptime-stat-block">
            <small>Avg response</small>
            <strong style={{ fontSize: 16, color: rtColor(Math.round(avgRt)) }}>{Math.round(avgRt)}ms</strong>
          </div>
        </div>
      )}

      {/* Edit form or read-only details */}
      {editing ? (
        <div className="uptime-edit-form">
          <label>Name<input type="text" value={form.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label>URL<input type="url" value={form.url} onChange={(e) => set('url', e.target.value)} /></label>
          <label>Category
            <select value={form.category} onChange={(e) => set('category', e.target.value)}>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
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
          <div className="mfa-card" style={{ marginTop: 4, marginBottom: 8 }}>
            <button type="button" role="switch" className="toggle-switch" aria-checked={form.enabled ? 'true' : 'false'} onClick={() => set('enabled', !form.enabled)} />
            <div>
              <div className="mfa-card-label">Enabled</div>
              <p className="mfa-card-desc">When enabled, this monitor will run checks on schedule.</p>
            </div>
          </div>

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
          <dt>Category</dt><dd>{m.category || 'Uncategorized'}</dd>
          <dt>Method</dt><dd>{m.method}</dd>
          <dt>Expected status</dt><dd>{m.expected_status}</dd>
          <dt>Interval</dt><dd>{m.interval_seconds}s</dd>
          <dt>Timeout</dt><dd>{m.timeout_seconds}s</dd>
          <dt>Fail threshold</dt><dd>{m.fail_threshold}</dd>
          <dt>Enabled</dt><dd>{m.enabled ? 'Yes' : 'No'}</dd>
          {m.tags.length > 0 && <><dt>Tags</dt><dd><MonitorTags tags={m.tags} /></dd></>}
          {m.notify_channels.length > 0 && <><dt>Notify</dt><dd>{m.notify_channels.join(', ')}</dd></>}
        </dl>
      )}

      {/* Status Timeline */}
      <h3 style={{ marginTop: 20, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
        <ArrowUpRight size={14} />Status Timeline (24h)
      </h3>
      {detailQ.isLoading ? <Loading /> : checks.length > 0 ? (
        <StatusTimeline checks={checks} height={36} />
      ) : (
        <div style={{ color: 'var(--muted)', fontSize: 12 }}>No check data available</div>
      )}

      {/* Response time chart */}
      <h3 style={{ marginTop: 20, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
        <Clock size={14} />Response Time (24h)
      </h3>
      {detailQ.isLoading ? <Loading /> : checks.length > 0 ? (
        <ResponseChart checks={checks} />
      ) : (
        <div style={{ color: 'var(--muted)', fontSize: 12 }}>No check data available</div>
      )}

      {/* Incidents */}
      <h3 style={{ marginTop: 20, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
        <AlertTriangle size={14} />Incidents (24h)
      </h3>
      {detailQ.isLoading ? <Loading /> : <IncidentList checks={checks} />}

      {/* Meta info */}
      <dl className="kv" style={{ marginTop: 16 }}>
        <dt>Last checked</dt><dd>{m.last_checked_at ? new Date(m.last_checked_at).toLocaleString() : 'Never'}</dd>
        <dt>Status since</dt><dd>{m.last_status_change ? new Date(m.last_status_change).toLocaleString() : 'Never'}</dd>
        <dt>Created</dt><dd>{ago(m.created_at)}</dd>
        <dt>Updated</dt><dd>{ago(m.updated_at)}</dd>
        {m.created_by && <><dt>Created by</dt><dd>{m.created_by_name || m.created_by}</dd></>}
      </dl>

    </Drawer>
  );
}

/* ---- Create monitor drawer ---- */
type CreateForm = {
  name: string; url: string; method: string; category: string;
  timeout_seconds: number; expected_status: number;
  fail_threshold: number; enabled: boolean; tags: string;
};

const CREATE_DEFAULTS: CreateForm = {
  name: '', url: '', method: 'HEAD', category: 'Uncategorized',
  timeout_seconds: 10, expected_status: 200,
  fail_threshold: 2, enabled: true, tags: '',
};

function CreateMonitorDrawer({ categories, onClose }: { categories: string[]; onClose: () => void }) {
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
      name: form.name, url: form.url, method: form.method, category: form.category,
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
        <label>Category
          <select value={form.category} onChange={(e) => set('category', e.target.value)}>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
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
        <div className="mfa-card" style={{ marginTop: 4, marginBottom: 8 }}>
          <button type="button" role="switch" className="toggle-switch" aria-checked={form.enabled ? 'true' : 'false'} onClick={() => set('enabled', !form.enabled)} />
          <div>
            <div className="mfa-card-label">Start monitoring immediately</div>
            <p className="mfa-card-desc">When enabled, checks will begin as soon as the monitor is created.</p>
          </div>
        </div>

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
