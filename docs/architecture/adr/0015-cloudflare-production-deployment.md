# ADR-0015 · Deploy Production after GitHub Quality

- **Status** — Accepted
- **Decision revision and date** — v1, 10 December 2026
- **Owner approval** — “For the approval of that architecture, I think you have my approval to do that. Go ahead and approve it.” This approves the production deployment design presented as ADR-0015 v1. [Owner approval](thread://01a0759e-8802-7f90-b5dd-0bff98fee723?hostId=local)

## Context

Merging to `main` runs the full JPScents Quality workflow. The Production Worker has no Cloudflare build trigger. PR #8 required a separate promotion even after its merge and passing checks. An ordinary Worker upload also omitted the dashboard-managed payment settings until they were preserved from the active release. [PR #8](https://github.com/JPScents/JPScents/pull/8) · [Quality run on main](https://github.com/JPScents/JPScents/actions/runs/48500235931)

## Decision

- Add a production deploy job to the existing Quality workflow. Run it only for a push to `main` after the Quality job succeeds, including PostgreSQL acceptance and browser tests. Build that exact commit. Serialize promotions and skip superseded commits.
- Restrict the `cloudflare-production` GitHub environment to `main`. Give only the deployment step a Cloudflare credential scoped to `jpscents-production`. Store application and Paystack secrets in Cloudflare, as they are today.
- Upload an inactive Worker version. Preserve its active production bindings and check them before promotion. Keep the existing script routes and cron schedule. Verify live storefront, checkout, and Admin sign-in after promotion and retain the prior Worker version for rollback.
- Changes to the production database schema or Worker routes and schedules follow the existing release procedure. The automatic job reports when those changes require a manual release.

## Alternatives and trade-offs

A Cloudflare build triggered by a push could start independently of the GitHub Quality result. Continuing to promote every release manually preserves the current access boundary but adds a handoff even for checkout UI fixes. A job that depends on Quality uses the existing check and isolates the credential to the job eligible to deploy.

## Scope and verification

[ADR-0004](0004-merge-and-release-verification.md), [ADR-0014](0014-cloudflare-dev-deployment.md), VER-01–03, and GOV-01 apply. Verify a successful `main` run deploys only its tested SHA and preserves Production bindings and routes. Verify a pull-request run, a failed Quality job, and a superseded run do not promote. A schema or trigger change must follow the documented release path.

Approval covers the production workflow, its GitHub environment, and the Worker-scoped credential. The manual deployment of PR #8 was recorded separately. Automatic deployment remains pending until a successful run promotes the checked commit.
