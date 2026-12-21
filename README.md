# GlobeVoy

GlobeVoy pairs a classic travel search and booking interface with account pages and an Ohio Lambda API. Start with [the developer guide](docs/START_HERE.md) and [current baseline](CURRENT_BASELINE.md).

Use `main` for new work. The [release guide](docs/releases/PRODUCTION.md) explains how to verify the source against production, prepare a frontend patch from a website mirror and roll back. GitHub validation does not publish the site.

| Directory | Responsibility |
| --- | --- |
| frontend | Classic HTML, styles, scripts, runtime templates and images |
| web | React account experience, exported under /react |
| backend | Lambda entry points, V55 recommendations, accounts, booking, pricing and runtime data |
| tests and scripts | Offline regression suites and runners |
| ops | Packaging, release verification and operator tools |
| docs | [Documentation index](docs/README.md) and [branch policy](docs/BRANCHES.md) |
| archive | Historical reports, experiments and superseded baselines |

Use Node 24 and Python 3.11 for the reference build. Run `npm run test:repo` and `npm test` before submitting a change. Keep supplier credentials, deployment inputs, account configuration and user information out of Git.
