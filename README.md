# FlakeScope

**Stop rerunning red builds. Find out why tests fail randomly and how to fix them.**

FlakeScope is a full-stack test reliability app. It parses supported test reports in the browser, scrubs sensitive values before analysis data leaves the browser, and presents test outcomes and failure patterns in a dashboard.

## Project status

### Working now

- React and Vite frontend in `client/`; Express API and MongoDB models in `server/`.
- Midnight teal interface with responsive overview, test-run history, failure groups, and investigation screens.
- Web Worker-only file reading, privacy scrubbing, parsing, normalization, failure grouping, and flakiness scoring; raw report contents are not read or analyzed on the page thread.
- Import up to 20 `.json`, `.txt`, or `.log` reports at once. Each file is limited to 4 MB and the combined selection to 20 MB.
- An analysis report with pass/fail/skipped totals, parsed test rows, failure details, normalized failure groups (including near-matches), per-test flakiness classification and correlations, and an estimated rerun-time cost.
- Privacy Preview with stable numbered redaction placeholders and a category/count summary for recognized credentials, tokens, emails, IP addresses, internal hosts, usernames, and local paths.
- A sample Jest report at `examples/sample-jest-report.json` for trying the import and results flow.
- A deterministic 50-run Node/Jest reliability dataset under `client/public/sample-logs/`, with a manifest, mixed runners/commits, ten stable tests, and planted flaky/order-dependent/broken cases.
- Firebase AI Logic integration using the modular Firebase JS SDK (`firebase/ai`): on-device-first summaries, cloud structured root-cause analysis, per-browser AI mode settings, App Check initialization, and active execution status.
- Optional Google Sign-In through Firebase Authentication. Signed-in users can explicitly save summary-only sessions to `users/{uid}/sessions/{sessionId}`, browse/reload/delete their last 50 sessions, and export scrubbed Markdown or JSON reports.
- Firestore session documents use a whitelist of KPIs, scrubbed failure groups, and scrubbed test scores. Raw logs, source reports, individual run rows, and original file names are excluded. `firestore.rules` restricts session reads, writes, and deletes to the authenticated owner UID and denies all other paths.
- Reports are cached in this browser. With MongoDB connected and a signed-in workspace, parsed scrubbed results are saved to the API and can be reviewed in run history.
- MongoDB-free demo mode for exploring the dashboard and browser-only report analysis.
- Express API endpoints for account sessions, dashboard data, imports, failures, tests, and GitHub Actions report intake.

### Current limits

- Supported inputs are Jest JSON, Jest/Vitest assertion output, pytest result lines, and raw CI `.log`/`.txt` output when individual test outcomes are present. JUnit XML, Playwright reports, ZIP archives, and arbitrary files are not parsed yet.
- Browser-cached reports stay in the current browser profile; they do not sync between devices. Workspace persistence requires MongoDB and an account.
- Flakiness requires outcomes from multiple runs. A single uploaded run reports pass/fail/skipped outcomes but cannot establish that a test is flaky.
- The dashboard's original demo figures are illustrative. **Load Sample Data** runs the checked-in 50-run dataset through the same privacy and analysis Worker as uploads, then shows the generated multi-run results locally.
- Firebase Google Sign-In and Firestore session history are an optional second account path alongside Express/MongoDB workspace accounts. Firebase project settings, Google provider enablement, Firestore database creation, and rules deployment are required before cloud history can be used.
- Firestore history stores summaries only, so reloaded sessions do not include per-run outcome strips or raw test result rows. The browser-local report remains the detailed view.
- A public landing page and optional live GitHub webhook setup are not complete.

## Requirements

- Node.js 20.19+ (or 22.12+)
- npm 10+
- MongoDB is optional for browser-only demo analysis; it is required for accounts and server-side report history.

## Run locally

From the repository root in PowerShell:

```powershell
npm.cmd install
npm.cmd run dev
```

The client normally opens at `http://localhost:5173`; the API listens at `http://localhost:4000`. If port 5173 is occupied, Vite may choose another port. Local development API CORS allows localhost ports, so the alternate client port can still connect. If the page says the API is offline, check that the API process is listening on port 4000 and reload the page.

Run either side independently:

```powershell
npm.cmd run dev:client
npm.cmd run dev:server
```

The client and API can also be built or started independently with `npm.cmd run build` and `npm.cmd start`. The repository test suite can be run with `npm.cmd test`.

## MongoDB persistence

Copy `server/.env.example` to `server/.env`, set `MONGODB_URI`, and provide a `SESSION_SECRET` of at least 32 characters. The example file includes a command to generate a secret. Restart the API after changing the environment. Without a MongoDB connection, `/api/health` reports demo mode; report parsing and browser-cached analysis still work, while accounts and database persistence are unavailable.

## Firebase AI Logic

Copy `client/.env.example` to `client/.env` and fill in the Firebase web app values from the Firebase console. Enable Firebase AI Logic for the project and configure App Check with a reCAPTCHA v3 site key before enabling enforcement. During local development, `VITE_APPCHECK_DEBUG_TOKEN=true` enables Firebase's debug-token flow; register the printed token in the Firebase console. Keep real debug tokens private and use the debug setting only in development.

Failure groups offer a one-sentence hybrid summary using the selected mode and cloud root-cause/fix analysis using a structured JSON response. Cloud prompts are built from scrubbed signatures, scrubbed sample stacks, and computed failure facts only. The `prefer_on_device` option asks Firebase AI Logic to use Gemini Nano when available and fall back to cloud; `only_on_device` never sends a request to cloud; `only_in_cloud` sends AI requests to cloud Gemini. The current Firebase Web SDK requires a supported desktop Chrome browser for Gemini Nano, and the first on-device model download can take several minutes. The badge reports the inference source used for the latest request.

## Optional Google Sign-In and Firestore history

Configure the Firebase web app values in `client/.env`, enable **Google** under Firebase Authentication providers, and create a Cloud Firestore database. Deploy the root rules file with the Firebase CLI:

```powershell
firebase deploy --only firestore:rules
```

The rules allow only the signed-in owner to read, create, update, or delete documents at `users/{uid}/sessions/{sessionId}`; all other Firestore paths are denied. In the report view, **Save to history** stores only aggregate KPIs, scrubbed failure group signatures/stacks, and scrubbed flakiness scores. The History drawer reloads or deletes those summary-only sessions. Markdown and JSON exports use the same scrubbed whitelist, and do not include raw logs, raw result rows, source filenames, or report contents. Saving is explicit; signing in does not upload the current analysis by itself.

The app creates Firebase Auth and Firestore clients only when Firebase web app configuration is present. Google Sign-In is independent of the Express/MongoDB workspace account. The exact Firestore payload shape is whitelisted again in `client/src/firebase/sessions.js`; the Firestore rules enforce owner access and top-level session/KPI fields and size limits.

## Import workflow and privacy

1. Select one or more supported report files in the import dialog. The selected runner can be auto-detected or set to Jest, Vitest, or Pytest.
2. A Web Worker reads the files, masks recognized credentials and personal values, and runs the complete analysis pipeline locally. The page receives only a scrubbed preview and scrubbed analysis results.
3. The analysis report shows test totals, outcomes, grouped normalized failure signatures, parsed failure details, per-test classifications/correlations, and estimated time spent rerunning failures.
4. The report is cached in browser storage. When a signed-in workspace and MongoDB are available, parsed, scrubbed test results may be sent to the API for persistence. Raw report contents are not sent to the API. Firebase history is separate and saves only whitelisted aggregate KPIs, failure groups, and scores after the user clicks **Save to history**.

The dashboard's **Load Sample Data** action fetches `sample-logs/manifest.json` and its 50 JSON reports inside the Web Worker, analyzes all runs together, and saves the resulting run history in this browser. Regenerate the deterministic fixtures from the repository root with `npm.cmd run samples:generate`.

## API

- `GET /api/health` reports API and database status.
- `GET /api/auth/me`, `POST /api/auth/register`, `POST /api/auth/login`, and `POST /api/auth/logout` manage custom workspace sessions.
- `GET /api/dashboard` returns workspace summary data.
- `POST /api/runs/import` accepts parsed test results, not raw report text.
- `GET /api/runs` and `GET /api/runs/:runId` return saved run history.
- `GET /api/failures` and `GET /api/failures/:fingerprint` return grouped failure data.
- `GET /api/tests/:testId` returns a test's observed history.
- `POST /api/ci/github-actions` accepts a Jest JSON report using a workspace ingest token.

## Folder layout

```text
client/                 React, Vite, UI, browser parser and privacy scrubber
  src/firebase/          Firebase initialization, optional Google Auth, and safe session persistence
  src/core/              Local parser, normalizer, failure grouper, scorer, and analysis pipeline
  src/workers/           Web Worker entry points
server/                 Express API and MongoDB persistence
  src/routes/            HTTP endpoints
  src/models/            Mongoose schemas
  src/services/          Authentication, parsing and failure grouping
examples/                GitHub Actions integration example
scripts/                 CI report submission helper
firestore.rules         Owner-only security rules for optional Firebase session history
```

Keep UI and browser-only code in `client/`. Keep API routes, persistence, and server-only secrets in `server/`.

## Roadmap

The project plan describes Firebase Auth/Firestore and hybrid Firebase AI Logic. The current implementation instead uses custom Express sessions and MongoDB, so decide whether to keep that backend or migrate before adding account storage and AI services.

1. **Expand format support:** add JUnit XML and Playwright ingestion, plus representative fixtures from real CI providers.
2. **Improve multi-run history:** make batch run identity explicit, support repeated imports as history, and validate correlations against larger multi-run fixtures.
3. **Complete upload and report UX:** add drag-and-drop, sample-data loading, report export, and a user-configurable rerun-minutes setting.
4. **Resolve the persistence direction:** retain the current MongoDB backend or migrate to Firebase Auth and Firestore with owner-only security rules.
5. **Validate Firebase AI in a configured project:** exercise Nano readiness, App Check enforcement, model quotas, unsupported browsers, and cloud fallback; refine the explainability and error states from those results.
6. **Finish product polish:** landing page, remaining settings, accessibility, and responsive checks; then consider GitHub repository connection and webhook-driven live updates.

Raw CI logs must remain out of cloud AI requests. Only short, scrubbed failure summaries should be considered for future AI features.



Try the sample import by selecting `examples/sample-jest-report.json` in the Import test log dialog. It includes five passing tests, two failures with a shared message, and one skipped test.
