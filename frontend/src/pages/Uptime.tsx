import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Drawer, Empty, ErrorBox, Field, Loading, Modal, PageHead, Pager, SearchBox, Status } from '../components/ui';
import { del, get, patch, post, type Page } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ago, when } from '../lib/format';
import { useAct } from '../lib/mut';

type Monitor = {
  id: string; name: string; url: string; method: string;
  interval_seconds: number; timeout_seconds: number; expected_status: number;
  headers: Record<string, string>; tags: string[]; notify_channels: string[];
  enabled: boolean; status: string; last_checked_at: string | null;
  last_status_change: string | null; consecutive_failures: number;
  fail_threshold: number; client_id: string | null; created_by: string;
  created_at: string; updated_at: string;
  check_retention_days?: number; summary_retention_days?: number;
};
type Check = {
  id: string; monitor_id: string; status: string; status_code: number | null;
  response_time_ms: number | null; error: string | null; checked_at: string;
};
type HistoryDay = {
  day: string; checks: number; down: number; degraded: number; avg_response_time_ms: number | null;
  first_failure_at: string | null; last_failure_at: string | null;
};
type PreviewResult = { status: string; status_code: number | null; response_time_ms: number | null; error: string | null };

const utcDay = () => new Date().toISOString().slice(0, 10);
const pct = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });

function dayStatus(day?: HistoryDay) {
  return !day?.checks ? 'No checks' : day.down ? 'Downtime observed' : day.degraded ? 'Slow checks' : 'Up';
}

const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

function monitorMonth(offset = 0) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1)).toISOString().slice(0, 7);
}

function UptimeMonth({ id, month, current, selected, onSelect }: {
  id: string; month: string; current?: boolean; selected: string | null; onSelect: (day: string | null) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const history = useQuery({
    queryKey: ['uptime-history', id, month],
    queryFn: () => get<HistoryDay[]>(`/api/uptime/monitors/${id}/history`, { month: `${month}-01` }),
    refetchInterval: current ? 30_000 : false,
  });
  if (history.isLoading) return <Loading />;
  if (history.error) return <ErrorBox error={history.error} onRetry={() => void history.refetch()} />;
  const days = history.data ?? [];
  const [year, monthNumber] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const now = utcDay();
  const byDay = new Map(days.map((day) => [day.day, day]));
  const cells = Array.from({ length: count }, (_, index) => {
    const date = `${month}-${String(index + 1).padStart(2, '0')}`;
    return { date, data: byDay.get(date) };
  });
  const totals = days.reduce((sum, day) => ({ checks: sum.checks + day.checks, down: sum.down + day.down }), { checks: 0, down: 0 });
  const maxResponse = Math.max(1, ...days.map((day) => day.avg_response_time_ms ?? 0));
  let hasPrevious = false;
  const line = cells.map(({ data }, index) => {
    const value = data?.avg_response_time_ms;
    if (value == null) {
      hasPrevious = false;
      return '';
    }
    const point = `${hasPrevious ? 'L' : 'M'}${(index / (count - 1)) * 400} ${38 - (value / maxResponse) * 34}`;
    hasPrevious = true;
    return point;
  }).join(' ');
  const activeDate = hovered ?? (selected?.startsWith(month) ? selected : null);
  const detail = activeDate ? byDay.get(activeDate) : undefined;
  const monthName = monthLabel.format(new Date(`${month}-01T00:00:00Z`));

  return <div className="uptime-month">
    <h4>{monthName}</h4>
    <div className="uptime-strip-scroll">
      <div className="uptime-day-grid" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
        role="group" aria-label={`${monthName} status timeline (UTC)`} onMouseLeave={() => setHovered(null)}>
        {cells.map(({ date, data }) => (
          <button type="button" key={date} aria-pressed={selected === date} disabled={date > now}
            className="uptime-day" data-status={dayStatus(data)}
            aria-label={`${date}: ${dayStatus(data)}`} title={`${date} · ${dayStatus(data)}`}
            onMouseEnter={() => setHovered(date)} onFocus={() => setHovered(date)} onBlur={() => setHovered(null)}
            onClick={() => onSelect(selected === date ? null : date)} />
        ))}
      </div>
    </div>
    {current && line.includes('L') && <svg className="uptime-response-trend" viewBox="0 0 400 40" preserveAspectRatio="none"
      role="img" aria-label="Daily average response time">
      <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>}
    <p className="uptime-history-detail" aria-live={hovered ? 'off' : 'polite'}>
      {activeDate ? detail ? <><strong>{activeDate} UTC</strong> · {detail.down} failed of {detail.checks} checks
        {detail.avg_response_time_ms != null && ` · Avg response ${detail.avg_response_time_ms} ms`}
        {detail.first_failure_at && <><br />First failure {when(detail.first_failure_at)}
          {detail.last_failure_at !== detail.first_failure_at && detail.last_failure_at && ` · Last failure ${when(detail.last_failure_at)}`}</>}
      </> : `${activeDate} · No recorded checks` : totals.checks ?
        `${pct.format((totals.checks - totals.down) / totals.checks)} of checks available · ${totals.down} failed checks` : 'No checks recorded for this month.'}
    </p>
  </div>;
}

function UptimeTimeline({ monitor, selected, onSelect }: { monitor: Monitor; selected: string | null; onSelect: (day: string | null) => void }) {
  const [pastMonths, setPastMonths] = useState(1);
  const retentionDays = monitor.summary_retention_days ?? 366;
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 7);
  const previous = Array.from({ length: Math.ceil(retentionDays / 28) }, (_, index) => monitorMonth(index + 1))
    .filter((month) => month >= cutoff && month >= (monitor.created_at?.slice(0, 7) || monitorMonth()));
  return <section className="uptime-history" aria-labelledby="uptime-history-heading">
    <div className="row uptime-history-heading">
      <h3 id="uptime-history-heading">Uptime timeline</h3>
      <div className="uptime-history-legend" aria-label="Timeline status key">
        {['Up', 'Slow checks', 'Downtime observed', 'No checks'].map((status) => <span key={status} data-status={status}>{status}</span>)}
      </div>
    </div>
    <UptimeMonth id={monitor.id} month={monitorMonth()} current selected={selected} onSelect={onSelect} />
    {previous.length > 0 && <section aria-label="Previous months">
      <h3>Previous months</h3>
      {previous.slice(0, pastMonths).map((month) => <UptimeMonth key={month} id={monitor.id} month={month} selected={selected} onSelect={onSelect} />)}
      {pastMonths < previous.length && <button type="button" className="btn small" onClick={() => setPastMonths((count) => count + 2)}>Show earlier months</button>}
    </section>}
  </section>;
}

type UptimeSummary = { total: number; up: number; down: number; degraded: number; unknown: number; avg_response_time_ms: number | null };

const STATUS_COLORS: Record<string, string> = { up: 'var(--ok)', down: 'var(--danger)', degraded: 'var(--warning)', unknown: 'var(--muted)' };

function StatusDot({ status }: { status: string }) {
  return <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: STATUS_COLORS[status] || 'var(--muted)', marginRight: 6, flexShrink: 0 }} />;
}

export default function Uptime() {
  const { can } = useAuth();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);

  const summary = useQuery({ queryKey: ['uptime-summary'], queryFn: () => get<UptimeSummary>('/api/uptime/summary'), refetchInterval: 30000 });
  const monitors = useQuery({
    queryKey: ['uptime-monitors', statusFilter, q, page],
    queryFn: () => get<Page<Monitor>>('/api/uptime/monitors', { status: statusFilter || undefined, q: q || undefined, page, limit: 50 }),
    refetchInterval: 30000,
  });

  const s = summary.data;

  return (
    <>
      <PageHead title="Uptime Monitoring" sub="Monitor website availability and get instant alerts when sites go down.">
        {can('uptime.write') && <button className="btn primary" onClick={() => setCreating(true)}>Add monitor</button>}
      </PageHead>

      {s && (
        <div className="grid cols-4" style={{ marginBottom: 20 }}>
          <div className="card" style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{s.total}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>Total monitors</div>
          </div>
          <div className="card" style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 28, fontWeight: 700, color: 'var(--ok)' }}>{s.up}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>Up</div>
          </div>
          <div className="card" style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 28, fontWeight: 700, color: 'var(--danger)' }}>{s.down}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>Down</div>
          </div>
          <div className="card" style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 28, fontWeight: 700, color: 'var(--warning)' }}>{s.degraded}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>Degraded</div>
          </div>
        </div>
      )}

      <div className="filters" style={{ marginBottom: 12 }}>
        <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search monitors…" label="Search" />
        <select aria-label="Status filter" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="up">Up</option>
          <option value="down">Down</option>
          <option value="degraded">Degraded</option>
          <option value="unknown">Unknown</option>
        </select>
        {s && s.avg_response_time_ms != null && <span style={{ color: 'var(--muted)', fontSize: 13, marginLeft: 'auto' }}>Avg response: {s.avg_response_time_ms}ms</span>}
      </div>

      {monitors.isLoading ? <Loading /> : monitors.error ? <ErrorBox error={monitors.error} /> : !monitors.data?.items.length ? (
        <Empty>{q || statusFilter ? 'No monitors match your filters.' : 'No monitors yet. Add one to start tracking uptime.'}</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 40 }} />
                  <th>Name</th>
                  <th>URL</th>
                  <th>Status</th>
                  <th>Response</th>
                  <th>Last checked</th>
                  <th>Failures</th>
                </tr>
              </thead>
              <tbody>
                {monitors.data.items.map((m) => (
                  <tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => setSelected(m.id)}>
                    <td><StatusDot status={m.status} /></td>
                    <td><button type="button" className="record-link" onClick={() => setSelected(m.id)}>{m.name}</button></td>
                    <td style={{ color: 'var(--muted)', fontSize: 12, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.url}</td>
                    <td><Status v={m.status} /></td>
                    <td style={{ fontSize: 13 }}>{m.last_checked_at ? '—' : '—'}</td>
                    <td style={{ fontSize: 13 }}>{m.last_checked_at ? ago(m.last_checked_at) : 'Never'}</td>
                    <td>{m.consecutive_failures > 0 ? <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{m.consecutive_failures}</span> : '0'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} limit={50} total={monitors.data.total} set={setPage} />
        </>
      )}

      {selected && <MonitorDetail id={selected} onClose={() => setSelected(null)} />}
      {creating && <MonitorForm onClose={() => setCreating(false)} />}
    </>
  );
}

function MonitorDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const [editing, setEditing] = useState(false);
  const [checkPage, setCheckPage] = useState(1);

  const [day, setDay] = useState<string | null>(null);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const q = useQuery({
    queryKey: ['uptime-monitor', id], queryFn: () => get<Monitor>(`/api/uptime/monitors/${id}`, { include_checks: false }), refetchInterval: 30000,
  });
  const checks = useQuery({
    queryKey: ['uptime-checks', id, checkPage, day, failuresOnly],
    queryFn: () => get<Page<Check>>(`/api/uptime/monitors/${id}/checks`, { page: checkPage, limit: 50, day, failures_only: failuresOnly }), refetchInterval: 30000,
  });
  const remove = useAct(() => del(`/api/uptime/monitors/${id}`), ['uptime-monitors', 'uptime-summary'], 'Monitor deleted', onClose);

  if (q.isLoading) return <Drawer wide title="Monitor" onClose={onClose}><Loading /></Drawer>;
  if (q.error) return <Drawer wide title="Monitor" onClose={onClose}><ErrorBox error={q.error} /></Drawer>;
  const m = q.data!;

  function selectDay(next: string | null) {
    setDay(next);
    setCheckPage(1);
  }

  return (
    <Drawer wide title={m.name} onClose={onClose}>
      <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <StatusDot status={m.status} />
        <Status v={m.status} />
        <span style={{ color: 'var(--muted)', fontSize: 13 }}>{m.method} · timeout {m.timeout_seconds}s · expect {m.expected_status}</span>
        <span className="spacer" />
        {can('uptime.write') && <button className="btn small" onClick={() => setEditing(true)}>Edit</button>}
        {can('uptime.write') && <button className="btn small danger" onClick={() => { if (confirm('Delete this monitor?')) remove.mutate(undefined); }}>Delete</button>}
      </div>

      <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 16 }}>
        <a href={m.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', wordBreak: 'break-all' }}>{m.url}</a>
      </div>

      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Last checked</div>
          <div style={{ fontSize: 13 }}>{m.last_checked_at ? ago(m.last_checked_at) : 'Never'}</div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Status changed</div>
          <div style={{ fontSize: 13 }}>{m.last_status_change ? ago(m.last_status_change) : '—'}</div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Consecutive failures</div>
          <div style={{ fontSize: 13, color: m.consecutive_failures > 0 ? 'var(--danger)' : undefined }}>{m.consecutive_failures}</div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Fail threshold</div>
          <div style={{ fontSize: 13 }}>{m.fail_threshold}</div>
        </div>
      </div>

      {m.tags.length > 0 && (
        <div style={{ marginBottom: 16, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {m.tags.map((t) => <span key={t} className="badge">{t}</span>)}
        </div>
      )}

      <UptimeTimeline monitor={m} selected={day} onSelect={selectDay} />

      <div className="row uptime-history-heading">
        <h4>{day ? `Checks for ${day} (UTC)` : 'Recent checks'}</h4>
        {day && <button className="btn small" type="button" onClick={() => selectDay(null)}>Show recent checks</button>}
        <label className="uptime-failure-filter">
          <input type="checkbox" checked={failuresOnly} onChange={(event) => { setFailuresOnly(event.target.checked); setCheckPage(1); }} />
          Failed checks only
        </label>
      </div>
      {checks.isLoading ? <Loading /> : checks.error ? <ErrorBox error={checks.error} /> : !checks.data?.items.length ? (
        <Empty>{day && day < utcDay() ? `No matching checks. Detailed checks are retained for ${m.check_retention_days ?? 2} days.` : 'No matching checks recorded.'}</Empty>
      ) : (
        <>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Time</th><th>Status</th><th>Code</th><th>Response</th><th>Error</th></tr></thead>
            <tbody>
              {checks.data.items.map((c) => (
                <tr key={c.id}>
                  <td style={{ fontSize: 12 }}>{when(c.checked_at)}</td>
                  <td><Status v={c.status} /></td>
                  <td>{c.status_code ?? '—'}</td>
                  <td>{c.response_time_ms != null ? `${c.response_time_ms}ms` : '—'}</td>
                  <td style={{ color: 'var(--danger)', fontSize: 12, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.error || ''}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <Pager page={checkPage} limit={50} total={checks.data.total} set={setCheckPage} />
        </>
      )}

      {editing && <MonitorForm monitor={m} onClose={() => setEditing(false)} />}
    </Drawer>
  );
}

function MonitorForm({ monitor, onClose }: { monitor?: Monitor; onClose: () => void }) {
  const [v, setV] = useState({
    name: monitor?.name || '',
    url: monitor?.url || '',
    method: monitor?.method || 'HEAD',
    expected_status: monitor?.expected_status || 200,
    timeout_seconds: monitor?.timeout_seconds || 10,
    fail_threshold: monitor?.fail_threshold || 2,
    tags: (monitor?.tags || []).join(', '),
    enabled: monitor?.enabled ?? true,
  });

  const save = useAct(
    () => monitor
      ? patch(`/api/uptime/monitors/${monitor.id}`, { ...v, tags: v.tags.split(',').map((t) => t.trim()).filter(Boolean) })
      : post('/api/uptime/monitors', { ...v, tags: v.tags.split(',').map((t) => t.trim()).filter(Boolean) }),
    ['uptime-monitors', 'uptime-monitor', 'uptime-summary'],
    monitor ? 'Monitor updated' : 'Monitor created',
    onClose,
  );

  const testSettings = { url: v.url.trim(), method: v.method, expected_status: v.expected_status, timeout_seconds: v.timeout_seconds };
  const test = useMutation({
    mutationFn: (settings: typeof testSettings) => post<PreviewResult>('/api/uptime/test', settings),
  });
  const resultCurrent = test.variables && Object.entries(testSettings).every(([key, value]) => test.variables?.[key as keyof typeof testSettings] === value);
  const result = resultCurrent ? test.data : undefined;

  const valid = v.name.trim().length >= 2 && /^https?:\/\/.+/.test(v.url);

  const urlOk = /^https?:\/\/.+/.test(v.url);

  return (
    <Modal title={monitor ? `Edit: ${monitor.name}` : 'Add monitor'} onClose={onClose}>
      <Field label="Name" id="mon-name" hint="A short label to identify this site">
        <input id="mon-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="My Website" />
      </Field>
      <Field label="URL" id="mon-url" hint={v.url && !urlOk ? 'Must start with http:// or https://' : undefined}>
        <input id="mon-url" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} placeholder="https://example.com" style={v.url && !urlOk ? { borderColor: 'var(--danger)' } : undefined} />
      </Field>

      <div className="grid cols-2" style={{ gap: 12 }}>
        <Field label="Method" id="mon-method" hint="HEAD is faster, GET checks full response">
          <select id="mon-method" value={v.method} onChange={(e) => setV({ ...v, method: e.target.value })}>
            <option value="HEAD">HEAD</option>
            <option value="GET">GET</option>
          </select>
        </Field>
        <Field label="Expected status code" id="mon-status">
          <input id="mon-status" type="number" min={100} max={599} value={v.expected_status} onChange={(e) => setV({ ...v, expected_status: Number(e.target.value) })} />
        </Field>
      </div>

      <div className="grid cols-2" style={{ gap: 12 }}>
        <Field label="Timeout (seconds)" id="mon-timeout" hint="Max wait before marking as down">
          <input id="mon-timeout" type="number" min={1} max={30} value={v.timeout_seconds} onChange={(e) => setV({ ...v, timeout_seconds: Number(e.target.value) })} />
        </Field>
        <Field label="Consecutive failures to alert" id="mon-threshold" hint="Avoids alerts on brief glitches">
          <input id="mon-threshold" type="number" min={1} max={10} value={v.fail_threshold} onChange={(e) => setV({ ...v, fail_threshold: Number(e.target.value) })} />
        </Field>
      </div>

      <Field label="Tags" id="mon-tags" hint="Comma-separated, e.g. production, frontend, api">
        <input id="mon-tags" value={v.tags} onChange={(e) => setV({ ...v, tags: e.target.value })} placeholder="production, frontend, api" />
      </Field>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, padding: '10px 12px', borderRadius: 8, background: 'var(--surface, rgba(255,255,255,0.04))' }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 500 }}>Monitoring active</div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>{v.enabled ? 'Site will be checked every 60 seconds' : 'Paused — no checks will run'}</div>
        </div>
        <label style={{ position: 'relative', display: 'inline-block', width: 40, height: 22, cursor: 'pointer', flexShrink: 0 }}>
          <input type="checkbox" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} style={{ opacity: 0, width: 0, height: 0 }} />
          <span style={{ position: 'absolute', inset: 0, borderRadius: 11, background: v.enabled ? 'var(--accent)' : 'var(--muted)', transition: 'background 0.2s' }}>
            <span style={{ position: 'absolute', top: 2, left: v.enabled ? 20 : 2, width: 18, height: 18, borderRadius: '50%', background: '#fff', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.3)' }} />
          </span>
        </label>
      </div>

      <div className="uptime-preview">
        <button type="button" className="btn" disabled={!urlOk || test.isPending} onClick={() => test.mutate(testSettings)}>
          {test.isPending ? 'Testing…' : 'Test connection'}
        </button>
        <small> Public HTTP or HTTPS URLs on standard ports.</small>
        {resultCurrent && test.error && <ErrorBox error={test.error} />}
        {result && <div className="uptime-preview-result" role="status">
          <Status v={result.status} />
          {result.status_code != null && <span>HTTP {result.status_code}</span>}
          {result.response_time_ms != null && <span>{result.response_time_ms} ms</span>}
          {result.error && <span>{result.error}</span>}
        </div>}
      </div>
      {save.error && <ErrorBox error={save.error} />}
      <button className="btn primary" disabled={save.isPending || !valid} onClick={() => save.mutate(undefined as any)} style={{ marginTop: 16, width: '100%' }}>
        {save.isPending ? 'Saving…' : monitor ? 'Save changes' : 'Add monitor'}
      </button>
    </Modal>
  );
}
