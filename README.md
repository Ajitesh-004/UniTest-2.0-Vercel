# UniTest 2.0

![UniTest](public/brand/unitest-logo-horizontal.png)

UniTest is a learning and assessment application built with Next.js, TypeScript, Google Gemini and PostgreSQL. Students can turn topics, notes, PDFs and images into practice assessments, receive grades and feedback, and use the results to plan revision. Educators can generate and refine papers, review answer keys and manage classrooms.

This repository continues the project developed for **Gemini 4 Sprints — Bangalore Edition**, in the Education track. The [original hackathon submission](https://github.com/Ajitesh-004/UniTest-2.0) remains a separate project snapshot. Google Cloud Run was used for the hackathon deployment. The Docker build remains available, and this release candidate is prepared for Vercel. A hosted Vercel deployment and custom domain are pending verification.

## Features

| Students | Educators |
| --- | --- |
| Generate assessments from a topic, notes, a PDF or a supported image. Choose a subject, education level and question formats. | Generate blueprint-based papers with marks, difficulty and Bloom’s taxonomy settings. |
| Attempt randomized multiple-choice questions and write or attach answers. Receive rubric feedback and revision activities. | Regenerate or edit questions, audit papers, preview them as a student, and print the paper or answer key. |
| Track mastery and generate adaptive follow-up assessments. | Manage classrooms and review progress that enrolled students choose to share. |
| Ask the streaming AI tutor for hints and explanations. | Use server-side role, email verification and classroom ownership checks. |

## Architecture

- **App and API** — Next.js App Router, React, TypeScript, Tailwind CSS and Recharts. The service worker caches public assets. Authenticated API responses and private workspace data stay outside the service-worker cache.
- **Assessment engine** — The server-side Google Gen AI SDK generates structured assessments and feedback. Zod validates responses. The app grades supported objective answers deterministically and uses Gemini for rubric-based written grading and revision synthesis. Retries and fallback are bounded by route deadlines.
- **Persistence and authentication** — The Neon PostgreSQL adapter uses pooled connections, explicit transactions, server-auth sessions, distributed rate limits and evaluation leases. The app encrypts grading-vault payloads and binds them to the account and assessment. Local file storage is available for development and isolated tests.
- **Deployment** — [Vercel configuration](vercel.json) enables Fluid Compute. The package pins Node.js 22.x. The [Dockerfile](Dockerfile) provides a standalone Next.js build for Cloud Run using the same PostgreSQL and server-auth architecture.

## Local setup

Use Node.js 22.x (22.12 or newer within the 22.x line) and npm.

```sh
npm ci
npm run dev -- --hostname 127.0.0.1 --port 3000
```

Before starting, create `.env.local` using the placeholder names in [`.env.example`](.env.example). On PowerShell, use `npm.cmd` if script execution policy blocks `npm`. Confirm the effective database target before starting the app. Environment values already set in the shell can override values in `.env.local`. Keep all real environment files outside Git.

| Setting | Local development |
| --- | --- |
| `APP_BASE_URL` | The exact loopback origin, for example `http://localhost:3000` |
| `AUTH_PROVIDER` | `server` |
| `DB_PROVIDER` | `local` for disposable file storage or `postgres` for an isolated Neon development database |
| `DATABASE_URL` | Leave unset in local file mode. For PostgreSQL runtime, use the intended branch’s pooled, restricted login. |
| `SESSION_SECRET` | A dedicated strong value, generated and stored locally. Changing it invalidates existing sessions and sealed grading vaults in that environment. |
| `GEMINI_API_KEY` | Set locally only for approved live AI use. The regression tests use mocks. |
| `GEMINI_MODEL_PRIMARY`, `GEMINI_MODEL_REASONING`, `GEMINI_MODEL_FALLBACK` | Defaults are listed in `.env.example`. Verify availability for your Gemini project before using live AI. |
| `EMAIL_PROVIDER` | `none` for offline development. Signup is available, but verification and recovery mail require configured delivery or the isolated test fixture. |

## PostgreSQL initialization

1. Select a dedicated development branch and verify its project, branch, database and role. Keep a recovery path before authorizing writes.
2. Explicitly supply that branch’s connection as `DATABASE_URL` for `node scripts/check-schema.mjs --check`. The checker uses a read-only transaction and checks the schema contract and `001_initial_schema` marker.
3. For an approved fresh database, supply the direct administrative connection to `node scripts/apply-schema.mjs --apply`. The runner applies [migration 001](db/migrations/001_initial_schema.sql) transactionally. The app checks this marker during runtime and never automatically initializes the database.
4. Rerun the preflight and give the application its restricted pooled login. If an existing database has a missing marker or incompatible definitions, review the schema and approve a corrective procedure before applying SQL.

The [local-to-Neon migration utility](scripts/migrate-local-to-neon.mjs) is a separate administrative tool for an explicitly approved transfer. It is unnecessary for a fresh development database and is never run at application startup.

### Retired providers

This release uses server-side authentication and PostgreSQL for hosted deployments. The supported Vercel configuration uses `DB_PROVIDER=postgres` and `AUTH_PROVIDER=server`. Cloud Run uses those settings with its pooled `DATABASE_URL` and `SESSION_SECRET`. Vercel Preview continues to use `PREVIEW_DATABASE_URL` and `PREVIEW_SESSION_SECRET`.

Firebase Auth and Firestore are retired. Explicit legacy provider settings and settings that previously selected these providers implicitly fail with configuration errors. A deployment that used either provider requires a separate account or data migration review before switching. Existing PostgreSQL server-auth accounts, hashes and sessions continue to use the same records and signing format. No SQL migration or data rewrite is required for installations already using PostgreSQL and server authentication.


## Classroom authorization and sharing

Teachers can create and manage their own classrooms after verifying their email. The server checks the account role and classroom ownership. Students review a classroom code and confirm enrollment before they appear on its roster. Sharing is off by default and is managed separately for each classroom.

When a student explicitly grants consent, their teacher can see scores, titles and completion dates for assessments started for that classroom under that grant. Private practice, historical results without trusted classroom provenance, tutor conversations and account-wide mastery stay private. Withdrawal or leaving revokes teacher access on subsequent reads. A new grant or enrollment applies only to new classroom assessments. Retakes stay bound to the original assessment context.

Consent revisions and classroom assessment provenance are stored in the existing JSONB fields. No SQL migration or historical backfill is needed. Release the teacher authorization and analytics restrictions together.

### Assigned examination publication (local development)

Milestones 9.9.2–9.9.6 add publication, consent, local-only attempts,
mandatory integrity monitoring, autosave, recovery, individual retakes, isolated grading and delayed results. The server
returns a private 404 for exam APIs in production builds and on Vercel or
Cloud Run, regardless of configuration. It also returns 404 by default in development.
With an isolated loopback PostgreSQL connection and a compatible local Neon transport,
opt in for a development process with `UNITEST_LOCAL_EXAM_PUBLICATION=1`. Both the
application request and database URL must use loopback hosts. No hosted migration is
required for practice, classroom sharing, or educator paper workflows.

For an approved disposable PostgreSQL database, the migration runner accepts
`--apply --through=002_classroom_exams`. Without an explicit target it still stops at
001. Apply [publication grants](db/grant-exam-publication.sql) as the schema owner for
the restricted existing runtime role. Publication also needs the existing reads and
row-lock privileges for users, classrooms, and question papers, and read access to
the schema marker. Verify the effective role grants, including inherited grants.
To exercise student attempts, explicitly target `003_exam_attempt_foundations`
instead, then apply both the publication grants and [attempt grants](db/grant-exam-attempts.sql).
Migration 003 assumes the attempt and exam consent tables introduced in 002 are empty.
The role also needs the existing enrollment row-lock privileges. The attempt grants
allow answer writes and writer lease changes. For completion testing explicitly
target `004_exam_finalization` and also apply [completion grants](db/grant-exam-finalization.sql).
Migration 004 leaves 001–003 and all existing records intact. Its grants give the
runtime finalization, grading, release and projection permissions. Retake grants
are read only to enforce the embargo. Incident writes and retake management stay
out of scope.

Apply `005_exam_integrity` and the
[incident grants](db/grant-exam-integrity.sql) in addition to those earlier grants.
005 adds specific clipboard event types and a server-owned description. It reuses
the unique event and one-terminating-incident indexes. The runtime can read and
append incidents, with no incident update or delete privilege.

Recovery and retakes require migration 006 and the
[recovery and retake grants](db/grant-exam-recovery-retakes.sql) in addition to
002–005 and their grants. 006 adds interruption history, an attempt recovery
count and an idempotency key for retake grants. It reuses the existing attachment
and retake tables and protects attachments after finalization.

In the local paper editor, approve and save a paper, select **Assign to Classroom**,
confirm the owned classrooms and schedule, and publish. **Classrooms & Students**
shows published assignment metadata. Published content and the base schedule are
immutable. The current disclosure policy is conservative: the same source paper or
any recognized overlapping prompt shares a group. After sealing, use a separately
authored paper with distinct questions. Automatic checks cover recognized prompt
overlap. The teacher must review any paraphrased or independently copied questions.
The group cutoff is fixed when the first assignment is published.

Students open **Assigned Assessments** on the Dashboard or **My Classrooms**. After
classroom opt-in and versioned exam acknowledgement, the local attempt opens with
a deadline set by PostgreSQL. Debounced answer changes use a serialized
revision queue. Navigation flushes edits, and submission waits for the queue.
Unsaved edits and the active writer key stay in tab memory.

After 45 seconds without acknowledged contact, the attempt is interrupted.
Idle heartbeats run every 15 seconds. Saves also count as contact. Recovery ends
120 seconds after the last contact or at the original deadline, whichever comes
first. Each attempt permits two recoveries. With fresh acknowledgement and
fullscreen preflight, recovery rotates the writer lease and restores accepted
answers while the original enrollment is active. A live tab cannot be taken over.
The same tab can reconnect on its existing lease before interruption. Reload
and lease rotation restore persisted edits only. The monitor remains armed
when connectivity fails. A locally observed incident blocks recovery while the
tab delivers it, and a confirmed incident is terminal. The server cannot
establish what happened while an offline or modified client could not report.
The worker records technical interruption separately and can finalize offline attempts.

Monitored classroom examinations accept selected objective answers and typed
written responses on every platform. Camera and image uploads are disabled
because native picker interactions can trigger the same visibility or fullscreen
events as an integrity incident. Previously saved examination images remain
protected as historical evidence. Ordinary practice continues to accept supported
handwritten answers and PDF/image source material.

Teachers use **Manage retakes** on an owned published assignment. The panel
uses the latest eligible graded attempt as the headline score.
**Grant Retake** defaults to one attempt and two hours from issuance, subject
to the assignment's 48-hour extension and the paper group's cap. Starts
consume grants under the disclosure lock. Eligible students see **Retake Available**
and start a new attempt with the immutable paper and same integrity policy.
Consent changes invalidate unused permissions issued under earlier consent.
Earlier receipts and individual grades are preserved. Only released evidence
updates the assignment learning projection. The latest released attempt
replaces older released examination revision evidence in the same assignment. The exam projection has no practice mastery, adaptive generation, or tutor consumer.
At expiry, writes stop immediately. Requests reconcile the signed-in student's
due attempt; the worker reconciles offline attempts in batches. The server records
the actual finalization time as the submission time, so a late worker starts the
15-minute waiting period later. Release also waits for the last affected published
window, any active or authorized attempts in the same paper group, and a committed grade.
Students can open a receipt later from the dashboard. The result endpoint seals the
paper group before returning answers, and the export uses that same gate.

For isolated local development only, set a process-only
`UNITEST_LOCAL_EXAM_WORKER_SECRET` of at least 32 characters and manually POST
with that bearer credential to `/api/exams/internal/reconcile`, `/api/exams/internal/grade`,
or `/api/exams/internal/project`. These endpoints use the same loopback-only gate.
Each grading call claims at most one job, with at most two outstanding leases.
Retries are bounded, and a lease fence prevents stale results from committing.
A crash after a provider response may repeat that grading call. Use mocked Gemini
for subjective work in verification. There is no configured scheduler: elapsed
deadlines are enforced immediately, but offline finalization and grading advance
when the worker is invoked. Released revision evidence is stored by student and
assignment; later released attempts replace older evidence instead of double-counting.
Exam evidence is isolated from practice mastery, adaptive generation and tutor context.

#### Teacher examination oversight (local only)

In **Educator → Classrooms & Student Performance → Examinations**, use the assignment filters and open an assignment. The overview includes lifecycle actions, consent-authorized analytics and retake management. Open a submission to review eligible attempts, persisted timeline events, finalized grades, handwritten answers and the append-only incident review history. A browser event records what was observed. A teacher review records a separate classification and leaves the evidence, grade and student release decision intact. Student-generated shared practice has a separate **View shared practice history** control on the classroom roster.

Use `--through=007_teacher_exam_oversight` for an isolated PostgreSQL fixture and apply [teacher oversight grants](db/grant-teacher-exam-oversight.sql) in addition to grants for 002–006. Migration 007 adds two audit tables and supporting indexes. It requires no data backfill. The runtime role can read and append audit rows. It cannot change or delete them. Hosted gates remain closed.

Examination records and exports require a verified teacher who owns the assignment and target classroom. Student data also requires active enrollment, its original instance, the same current classroom sharing grant and the original current examination consent. Protected reads are rechecked in the transaction. Regrant and reenrollment do not restore earlier access. Early closure stops new starts and revokes outstanding grants. Existing deadlines and the published embargo remain in force. Cancellation is available before the first attempt, and archival keeps eligible history.

Participation and completion rates divide distinct participants with at least one eligible start or submission by the consent-authorized cohort. Mutually exclusive status totals use each student's latest eligible attempt. Headline scores use the latest eligible graded attempt per student. Question percentages divide earned marks by available marks over those attempts. Timing uses the latest normal submission per contributing student. Analytics require at least five authorized participants and suppress performance and event metrics with fewer than five contributors. Aggregate reports cap at 500 participants and 3,000 attempts. CSV exports contain up to 100 records per page, use private no-store headers and escape spreadsheet formulas. Submission and attempt tables page independently of assignment search.

The [teacher browser regression script](scripts/verify-teacher-exams-browser.cjs) uses synthetic API responses for browser interactions and checks unmocked private 404s separately. Run it with the credential-free production build serving `127.0.0.1:3417`. Set `UNITEST_PLAYWRIGHT_MODULE` to the local Playwright Core module and `UNITEST_CHROME_PATH` to the Chrome executable if it is outside its default Windows location, then run `node scripts/verify-teacher-exams-browser.cjs`. The embedded PostgreSQL tests exercise the authorization and SQL independently.

#### PostgreSQL concurrency fixtures and grading recovery

Run `node scripts/test-exam-postgres.mjs --disposable` with Docker running and the approved official `postgres:17-alpine` image already present. The runner creates a new loopback-only container, separate databases and temporary credentials. It drives the actual Neon adapter through a test-only WebSocket bridge, uses synthetic fixtures, and removes the verified container when finished. Add `--full` to run all test files. `UNITEST_PGLITE_MODULE` can also point to a local PGlite module for the embedded tests. The fixture transport is separate from runtime deployment configuration.

Use `--through=008_exam_grading_recovery` and apply the [grading recovery grant](db/grant-exam-grading-recovery.sql) only in an approved migration environment. The authenticated teacher retry endpoint records a reason, requester, idempotency key and server timestamp. Teachers can request up to two additional automatic grading cycles from the attempt details. Exhausted attempts require authorized operator review. Malformed released projections are flagged for review while valid jobs continue.

A student may use or reserve at most three teacher-granted retake opportunities per assignment. Used opportunities remain counted after consent replacement or reenrollment. Expired and revoked unused opportunities stop reserving capacity. Recovery preserves the original attempt deadline.

Run `node scripts/test-exam-postgres.mjs --disposable --browser` with local Chrome and Playwright Core to start the real development app against an isolated database. Set `UNITEST_PLAYWRIGHT_MODULE` to the installed Playwright Core module and `UNITEST_CHROME_PATH` to the Chrome executable if they are outside the runner's local cache and default Windows Chrome location. The helper uses a process-only provider preload, a loopback provider server, and a fixture clock owned by the disposable database administrator. The browser sends real authentication and exam requests. The administrator clock and provider controls are outside the application's route tree.

Set `UNITEST_BROWSER_FOCUS` to `closure-all` for the remaining examination, Tutor, and practice checks, or to `closure`, `closure-retake-timing`, `closure-privacy`, `tutor-timing`, or `practice` for a single area. The Tutor timing mode records the first browser request before the endpoint has compiled and the next request on the same application process. The native integrity checks record Chromium's trusted event flag and check the reason committed by the server. A `BLOCKED` result means the browser did not supply the evidence needed to verify that case. Set `UNITEST_BROWSER_HEADED=1` when testing a visible Chromium window.

For a short browser-to-database regression use `closure-smoke`. See the [examination performance and infrastructure review](docs/examination-performance.md) for the progressive API benchmark, operator retry limits, the dedicated local worker database configuration, and hosted activation requirements.

#### Examination operations and retention proposal

Teachers with current consent can request two audited grading retry cycles from the attempt details. If both cycles are exhausted, the proposed operator workflow is a narrowly authorized request through an exam operator role, with a case reference, independent approval, a bounded requeue, and an append-only audit entry. Operators would rerun validation on the finalized evidence and retain the mandatory result embargo. Approval and implementation remain open.

Workspace clearing removes personal practice and learning records and editable papers. Formal examination snapshots, answers, results, attachments, incident evidence, and classroom and assignment consent survive a workspace clear. Students can open examination history and manage sharing separately. A revocation governs future access. Teachers may already have received or downloaded data.

Disclose retention by record category at enrollment and examination consent. The proposed defaults, approval requirements, and protected Preview sequence are documented in [Examination release readiness](docs/examination-release-readiness.md).

The proposed deletion job would check the release timestamp, outstanding reviews and active holds in the same transaction that removes eligible evidence. It would run with a separate retention role and write a case ID, record class, action and timestamp to an audit record without copying deleted evidence. The normal application role would retain finalized attachment protections. The retention design needs approval for that narrowly scoped access and for how anonymization applies to backups and formal records.

Teachers may see eligible finalized material during an embargo and must keep it confidential. Matching published lineage and normalized exact question text helps protect reuse. Paraphrased or independently recreated papers and external redistribution remain outside reliable automated detection. Aggregation thresholds limit small-group disclosure. Overlapping filters, exact extrema, and narrow score buckets may still reveal contributors. CSV pages recheck current consent and live changes can alter later pages.

## Integrity and device compatibility

**Enter Fullscreen & Start Exam** requests fullscreen directly from a user gesture.
The browser must confirm fullscreen on the exam document and expose Page Visibility.
The server receives an untrusted capability assertion along with the session,
enrollment and versioned consent. An armed attempt terminates after the first
observed fullscreen exit, hidden document, or in-exam copy, cut or paste. Events
that arrive together produce one terminating incident. Focus loss, Print Screen,
context menus, network interruption and layout changes alone do not terminate.
The app blocks the exam context menu and scoped print shortcut where supported
and hides exam content from printing. Clipboard content is never collected.

Desktop, Android, tablets and installed PWAs must pass the same runtime checks in
their actual browser context. A standalone PWA display mode does not establish
element fullscreen. iPhone WebKit combinations without element fullscreen are
blocked. The Visibility API alone detects a document becoming hidden but cannot
enforce fullscreen or distinguish a call, app switch, minimization or some system
overlays. A reduced-capability policy needs separate approval. Physical testing
qualified desktop Chrome and Android Chrome for the reported scenarios and
confirmed sign-out in the installed Android PWA. See [the physical test record](docs/examination-release-readiness.md#physical-qualification)
for the limits of those results. Mobile viewport or orientation changes by themselves
have no enforcement action.

The browser locks the interface immediately, retries a failed incident report
with the same ID, and checks for a receipt. An offline or shut-down browser
cannot guarantee delivery. The database still enforces deadlines and deduplicates
finalization. Before the cutoff, the first committed terminal transition under
the attempt lock wins. At or after the cutoff, expiry takes precedence. A stale
final answer delta cannot overwrite a durable answer or prevent an otherwise
valid integrity termination. Later requests from the student read the original
receipt without changing the recorded reason. Client observations do not prove intent.
Browsers and PWAs cannot
reliably detect or prevent OS screenshots, recording, external photography or
capture by modified clients. Milestone 12 can evaluate native Android
[`FLAG_SECURE`](https://developer.android.com/security/fraud-prevention/activities).
See the [Fullscreen API](https://developer.mozilla.org/en-US/docs/Web/API/Element/requestFullscreen),
[Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)
and [WebKit iPhone fullscreen issue](https://bugs.webkit.org/show_bug.cgi?id=206854).

The optional embedded PostgreSQL tests use a local installation of
`@electric-sql/pglite` outside tracked project dependencies. Set
`UNITEST_PGLITE_MODULE` to its absolute package directory and run
`npm test -- src/__tests__/exam-publication.test.ts src/__tests__/student-exam-attempts.test.ts`. The suites create fresh
in-memory databases and never uses a database URL. The later worker design needs an
approved scheduler for timely unattended finalization. Vercel Hobby's daily,
Production-only cron cannot provide that for protected Preview.

## Testing and development status

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Run automated tests with mocked services and without a hosted database URL. The two PostgreSQL wire tests require a verified disposable loopback database and suitable transport. Never point them at a hosted or persistent branch.

The release-candidate baseline includes 203 automated tests passed, two skipped wire tests, a credential-free Node.js 22 production build with 48 routes, and hosted verification of the restricted development role. Hosted synthetic data was cleaned up. Independent recovery of a permanently committed evaluation remains a follow-up. Hosted Vercel behavior and installed PWA behavior still need verification.

## Vercel preparation

Use the Next.js preset, Node.js 22.x and Fluid Compute. AI routes are configured for 75–150 seconds. The app caps Vercel source files at 3,145,728 bytes, individual handwriting images at 2,097,152 bytes, and serialized requests at 4,350,000 bytes.

| Setting | Protected Preview | Future Production |
| --- | --- | --- |
| `APP_BASE_URL` | Exact HTTPS branch or deployment origin | Exact approved HTTPS origin |
| `DB_PROVIDER`, `AUTH_PROVIDER` | `postgres`, `server` | `postgres`, `server` |
| Database URL | `PREVIEW_DATABASE_URL` for the isolated release-testing branch | `DATABASE_URL` for the separately verified Production branch |
| Signing secret | Dedicated `PREVIEW_SESSION_SECRET` | Separate `SESSION_SECRET` |
| Gemini and email | Scope settings to Preview. Start with email disabled. | Configure only after the intended use and access controls are approved. |

Keep the first functional deployment behind verified access controls. A public GitHub repository does not determine website access. Vercel Hobby is for personal, non-commercial use. Standard Protection can gate Preview URLs while leaving the Production domain public. A new project’s first CLI deployment is Production even when `--prod` is omitted. Use a credential-free placeholder if needed to establish the project before deploying the application to a protected Preview. Verify anonymous denial on pages and APIs before enabling any services. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Deployment Protection](https://vercel.com/docs/deployment-protection) · [First deployment](https://vercel.com/docs/cli/deploy#prod)

Before enabling a protected Preview, preflight the intended Neon branch, verify environment isolation, and confirm that the active model and email configuration match the approved use. Retain the last compatible deployment and settings. On regression, restrict access and roll back the deployment. Any database recovery requires a separate decision.

## Security, privacy and licensing

- The app checks resource ownership and verified roles, uses CSRF origin validation and security headers, and keeps private APIs out of caches. Tutor rendering restricts raw HTML and remote images. Zod 4.6.7 addresses [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
- The tutor’s Markdown plugins resolve KaTeX `0.16.47` through `^0.16.0`. KaTeX `0.18.2` fixes a trust bypass that requires prior prototype pollution or influence over the renderer options prototype. The tutor sets `trust: false`, skips raw HTML, filters URLs, and prevents automatic remote-image loads. The nested finding remains open until the plugins support a patched KaTeX release or a renderer change is approved. [KaTeX advisory](https://github.com/KaTeX/KaTeX/security/advisories/GHSA-238p-pmpm-9mq7)
- Milestone 9.8.4.D is deferred until a compatible upstream patch is available. The documented low-severity KaTeX risk is accepted for protected Preview testing. Milestone 9.8.4.E is complete.
- Source files, prompts, answers and derived learning records can contain sensitive information. Keep unpaid Gemini use limited to eligible adult developer testing with synthetic content. Public educational use requires review of provider terms, age restrictions, privacy disclosures, student-data handling and hosted security. [Gemini API terms](https://ai.google.dev/gemini-api/terms)
- Permission under the Gemini 4 Sprints licensing and source-sharing requirements has been obtained. Public repository visibility does not grant an open-source license. Third-party components remain subject to their own terms.
