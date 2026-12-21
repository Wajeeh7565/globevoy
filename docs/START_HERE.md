# Start here

Start from `origin/main`. For a frontend handoff read [the Job 291 integration notes](releases/PRODUCTION.md) first.

```sh
git fetch origin --tags
git switch -c feature/short-task-name origin/main
npm run test:repo
```

## Where things belong

| Location | Purpose |
| --- | --- |
| `backend/lambda.js` | Existing Lambda entry point |
| `backend/staging-lambda*.js` | Staging entry points and ordered overlays |
| `backend/server.js` | HTTP server entry point |
| `backend/services/` | Organized accounts, booking, cities, domain, providers, and shared services |
| `backend/services/domain/tours/` | Generated tours, date controls and fallback logic |
| `backend/services/domain/recommendations/` | Recommendations, quality and mixed results |
| `backend/validation/` | Backend validators, invoked by the grouped runner and CI |
| `backend/data/` | Versioned runtime inputs, fixtures, and review data; inspect consumers before moving |
| `frontend/` | Source folders, favicon and directory guide; website URLs remain stable |
| `frontend/pages/` | All active classic HTML, including the three still-linked legacy screens |
| `archive/frontend/design-pages/` | Byte-preserved reference screens, never published |
| `ops/frontend/page-layout.json` | Promotion/archive inventory and compatibility URL mapping |
| `frontend/runtime/`, `scripts/`, `styles/` | Classic configuration/API client, behavior, and CSS |
| `frontend/validation/` | Validators, browser fixtures, release metadata and release checks |
| `ops/frontend/validation/`, `ops/frontend/smoke/` | PowerShell validation and deployment smoke tools |
| `.cache/validation/frontend/` | Fresh local validation output; ignored by Git |
| `web/` | Next.js/React application exported under `/react` |
| `tests/` | Shared test collections, currently performance and legacy frontend tests |
| `scripts/` | Repository-wide developer commands |
| `ops/` | Operator and provider evaluation tools; inspect before running |
| `docs/` | Feature and architecture documentation; use [the index](README.md) |
| `archive/`, `backend/archive/` | Historical evidence and scripts, not current runtime code |
| `.github/workflows/` | Validation automation |
| `amplify.yml` | Composite frontend build definition |

## Check your change

For the local backend container, see [LOCAL_DOCKER.md](LOCAL_DOCKER.md).

Node.js 22 or newer is required; the unified CI uses Node.js 24.

```sh
npm run test:repo
npm run test:backend
npm run test:frontend
npm run test:account
npm run test:providers
npm run test:performance
npm run test:syntax
```

`npm test` includes repo, backend, frontend, performance and syntax groups. It
stops at the first failed group; it does not include account, providers or web.
For React checks, install the existing pinned dependencies first:

```sh
npm ci --prefix web --no-audit --no-fund
npm run test:web
npm run typecheck:web
npm run build:web
```

Run `npm run test:release` and `npm run test:browser` for customer journey changes. See [the release checks](releases/PRODUCTION.md) for browser dependencies and private inputs.
