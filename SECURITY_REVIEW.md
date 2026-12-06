# TnT security review

Reviewed the local workbench (Node/TypeScript server on `127.0.0.1`, React UI, Maestro, Mockoon, OpenRouter / OpenAI-compatible / Copilot). No live provider calls were made. Secret values were not printed. `npm audit` for production dependencies is clean. The dev-dependency findings below were upgraded in this change.

Severity is impact on this single-user local app, not a generic internet service.

## Fixed in this change

### 1. High — private-host check missed addresses the URL parser still dials

**Location:** `server/ai/config.ts` (`assertCloudBaseUrl`), now `server/ai/private-host.ts`. The Settings field uses the same function (`src/ai-settings.tsx`, `cloudBaseUrlProblem`).

**Impact:** Before an API key is sent, the server is supposed to reject loopback, link-local, and private base URLs unless `TNT_AI_BASE_URL_ALLOWLIST` names that exact host. The check looked at the raw hostname text. Node’s URL parser rewrites several of those addresses first, so the check did not see them:

- IPv4-mapped IPv6, such as `[::ffff:127.0.0.1]` and `[::ffff:169.254.169.254]`, is stored as hex (`[::ffff:7f00:1]`, `[::ffff:a9fe:a9fe]`). The old rule only matched `::1`, `fe80:`, `fc`, and `fd`.
- `localhost.` (trailing dot) and `localhost.localdomain` are not the string `localhost`.
- Link-local IPv6 is `fe80::/10` (`fe80` through `febf`), not only the `fe80:` prefix.
- Unspecified `[::]`, site-local `fec0::/10`, 6to4 and NAT64 forms that embed a private IPv4 address, Teredo (`2001:0::/32`), and the local NAT64 prefix were accepted.
- Decimal, hex, and short IPv4 (`2130706433`, `0x7f.0.0.1`, `127.1`) were already safe because the URL parser rewrites them to `127.0.0.1` before the check.

A saved or hand-edited base URL in one of the missed forms would send the bearer token to loopback or to a link-local address such as the cloud metadata IP. `connect`, the connection test, and the model catalog all go through `assertCloudBaseUrl`.

**Fix:** One shared classifier. Public hosts (`api.openai.com`, `8.8.8.8`, public IPv6, 6to4/NAT64 of a public IPv4) still pass. An allowlist entry still opts in that exact hostname only; a mapped form of an allowlisted IPv4 does not inherit the allowlist. The Settings message is the existing “local endpoints are not available” text. Ask AI and Results were not changed.

**Tests:** `tests/private-host.test.ts`, plus the save-path cases in `tests/ai-config.test.ts`.

### 2. Medium — workspace root was created world-traversable

**Location:** `server/root-ownership.ts` (`prepareRoot`).

**Impact:** `.tnt` holds workspaces, script source, run logs, and `ai-config.json`. API keys are not in that file (keychain or process memory). On a multi-user Mac the directory was created with the process umask, usually `0755`, so another account that could walk the parent directory could read those files.

**Fix:** After create, the root is `chmod 0700`. The next start also tightens a root that already exists. Other accounts lose read access. That is the intended change.

**Tests:** `tests/root-ownership.test.ts`.

### 3. Low — responses could be framed by another local port

**Location:** `server/http.ts`.

**Impact:** The server already rejects a foreign `Host`, a mismatched `Origin`, and `Sec-Fetch-Site: cross-site`, and it does not send `Access-Control-Allow-Origin`. A page on another site cannot read `/api/status` (which returns the in-memory session token) or submit a state-changing request. `http://127.0.0.1:<other-port>` is schemeful same-site, so `Sec-Fetch-Site` is `same-site` and was not rejected. That page still cannot read the response, but it could frame the workbench and overlay clicks (Run, Trust script).

**Fix:** Every response now sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, and `Content-Security-Policy: frame-ancestors 'none'`. The knowledge reader’s stricter policy is still the one written on those responses (`script-src 'none'` and `sandbox` remain). The shell document is otherwise unchanged: the CSP does not restrict scripts or styles.

**Tests:** `tests/runner.test.ts`. Confirmed on a production process: `GET /` is still the HTML shell with those headers; a spoofed `Host` and a cross-site fetch are 403.

### 4. Low — dev server could serve `.tnt`

**Location:** `vite.config.ts`.

**Impact:** Development uses Vite’s middleware. Its file server can answer `/@fs/...` for files under the project. `.tnt` is inside the project. Cross-origin pages are still stopped by the host and `Sec-Fetch-Site` checks. A same-origin request could read workspace files.

**Fix:** `server.fs.deny` includes `.tnt`. Vite replaces the default deny list instead of appending, so the defaults (`.env`, private keys, `.git`, `.npmrc`) are repeated in the config.

**Tests:** `tests/private-host.test.ts`.

### 5. High (dev only) — Vite 8.3.2 and undici 7.30.0

**Location:** `package.json`, `package-lock.json`.

**Impact:** `npm audit` (full tree) reported two high advisories, both outside production:

- `vite` 8.3.0–8.3.2 (dev server). Advisories include cross-origin script execution through the custom middleware, files outside `server.fs.allow` being served, and a wasm-instance probe that leaks the first bytes of a denied file. Also Windows `launch-editor` issues, which do not apply to this Mac app but ship in the same releases.
- `undici` 7.30.0 via `jsdom` (tests only): several high DoS and TLS issues, fixed in 7.30.1+.

`npm audit --omit=dev` reported zero vulnerabilities. The production server does not load Vite.

**Fix:** `vite` 8.4.1. `undici` override `7.30.5` (jsdom stays on 7.x). A later `npm audit` reported zero vulnerabilities.

### 6. Low — CI token permissions

**Location:** `.github/workflows/ci.yml`.

**Impact:** The workflow had no `permissions` block and left checkout credentials in the job. It does not use repository secrets, `pull_request_target`, or a push step. The default `GITHUB_TOKEN` was broader than the jobs need.

**Fix:** Workflow `contents: read`. The end-to-end job also has `actions: write` so a failed run can still upload Playwright artifacts. Checkout uses `persist-credentials: false`.

## Checked and left as they are

### Medium — cloud base URL is not checked after DNS — not fixed

**Location:** `assertCloudBaseUrl` / `server/ai/providers/openai-compatible.ts`.

A public name such as `127.0.0.1.nip.io` is not a private hostname, but it resolves to loopback. The check runs on the name, not on the addresses returned at request time, and a name can change after it is saved. Closing that means resolving (or connecting) only to global addresses and pinning that result. That changes which hosts can be saved and adds a DNS dependency to Settings. Left for an explicit decision. Redirects are already refused (`redirect: 'manual'`).

### Medium — imported Mockoon plan can proxy to an arbitrary URL — not fixed

**Location:** `server/mockoon.ts` (`validateMock`, `proxyHost`).

The backend URL must be `http` or `https` without userinfo, query, or fragment, and it cannot be the mock’s own port. It is not limited to loopback. Passthrough routes are proxied there when a scenario runs. An imported workspace can therefore point the mock at a link-local or internal address. TLS files, callbacks, and response file paths are already rejected. The import review text already says to review the backend URL and port. Blocking non-loopback backends would break a test that targets a LAN or staging API. Left for an explicit decision.

### Medium — imported flows can run inline JavaScript without the script-trust prompt — fixed

**Location:** `server/flow-scripts.ts`, `server/script-trust-store.ts`, `server/scenarios.ts` (`start`), `src/run-script-ui.tsx` (existing trust prompt).

Imported YAML can execute JavaScript when the scenario runs. That content now uses the same trust record as Run script: origin `imported` until this Mac approves the current source hash, and a hash change drops the approval. A workspace the user authored here, or a copy of one, stays `local` and runs without a prompt. A script the user adds in the editor after import is `local`. Import, copy of an import, and a new script introduced by applying a draft are `imported`. The run is refused with `Script needs trust` before a device or Maestro is started. The existing trust panel shows the source and Trust this script; nothing new was added to Ask AI, Settings, or Results.

Commands covered:

- `evalScript`, including nested `runFlow` / `repeat` / `retry` commands, reusable flow files, and `onFlowStart` / `onFlowComplete`.
- `when.true` condition scripts, including a raw script that is not wrapped in `${}`.
- `${...}` expressions in any command string (for example `inputText` or `openLink`) when the expression is not a plain variable read: `${NAME}`, `${output.field}`, or `${maestro.field}`.

`runScript` file references are still rejected and never reach Maestro. `openLink` itself only opens a URL; JavaScript inside its `${}` value is covered by the expression rule. TnT-generated checkpoint scripts are not part of the authored YAML, so they are not prompted.

A copy of an import made before this change, whose only scripts are in YAML and which has no imported Run script rows, is not distinguishable from a copy of a local workspace. New imports and new copies are tracked. Deleting the trust store still fails closed for an import (`sourceWorkspace.kind` is `import`). A copy loses that signal with the store; Run script rows on that copy still fail closed.

### Low — Maestro JUnit parse — not fixed

**Location:** `server/scenarios.ts` (`XMLParser`).

`npm audit` did not report `fast-xml-parser`. The parser is not a full XML stack and does not fetch external entities. Default entity expansion of a hostile `report.xml` could still burn CPU. That file is written by Maestro into the run directory. Turning entity processing off can change failure text in Results when a report contains entities. Left unchanged so Results stay as they are.

### Informational — session token on `GET /api/status`

**Location:** `server/http.ts`.

The token is per process, returned so the UI can send `X-TnT-Token`. It is not a cookie. State-changing routes require that header, `Content-Type: application/json`, and an `Origin` equal to the workbench. There is no CORS header. Any other process on the machine can still call the port; that is the local trust boundary.

### Informational — other areas reviewed

- **Bind.** `server.listen(port, '127.0.0.1')`. `PORT` must be 1024–65535. Not `0.0.0.0`.
- **Command execution.** `xcrun` / `simctl` / `plutil` / Maestro / Mockoon / `security` are `execFile` or `spawn` with argument arrays, not a shell. Simulator ids are UUID-checked before they are passed back. Bundle ids are a dotted identifier. Runtime input names are uppercase and bounded; values are a single argv element. Mockoon is started with a fixed argv and the admin token only in that process’s env.
- **Paths.** Production static files are `path.resolve`d under `dist` and rejected when they escape. Run artifacts are realpath-checked against the run directory and must be listed on the run. Knowledge files go through `safeDirectory` / `safeFile` (no `..`, no symlinks). Launch screenshots use a UUID path segment.
- **Secrets.** Public AI config returns `configured` and `keySource`, not the key. `ai-config.json` is mode `0600` and does not contain the key. Keychain writes use `security -i` on stdin. Logs are an allowlist (`server/ai/log.ts`). Provider errors go through `redactSecrets` and bearer redaction. Copilot text redacts `ghp_` / `gho_` / `ghu_` / `github_pat_`. `TNT_AI_API_KEY` is dev-only and is not copied into the HTTP body. Exports were not found to include provider keys.
- **XSS.** React text rendering. Knowledge HTML is escaped; the reader CSP is `script-src 'none'` plus `sandbox`. Diagram source is a `<pre>`. Run artifacts are `image/png` or `text/plain`. Reference screenshots must be PNG/JPEG data URLs.
- **Deserialization.** Request and file JSON is `JSON.parse` plus field checks. Authoring rejects duplicate keys before Ajv. YAML uses the `yaml` package’s document API. No custom binary deserializer.
- **Git history.** A full-history patch scan for GitHub tokens, AWS access-key ids, Slack tokens, Google API keys, private-key blocks, and long `sk-` values found one hit: `tests/ai-config.test.ts` in `fe517af17542dc1a91e17dc64767450aef0d93c1` (still present). It is a 24-character test fixture, not a provider credential. No other commit matched.
- **CI secrets.** No `secrets.*` context and no `pull_request_target`.

## Verification

`npm run typecheck`, `npm test` (979 passed), `npm run build`, and `npm run check:canvas-contract` passed on Linux. The two macOS-only `plutil` cases in `tests/apps.test.ts` were not run here. Ask AI was not exercised against a live provider.
