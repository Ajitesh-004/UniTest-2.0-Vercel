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
| Ask the streaming AI tutor for hints and explanations. | Use server-side educator verification and classroom ownership checks. |

## Architecture

- **App and API** — Next.js App Router, React, TypeScript, Tailwind CSS and Recharts. The service worker caches public assets. Authenticated API responses and private workspace data stay outside the service-worker cache.
- **Assessment engine** — The server-side Google Gen AI SDK generates structured assessments and feedback. Zod validates responses. The app grades supported objective answers deterministically and uses Gemini for rubric-based written grading and revision synthesis. Retries and fallback are bounded by route deadlines.
- **Persistence and authentication** — The Neon PostgreSQL adapter uses pooled connections, explicit transactions, server-auth sessions, distributed rate limits and evaluation leases. The app encrypts grading-vault payloads and binds them to the account and assessment. Local file storage and Firebase/Firestore are optional configurations.
- **Deployment** — [Vercel configuration](vercel.json) enables Fluid Compute. The package pins Node.js 22.x. The [Dockerfile](Dockerfile) provides a separate standalone Next.js build.

## Local setup

Use Node.js 22.x and npm.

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
| `TEACHER_APPROVAL_CODE` | Optional environment-specific educator approval code. Keep it private. |

## PostgreSQL initialization

1. Select a dedicated development branch and verify its project, branch, database and role. Keep a recovery path before authorizing writes.
2. Explicitly supply that branch’s connection as `DATABASE_URL` for `node scripts/check-schema.mjs --check`. The checker uses a read-only transaction and checks the schema contract and `001_initial_schema` marker.
3. For an approved fresh database, supply the direct administrative connection to `node scripts/apply-schema.mjs --apply`. The runner applies [migration 001](db/migrations/001_initial_schema.sql) transactionally. The app checks this marker during runtime and never automatically initializes the database.
4. Rerun the preflight and give the application its restricted pooled login. If an existing database has a missing marker or incompatible definitions, review the schema and approve a corrective procedure before applying SQL.

The [local-to-Neon migration utility](scripts/migrate-local-to-neon.mjs) is a separate administrative tool for an explicitly approved transfer. It is unnecessary for a fresh development database and is never run at application startup.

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
| Gemini, educator approval, and email | Scope settings to Preview. Start with email disabled. | Configure only after the intended use and access controls are approved. |

Keep the first functional deployment behind verified access controls. A public GitHub repository does not determine website access. Vercel Hobby is for personal, non-commercial use. Standard Protection can gate Preview URLs while leaving the Production domain public. A new project’s first CLI deployment is Production even when `--prod` is omitted. Use a credential-free placeholder if needed to establish the project before deploying the application to a protected Preview. Verify anonymous denial on pages and APIs before enabling any services. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Deployment Protection](https://vercel.com/docs/deployment-protection) · [First deployment](https://vercel.com/docs/cli/deploy#prod)

Before enabling a protected Preview, preflight the intended Neon branch, verify environment isolation, and confirm that the active model and email configuration match the approved use. Retain the last compatible deployment and settings. On regression, restrict access and roll back the deployment. Any database recovery requires a separate decision.

## Security, privacy and licensing

- The app checks resource ownership and verified roles, uses CSRF origin validation and security headers, and keeps private APIs out of caches. Tutor rendering restricts raw HTML and remote images. Zod 4.6.7 addresses [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). The optional Firebase/Firestore chains and the tutor’s nested KaTeX dependency still have documented findings. Do not enable the optional Firebase modes for the initial Neon/server-auth rollout.
- Source files, prompts, answers and derived learning records can contain sensitive information. Keep unpaid Gemini use limited to eligible adult developer testing with synthetic content. Public educational use requires review of provider terms, age restrictions, privacy disclosures, student-data handling and hosted security. [Gemini API terms](https://ai.google.dev/gemini-api/terms)
- Permission under the Gemini 4 Sprints licensing and source-sharing requirements has been obtained. Public repository visibility does not grant an open-source license. Third-party components remain subject to their own terms.
