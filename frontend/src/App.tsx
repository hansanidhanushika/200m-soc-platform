import { ShieldCheck } from 'lucide-react';
import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Shell } from './components/Shell';
import { Loading } from './components/ui';
import { useAuth } from './lib/auth';
import { type Me } from './lib/api';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Alerts = lazy(() => import('./pages/Alerts'));
const Cases = lazy(() => import('./pages/Cases'));
const Response = lazy(() => import('./pages/Response'));
const Approvals = lazy(() => import('./pages/Approvals'));
const Servers = lazy(() => import('./pages/Servers'));
const Assets = lazy(() => import('./pages/Assets'));
const Vulnerabilities = lazy(() => import('./pages/Vulnerabilities'));
const Compliance = lazy(() => import('./pages/Compliance'));
const Intel = lazy(() => import('./pages/Intel'));
const Runbooks = lazy(() => import('./pages/Runbooks'));
const Reports = lazy(() => import('./pages/Reports'));
const Integrations = lazy(() => import('./pages/Integrations'));
const Automation = lazy(() => import('./pages/Automation'));
const ThreatMap = lazy(() => import('./pages/ThreatMap'));
const MitreAttack = lazy(() => import('./pages/MitreAttack'));
const AnalystPerformance = lazy(() => import('./pages/AnalystPerformance'));
const SOARMetrics = lazy(() => import('./pages/SOARMetrics'));
const ThreatHunting = lazy(() => import('./pages/ThreatHunting'));
const SigmaRules = lazy(() => import('./pages/SigmaRules'));
const Playbooks = lazy(() => import('./pages/Playbooks'));
const Correlation = lazy(() => import('./pages/Correlation'));
const Enrichment = lazy(() => import('./pages/Enrichment'));
const UEBAPage = lazy(() => import('./pages/UEBA'));
const CopilotPage = lazy(() => import('./pages/Copilot'));
const SimulationPage = lazy(() => import('./pages/Simulation'));
const TriageQueue = lazy(() => import('./pages/TriageQueue'));
const Notebooks = lazy(() => import('./pages/Notebooks'));
const IntegrationHealth = lazy(() => import('./pages/IntegrationHealth'));
const Uptime = lazy(() => import('./pages/Uptime'));
const DdosMonitoring = lazy(() => import('./pages/DdosMonitoring'));
const ThreatIntelSharing = lazy(() => import('./pages/ThreatIntelSharing'));
const ShiftHandoff = lazy(() => import('./pages/ShiftHandoff'));
const WarRoom = lazy(() => import('./pages/WarRoom'));
const Clients = lazy(() => import('./pages/Clients'));
const LogSearch = lazy(() => import('./pages/LogSearch'));
const EvidenceVault = lazy(() => import('./pages/EvidenceVault'));
const ScheduledJobs = lazy(() => import('./pages/ScheduledJobs'));
const Xdr = lazy(() => import('./pages/DetectionWorkspaces').then(({ Xdr }) => ({ default: Xdr })));
const RiskAnalytics = lazy(() => import('./pages/DetectionWorkspaces').then(({ RiskAnalytics }) => ({ default: RiskAnalytics })));
const Investigations = lazy(() => import('./pages/Investigations'));
const InvestigationWorkspace = lazy(() => import('./pages/InvestigationWorkspace'));
const Admin = lazy(() => import('./pages/Admin'));

function MfaGate({ me, returnTo }: { me: Me; returnTo: string }) {
  const { logout } = useAuth();
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', background: 'var(--bg)', padding: 20 }}>
      <div style={{ maxWidth: 440, width: '100%', background: 'var(--surface)', borderRadius: 12, border: '1px solid var(--border)', padding: '36px 32px', textAlign: 'center' }}>
        <ShieldCheck size={40} style={{ color: 'var(--accent)', marginBottom: 16 }} />
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Multi-Factor Authentication Required</h2>
        <p style={{ color: 'var(--muted)', fontSize: 14, lineHeight: 1.6, margin: '0 0 20px' }}>
          Your organization requires MFA verification to access the platform.
          {me.auth_mode === 'oidc'
            ? ' You will be redirected to verify with your authenticator app (Google Authenticator).'
            : ' Please enter your password and authenticator code to continue.'}
        </p>
        <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '12px 16px', marginBottom: 20, fontSize: 13, color: 'var(--muted)', lineHeight: 1.6, textAlign: 'left' }}>
          <strong style={{ color: 'var(--text)' }}>How it works:</strong>
          <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>
            <li>Click the button below to start verification</li>
            <li>Open Google Authenticator on your phone</li>
            <li>Enter the 6-digit code when prompted</li>
          </ol>
        </div>
        {me.auth_mode === 'oidc' ? (
          <a href={`/api/auth/oidc/step-up?return_to=${encodeURIComponent(returnTo)}`} className="btn primary" style={{ width: '100%', justifyContent: 'center', padding: '12px 20px' }}>
            Verify with Google Authenticator
          </a>
        ) : (
          <a href={`/login?auth_error=mfa_required&next=${encodeURIComponent(returnTo)}`} className="btn primary" style={{ width: '100%', justifyContent: 'center', padding: '12px 20px' }}>
            Verify your identity
          </a>
        )}
        <button onClick={logout} className="btn" style={{ width: '100%', justifyContent: 'center', marginTop: 10, padding: '10px 20px' }}>
          Sign out
        </button>
      </div>
    </div>
  );
}

function Guard({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (me.step_up_required && (!me.step_up_until || new Date(me.step_up_until) <= new Date())) {
    return <MfaGate me={me} returnTo={loc.pathname + loc.search} />;
  }
  return <>{children}</>;
}

function Need({ cap, children }: { cap: string; children: ReactNode }) {
  const { can } = useAuth();
  // A page the role can't use is hidden everywhere; reaching it by URL or an old bookmark goes home instead of a dead end.
  return can(cap) ? <>{children}</> : <Navigate to="/app" replace />;
}

export default function App() {
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/" element={<Login />} />
        <Route path="/login" element={<Login />} />
        <Route path="/app" element={<Guard><Shell /></Guard>}>
          <Route index element={<Dashboard />} />
          <Route path="alerts" element={<Need cap="alerts.read"><Alerts /></Need>} />
          <Route path="siem" element={<Need cap="alerts.read"><Alerts workspace="siem" /></Need>} />
          <Route path="hunting" element={<Need cap="hunts.read"><ThreatHunting /></Need>} />
          <Route path="edr" element={<Need cap="assets.read"><Assets endpoint /></Need>} />
          <Route path="xdr" element={<Need cap="alerts.read"><Xdr /></Need>} />
          <Route path="soar" element={<Need cap="automation.read"><Automation soar /></Need>} />
          <Route path="risk" element={<Need cap="vulns.read"><RiskAnalytics /></Need>} />
          <Route path="cases" element={<Need cap="cases.read"><Cases /></Need>} />
          <Route path="investigations" element={<Need cap="cases.read"><Investigations /></Need>} />
          <Route path="investigations/:id" element={<Need cap="cases.read"><InvestigationWorkspace /></Need>} />
          <Route path="response" element={<Need cap="response.read"><Response /></Need>} />
          <Route path="approvals" element={<Need cap="response.approve"><Approvals /></Need>} />
          <Route path="servers" element={<Need cap="servers.read"><Servers /></Need>} />
          <Route path="assets" element={<Need cap="assets.read"><Assets /></Need>} />
          <Route path="vulnerabilities" element={<Need cap="vulns.read"><Vulnerabilities /></Need>} />
          <Route path="compliance" element={<Need cap="compliance.read"><Compliance /></Need>} />
          <Route path="intel" element={<Need cap="intel.read"><Intel /></Need>} />
          <Route path="runbooks" element={<Need cap="runbooks.read"><Runbooks /></Need>} />
          <Route path="reports" element={<Need cap="reports.read"><Reports /></Need>} />
          <Route path="analysts" element={<Need cap="metrics.read"><AnalystPerformance /></Need>} />
          <Route path="soar-metrics" element={<Need cap="metrics.read"><SOARMetrics /></Need>} />
          <Route path="integrations" element={<Need cap="integrations.read"><Integrations /></Need>} />
          <Route path="automation" element={<Need cap="automation.read"><Automation /></Need>} />
          <Route path="threat-map" element={<Need cap="alerts.read"><ThreatMap /></Need>} />
          <Route path="mitre" element={<Need cap="alerts.read"><MitreAttack /></Need>} />
          <Route path="sigma" element={<Need cap="detections.read"><SigmaRules /></Need>} />
          <Route path="playbooks" element={<Need cap="playbooks.read"><Playbooks /></Need>} />
          <Route path="correlation" element={<Need cap="incidents.read"><Correlation /></Need>} />
          <Route path="enrichment" element={<Need cap="intel.read"><Enrichment /></Need>} />
          <Route path="ueba" element={<Need cap="ueba.read"><UEBAPage /></Need>} />
          <Route path="copilot" element={<Need cap="copilot.read"><CopilotPage /></Need>} />
          <Route path="simulation" element={<Need cap="simulation.read"><SimulationPage /></Need>} />
          <Route path="triage" element={<Need cap="alerts.triage"><TriageQueue /></Need>} />
          <Route path="notebooks" element={<Need cap="notebooks.read"><Notebooks /></Need>} />
          <Route path="integration-health" element={<Need cap="integrations.read"><IntegrationHealth /></Need>} />
          <Route path="uptime" element={<Need cap="uptime.read"><Uptime /></Need>} />
          <Route path="ddos" element={<Need cap="ddos.read"><DdosMonitoring /></Need>} />
          <Route path="threat-intel-sharing" element={<Need cap="threat_intel.read"><ThreatIntelSharing /></Need>} />
          <Route path="handoff" element={<Need cap="handoff.read"><ShiftHandoff /></Need>} />
          <Route path="warroom" element={<Need cap="warroom.read"><WarRoom /></Need>} />
          <Route path="clients" element={<Need cap="clients.read"><Clients /></Need>} />
          <Route path="logs" element={<Need cap="logs.read"><LogSearch /></Need>} />
          <Route path="evidence" element={<Need cap="evidence.read"><EvidenceVault /></Need>} />
          <Route path="jobs" element={<Need cap="automation.read"><ScheduledJobs /></Need>} />
          <Route path="admin" element={<Need cap="admin.settings"><Admin /></Need>} />
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
