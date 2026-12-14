# 200M Security Operations Center Platform

One workspace for the SOC: alerts, cases, approvals-gated response, servers, assets, vulnerabilities, compliance, threat intel,
runbooks, reports, automation and tool integrations (Wazuh, TheHive, Cortex, MISP, Velociraptor, OpenVAS/GVM, Shuffle, OPSI,
Bareos, Uptime Kuma, Prometheus, ClickUp, Slack, Telegram, email, Keycloak).

- `backend/`  FastAPI + SQLAlchemy 2 + Alembic (Python 3.12+)
- `frontend/` React 18 + TypeScript + Vite (new 200M design, light/dark)
- `docker-compose.yml`  PostgreSQL 16, Redis 7, Keycloak 26, backend, nginx-served frontend

## Run locally (development, SQLite, local users + TOTP)

```bash
cd backend
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"            # add ,pdf for PDF reports (needs pango libraries)
export SOC_COOKIE_SECURE=false          # plain http on localhost only
python -m app.cli init-db
python -m app.cli seed-demo             # demo users (password Demo-Passw0rd!) and sample data; prints TOTP secrets
python -m app.cli totp admin@demo.local # current 6-digit code
uvicorn app.main:create_app --factory --port 8000

cd ../frontend && npm ci && npm run dev  # http://localhost:5173 (proxies /api to :8000, override with SOC_API)
```

Demo logins: `admin@demo.local`, `l2@demo.local`, `l1@demo.local`, `viewer@demo.local`. Dev auth is refused when `SOC_ENVIRONMENT=production`.

## Checks

```bash
cd backend  && pytest -q && ruff check app tests && mypy app
# same suite on PostgreSQL (wiped between tests), plus the migration checks (needs an empty database):
SOC_TEST_DATABASE_URL=postgresql+psycopg://user:pass@localhost/soc_test SOC_TEST_MIGRATIONS_URL=postgresql+psycopg://user:pass@localhost/soc_migrate pytest -q
cd frontend && npm run typecheck && npm run lint && npm test && npm run build
```

## Run with Docker (everything, including Keycloak SSO)

```bash
sh scripts/setup.sh                # once: writes .env with random secrets and prints the logins
docker compose up --build       # first start takes a few minutes (Keycloak imports the realm)
```

| Service | URL |
|---|---|
| SOC platform | http://localhost:8080 |
| Keycloak admin console | http://localhost:8081 |

There is **one login to start with: the super admin**, whose email and password you enter when running `setup.sh`. Sign in with
**Continue with company SSO**. On the first sign-in Keycloak makes you change the password and enrol an authenticator app (TOTP); after that you
need the code at every sign-in.

Super admins and admins can manage other people: **Administration > Users > Add user** creates the account in Keycloak (with a temporary
password you give them, which they must change at first login, plus authenticator enrolment) and in the platform, with the role you pick
(viewer, l1, l2 or admin) and the clients they may see. Administrators can also edit names/emails, change roles, set client access and permission overrides, and enable/disable accounts there.
Profiles, roles and account state sync to Keycloak; client access and permission overrides are stored in SOC. Linked users are managed by their Keycloak ID, so email changes do not break account editing. User administration applies directly. Super-admin accounts are protected from account management by regular admins. Administrators cannot edit their own account from this page.

To designate a **primary super admin**, assign the intended user to **SOC Super Admins** in the Keycloak `soc` realm, then copy that user's ID from Keycloak **Users → Details**. Set `SOC_PRIMARY_SUPERADMIN_SUBJECT` to that ID in the backend environment and recreate the backend container to load it. The account needs an interactive SOC session and the `superadmin` role. The primary can edit, disable, reset the password of, or delete other super-admin accounts from **Administration → Users**. Manage super-admin group membership in Keycloak.

In **Administration > Users**, administrators can **Reset password**. In Keycloak mode this sets a temporary
password, requires a change at the next sign-in, and ends existing Keycloak and SOC sessions. The account's authenticator stays enrolled.
For an older local/pending SOC account missing from Keycloak, select **Create in Keycloak** in the password dialog; this preserves its SOC ID,
client access and history. If it already exists in Keycloak, leave that option off and reset its password to link it.
In the Keycloak admin console, select the `soc` realm (or your configured `SOC_KC_REALM`) to find SOC users.

Administrators and the super admin can **Delete** an account (confirm by typing its email). In Keycloak mode the account is removed from Keycloak first, then from SOC; if Keycloak fails nothing changes, and a retry works if the Keycloak account is already gone. The user is signed out immediately, their API tokens, sessions and client access are removed, and their open alerts, cases and tasks are unassigned. If past requests, approvals or records still reference them, the row is kept as an anonymised "Deleted user" (so history stays intact) and the email can be reused. Your account and the primary super admin are protected from deletion. Other super admins can be deleted by the primary.

**Groups set privileges.** The `soc` realm has groups that mirror the SOC platform's RBAC: **SOC Super Admins**, **SOC Admins**, **SOC Analysts** (with **SOC L1 Analysts** and **SOC L2 Analysts** subgroups, both inheriting it) and **SOC Viewers**. Each maps to the matching realm role, which is what sets the user's SOC role at sign-in (the token includes roles inherited from groups), and lists that role's SOC permissions as client roles on the `soc-platform` client, for example `alerts.triage` or `cases.close`, so a group's role mapping reads like any Keycloak ACL. SOC stays the source of truth: the mirrored permissions follow the role defaults in SOC and any permission matrix saved under Administration > Permissions; editing them in Keycloak does not change what SOC allows. Users created or changed from SOC are put in the right group (L1 in SOC L1 Analysts, L2 in SOC L2 Analysts; people placed directly in SOC Analysts keep the L1 role) and any leftover direct role is removed, so moving them between groups in Keycloak takes effect. SOC never adds anyone to **SOC Super Admins**: assign that deliberately in Keycloak.

New installs get all of this from the realm import. For an existing realm, **Sync with Keycloak** creates the groups (moving existing L1 and L2 groups under SOC Analysts so members keep their access) and mirrors the permissions. Listing the permissions as role mappings needs the `soc-admin` service account to hold the `manage-clients` and `view-clients` roles (Clients > soc-admin > Service accounts roles > Assign role > realm-management). Without them SOC lists each group's permissions as attributes instead (`soc_role`, `soc_permissions`, visible on the group's Attributes tab), and the sync dialog says which it did; nothing else needs the extra roles. If groups cannot be managed at all, SOC falls back to direct realm roles.

To manage users from Keycloak instead, use **Sync with Keycloak**: it imports users created there (role from their realm role), links local placeholders, and takes name, role and enabled state from Keycloak. Accounts deleted in Keycloak are listed and only removed from SOC after you confirm. Imported users have no client access until you assign it.
Development mode creates local SOC users only; it does not synchronize users to Keycloak. The owner's own password is changed on the Keycloak account page.

**Sync also runs on its own** every 15 minutes (`SOC_KEYCLOAK_SYNC_MINUTES`, `0` turns it off). The scheduled run imports new users and applies role, name and enabled changes made in Keycloak, signing affected users out. A user deleted in Keycloak is signed out, their API tokens are revoked and their SOC account is **disabled, not deleted** (delete it from Administration if you want it gone). If most accounts vanish from Keycloak at once, it changes nothing and reports it, since that is more likely a Keycloak problem than real deletions. The Users tab shows when it last ran and what it did. Groups and permissions are refreshed by the button and whenever permissions are saved, not by the scheduled run.


Roles come from the `soc_role` claim. Sign-in uses MFA through Keycloak. Sensitive admin actions do not ask for a second MFA by default; set `SOC_STEP_UP_REQUIRED=true` to require a fresh re-verification first (fresh TOTP, `acr=mfa-webauthn`, `auth_time` within 2 minutes). API tokens can never perform these actions either way.
The app talks to Keycloak's Admin API through the `soc-admin` service account (it only has user-management rights in the `soc` realm).

How it fits together: the browser talks to nginx (`web`) and to Keycloak directly. The backend validates ID tokens against the public issuer but fetches
tokens and keys over the internal network (`SOC_OIDC_INTERNAL_ISSUER`). Keycloak has its own PostgreSQL. Compose project name is `soc`; data lives in the
`pgdata`, `kcdata`, `redisdata`, `reports` volumes (`docker compose down -v` wipes them).

Limits: `KC_SUPERADMIN_PASSWORD` in `.env` is only the initial password; it stops working once you change it, so delete it from `.env` afterwards if you like. Signing out redirects to Keycloak's logout page, which asks "Do you want to log out?" once (no `id_token_hint` is kept server side). 

### Going to production

1. Put a TLS reverse proxy in front of `web` (127.0.0.1:8080) and `keycloak` (127.0.0.1:8081).
2. In `.env` set `SOC_PUBLIC_URL`, `KC_PUBLIC_URL` to the HTTPS hostnames, `SOC_COOKIE_SECURE=true`, `SOC_ENVIRONMENT=production`, and your egress allow-list.
3. The realm import only runs when the realm does not exist yet. If the public URLs change later, edit the client's redirect URIs in the Keycloak console.
4. Production refuses to start unless: OIDC auth, secure cookies, a secrets key (or Vault), PostgreSQL, and HTTP connectors disabled.
5. First run: use the one-time `SOC_BOOTSTRAP_TOKEN` with `/api/setup/*` (API only; there is no setup screen yet), then connect Wazuh under **Integrations → Add integrations**. Manage investigations in **Cases** and automation in **Playbooks**. Existing TheHive, Shuffle, and Keycloak connector records remain available under **Connected**.


## Attack simulation (Caldera)

The **Attack Simulation** page drives [MITRE Caldera](https://github.com/mitre/caldera). Caldera runs real attack techniques on the hosts where its agents are installed, so use test or lab hosts, and agree the scope with the people who will approve it.

1. **Run it.** In `.env` set `COMPOSE_PROFILES=keycloak,caldera`, then deploy (or `docker compose up -d caldera`). The image is pinned (`ghcr.io/mitre/caldera:5.2.0`; override with `CALDERA_IMAGE`). On first start Caldera writes `conf/local.yml` with generated API keys and logins, kept in the `calderaconf` volume.
2. **Get the API key.** `docker compose exec caldera grep api_key_red conf/local.yml`. The web logins are under `users:` in the same file.
3. **Connect the SOC.** Go to **Integrations > Add > MITRE Caldera**, URL `http://caldera:8888`, API key = `api_key_red`, default agent group (for example `red`), then **Test connection** and enable it. `http://caldera:8888` is the one plain-HTTP address the SOC allows, because it never leaves the private Docker network; any other Caldera URL must be HTTPS on an approved internal network.
4. **Web UI (optional).** Caldera's UI listens on `127.0.0.1:8888` on the server. Put your HTTPS reverse proxy in front of it (as for Keycloak) if you want to use it from a browser.
5. **Agents.** Install Caldera's agent on the test hosts from the Caldera UI. Agents must reach Caldera on port 8888: set `CALDERA_BIND` to the server's lab-network address and allow only that network in the firewall.

**Running a simulation.** On **Attack Simulation > Run Simulation**, choose MITRE Caldera, *Run adversary emulation*, the agent group, the `adversary_id` and an operation name, and a reason. It goes to **Approvals** and starts only after **two other people approve it** (the super admin's own requests are the exception, as for every response action). **Stop operation** runs immediately. Results appear on the **Results** tab.

## Security model (summary)

HttpOnly SameSite=Strict server-side sessions (idle 15 min, absolute 8 h), CSRF token + Origin check, OIDC auth code + PKCE with pinned algorithms,
optional step-up MFA for sensitive changes (`SOC_STEP_UP_REQUIRED`), RBAC with client scoping, request-approve-execute response engine (no self-approval, payload-hash binding,
two approvals for critical actions, kill switch), hash-chained audit log, secrets encrypted (Fernet) or in Vault, SSRF egress policy on every
connector call, signed/bearer webhooks with replay protection, rate limits, CSP and security headers.

## Health checks

The backend exposes `/healthz` for liveness. Docker probes `/readyz`, which checks the database, configured Redis, and recent successful ticks from enabled workers. A worker is ready after its first successful tick and becomes unready if it stops or its last success is older than three intervals (with a minimum threshold of 90 seconds).

## Known limits (read before go-live)

- For a staging acceptance check, sign in via Keycloak as an analyst assigned to a test client, verify the Wazuh connection, and locate a fresh alert for that client. Create a case from the alert, verify the link and audit entry, then sign in as an analyst outside that client and confirm both records are absent from their workspace. Record the connector versions and outcome.
- Not exercised against real tools: tests use mocked HTTP for connectors, `fakeredis`, and a locally generated OIDC key. Validate each integration with **Test connection** against your real instances.
- Velociraptor (gRPC) and OpenVAS (GMP) connectors are implemented against `pyvelociraptor` / `python-gvm` (the `connectors` extra, included in the Docker image) and tested with fakes, but not yet against a live Velociraptor or GVM 22.4+ server. Velociraptor `kill_process` is not supported. Remediation artifact names are Velociraptor's stock `*.Remediation.Quarantine` artifacts.
- CI runs the full suite and the migrations on PostgreSQL 16 (as in production) as well as SQLite; the migration test fails if the models and migrations ever differ. Migrations target PostgreSQL only: SQLite development databases are built from the models by `init-db`.
- Slack/Telegram notifiers call those SaaS APIs directly (outside the egress allow-list). Scheduled reports are generated but not emailed. Workers run in-process (not arq). OpenSearch is not used yet (alert search uses the database).
- There is no first-run setup screen and no per-user TOTP enrolment page (OIDC mode delegates MFA to Keycloak).


## Cloudflare DDoS monitor

Under DDoS Monitoring, add a Cloudflare provider. Select website/CDN traffic and enter the zone ID, or select Magic Transit and enter the account ID. Supply a scoped token with Analytics Read access for that resource. The collector permits the fixed HTTPS Cloudflare GraphQL endpoint when it resolves to public addresses. Set `SOC_CLOUDFLARE_ANALYTICS_EGRESS=false` to disable this outbound connection. The general connector allow-list is configured independently. Save the provider, reopen it, and use Test saved connection to run the same analytics query used by the collector.

The API Token eye can reveal the saved Cloudflare credential for an interactive super admin with recent MFA. Each reveal creates an audit entry. The saved token hides after 30 seconds or when the tab is hidden.

Enabled providers poll every five minutes, reading the past 30 minutes to pick up delayed or revised buckets. CDN bandwidth is edge response bytes converted to average bits per second over each minute. Magic Transit reports five-minute tunnel bandwidth. The chart shows measured samples from the last six hours. An accessible dataset with no measurements yields an empty chart. Failed checks preserve earlier measurements and display the collection error.
