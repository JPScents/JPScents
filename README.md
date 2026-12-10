# JPScents

JPScents is a perfume-ordering application for [jpscents.shop](https://jpscents.shop). When online checkout is enabled, guests see state-based delivery charges and the full NGN total before paying on Paystack. The originating browser can recover private order status while JPScents verifies the charge. WhatsApp is available for support.

The protected Admin manages the catalogue, customers, delivery rates and orders. Enrolled orders require verified payment before fulfilment and use guarded inventory release on expiry or verified refunded cancellation. Existing manual orders retain their original amounts and controls.

## Technology

- Next.js App Router, React and TypeScript
- Tailwind CSS and shadcn/ui foundations
- Motion for interface transitions
- Prisma for schema declarations, migrations and database access
- Supabase for PostgreSQL, passwordless Admin authentication and private product-image storage
- Cloudflare Workers for storefront and Admin hosting

## Application routes

Public:

- `/` — homepage
- `/perfumes` — perfume catalogue
- `/perfumes/[slug]` — perfume detail
- `/help-me-choose` — deterministic scent recommendations
- `/cart` — full cart
- `/checkout` — guest details, delivery quote and payment consent
- `/checkout/confirm` — private saved order and payment status

Admin:

- `/admin/login` — trusted-admin Magic Link sign-in
- `/admin` — operational overview
- `/admin/perfumes`, `/admin/perfumes/new`, `/admin/perfumes/[id]`
- `/admin/customers`, `/admin/customers/new`, `/admin/customers/[id]`
- `/admin/orders`, `/admin/orders/[reference]`, `/admin/orders/delivery-rates`

The application supports an empty production database. Public and Admin pages show deliberate empty states until real catalogue and order data exists.

## Project structure

- `src/app` — public and protected route composition
- `src/components` — shared UI, public and Admin components
- `src/features/catalogue` — perfumes, variants, merchandising and recommendations
- `src/features/cart` — cart state hook, browser persistence, preview, items and checkout summary; its server action resolves published variants through catalogue’s public API
- `src/features/customers` — customer persistence and Admin operations
- `src/features/orders` — checkout, order creation, status history and cancellation
- `src/config` — typed, non-secret application configuration
- `src/lib` — shared infrastructure utilities
- `prisma` — schema, forward-only migrations and optional demo seed
- `supabase` — reproducible local Supabase configuration and Auth template
- `.agents/skills` — focused repository workflows and structural rules

Cart page composition lives in `src/app/(public)/cart/_components`; the checkout route owns its cart-to-orders integration in `_components`. Feature layers follow actual responsibilities: frontend features do not need services or repositories just for symmetry.

Orders exposes interactive components through `client.ts`, protected Admin reads and confirmation access through `server.ts`, and shared row types through `index.ts`. Its checkout hook owns form updates and submission retries; the order repository owns atomic order/stock/customer operations, while the service resolves image URLs outside transactions and maps responses. Database operations live in the order repository, public/Admin transformations stay in pure mappers, and shared confirmation-cookie access stays server-only.

## Local setup

Requirements: Node.js 24, npm, Docker and the Supabase CLI.

```bash
npm ci
cp .env.example .env.local
npm run setup:local
npm run env:check
npm run admin:provision
npm run dev
```

Fill `.env.local` with the local keys reported by Supabase before provisioning the Admin. Local sign-in emails are captured at `http://127.0.0.1:56324` rather than delivered externally.

The local example selects the manual checkout flow. The disposable browser suite selects Paystack Test with a controlled transport. The normal setup creates a migrated but empty database. Demo products are always explicit:

```bash
npm run setup:local:demo
# or, without resetting existing local data
npm run db:seed:demo
```

Application startup and deployment never seed data automatically.

## Environment variables

Use `.env.example` for local development and `.env.production.example` for a private operator production file. Never commit real credentials.

| Variable                               | Purpose                                                                    | Configure in Vercel |
| -------------------------------------- | -------------------------------------------------------------------------- | ------------------- |
| `DATABASE_URL`                         | Application connection; use the Supavisor transaction pooler in production | Yes                 |
| `DIRECT_URL`                           | Direct or session-pooler connection used only for migrations               | No                  |
| `NEXT_PUBLIC_SITE_URL`                 | Canonical origin; production is `https://jpscents.shop`                    | Yes                 |
| `NEXT_PUBLIC_SUPABASE_URL`             | Supabase project URL                                                       | Yes                 |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser-safe Supabase key                                                  | Yes                 |
| `SUPABASE_SECRET_KEY`                  | Operator-only Admin provisioning credential                                | No                  |
| `JP_SCENTS_ADMIN_EMAIL`                | Primary trusted Admin email                                                | Yes                 |
| `JP_SCENTS_SECONDARY_ADMIN_EMAIL`      | Optional temporary trusted Admin email                                     | When used           |
| `JP_SCENTS_WHATSAPP_NUMBER`            | International digits-only business number                                  | Yes                 |

### Online checkout settings

Apply the forward migration before deploying code that reads the new tables. Configure Test and Live against separate databases, merchant keys, webhook secrets and approved callback origins. Keep each mode paused until the hosted evidence in [ADR-0013](docs/architecture/adr/0013-self-serve-guest-checkout.md) and the [verification contract](docs/engineering/VERIFICATION_CONTRACT.md#enrolled-online-checkout) is complete. A current browser on a secure origin serializes pre-checkout cookie establishment across tabs using Web Locks.

| Setting                                                   | Purpose                                                                                                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JP_CHECKOUT_MODE`                                        | Select `test` or `live` in the intended environment. The explicit `manual` setting keeps the legacy storefront flow available for local compatibility checks. Missing or incomplete settings pause online enrolment.           |
| `PAYSTACK_{TEST,LIVE}_SECRET_KEY`                         | Server-only key for the bound merchant mode. Keep the relevant key available to reconcile attempts after pause.                                                                                                                |
| `PAYSTACK_{TEST,LIVE}_CALLBACK_ORIGIN`                    | Exact HTTPS origin of that environment. The app sends Paystack the `/checkout/confirm/return` URL. Loopback HTTP is accepted for local Test fixtures.                                                                          |
| `PAYSTACK_{TEST,LIVE}_WEBHOOK_SCHEME`                     | Set `timestamped` when Paystack sends the current `Paystack-Signature` header. Select `legacy` only for the verified deprecated scheme.                                                                                        |
| `PAYSTACK_{TEST,LIVE}_WEBHOOK_SECRET`                     | Server-only Paystack signing secret for the timestamped scheme. The optional corresponding `PREVIOUS_WEBHOOK_SECRET` supports key rotation.                                                                                    |
| `PAYSTACK_{TEST,LIVE}_MIN_AMOUNT_KOBO`, `MAX_AMOUNT_KOBO` | Verified merchant amount limits, in whole kobo.                                                                                                                                                                                |
| `PAYSTACK_{TEST,LIVE}_PAYABLE_SECONDS`, `GRACE_SECONDS`   | Proven latest payable duration from hosted initialization and subsequent verification grace. Include any late completion of Card or Pay with Bank authorization. The app allows one minute to initialize before those windows. |
| `PAYSTACK_{TEST,LIVE}_VERIFIED_UNPAID_CLOSURE_STATUS`     | Leave unset until Paystack confirms that `failed` or `abandoned` at or after the cutoff rules out payable or in-flight funds for both methods in that mode.                                                                    |
| `PAYSTACK_{TEST,LIVE}_CAPTURE_CLOSES_SESSION`             | Requires equivalent closure evidence after a capture.                                                                                                                                                                          |
| `PAYSTACK_{TEST,LIVE}_CHECKOUT_ENABLED`                   | Enable new sessions only after the operator verifies mode, rates, eligibility, timing, closure, webhook and schedule. Set it to `false` to pause new sessions while issued sessions can still settle.                          |
| `CRON_SECRET`                                             | Server-only bearer credential for the existing host to call the sweep.                                                                                                                                                         |

Earlier `UNPAID_CLOSURE_STATUS` values may describe retryable declines. Set the verified status only after getting closure evidence for the issued sessions.

After separate authorization, point Paystack Test at `/api/paystack/webhook` on the approved Dev deployment. Before opening production checkout, prove that Card and Pay with Bank can be verified with the buyer’s tab closed and cannot accept payment once stock is released. Complete the last-minute transfer test before adding Bank Transfer.

Set a separate `CRON_SECRET` on each Worker before deployment. The Cloudflare trigger calls the protected `GET /api/cron/payments` route internally every 15 minutes, including while checkout is manual or paused. Each run verifies up to six due attempts within the Workers Free subrequest limit. Verify the trigger and a saved sweep completion on each environment before enabling Live checkout. Check that each database has one active scheduler. [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests)

A Paystack session timeout of `0` turns off the checkout timer. In each mode, verify a finite latest payment time and definite closure for published Card and Pay with Bank links before opening checkout. Test unused links and in-progress card or bank authorization. [Paystack session timeout](https://paystack.com/docs/api/integration/#update-timeout)

The deployment operator checks the last saved sweep completion and the oldest unresolved attempt. Payments staff triage unresolved orders after 24 hours. Signed late notices can still queue verification. For recovery after issued payments, pause new sessions and keep verification, expiry and release guards operating while outstanding funds and orders are resolved. Rehearse the previous app against the expanded schema before enrolment.

## Database and Supabase

Prisma is the only application-schema migration authority. Existing migrations are immutable; schema changes require a new forward migration.

Common local commands:

```bash
npm run supabase:start
npm run supabase:status
npm run supabase:reset
npm run supabase:reset:demo
npm run db:migrate:status
npm run db:migrate:deploy
```

For the hosted Dev database, set `DIRECT_URL` in your private, ignored `.env.dev.local` using the JPScents Dev session pooler URL. Run the seed or reset command from the repo root.

```bash
APP_ENV_FILE=.env.dev.local npm run db:seed:dev
APP_ENV_FILE=.env.dev.local npm run db:reset:dev
```

Seed adds the sample perfumes and a Lagos delivery rate. Reset clears Dev products, rates and test orders, then reloads the sample data. Both commands check that the connection targets JPScents Dev.

For production, create an ignored `.env.production.local`, verify the selected database, and apply committed migrations deliberately:

```bash
APP_ENV_FILE=.env.production.local npm run env:check:production
APP_ENV_FILE=.env.production.local npm run db:migrate:status
APP_ENV_FILE=.env.production.local npm run db:migrate:deploy
APP_ENV_FILE=.env.production.local npm run admin:provision
```

Never run database reset, `prisma migrate dev`, or the demo seed against production.

Production Supabase must have:

- Public signup disabled and email sign-in enabled
- Exact Site URL `https://jpscents.shop`
- Exact redirect `https://jpscents.shop/auth/confirm`
- The checked-in `supabase/templates/magic_link.html` template
- Client-owned production SMTP with link tracking disabled
- The private `perfume-images` Storage bucket and policies installed by the Prisma migration history
- Trusted Admin users provisioned with server-controlled `app_metadata.role=admin`

## Cloudflare Workers deployment

The [Dev Worker](https://jpscents-dev-preview.jpscents23.workers.dev) uses Dev Supabase. A push to `codex/cloudflare-build` runs the [Cloudflare Dev workflow](.github/workflows/cloudflare-dev.yml), which builds and deploys the Worker and tags it with the commit SHA. The `cloudflare-dev` GitHub environment allows only that branch. Store `CLOUDFLARE_DEV_API_TOKEN` in that environment and grant it the Individual Workers Editor role for `jpscents-dev-preview`. [Decision record](docs/architecture/adr/0014-cloudflare-dev-deployment.md)

| Step       | Command                                                              |
| ---------- | -------------------------------------------------------------------- |
| Build      | `npm ci && npm run build:cloudflare -- --mode development`           |
| Deploy Dev | `npm exec -- cf deploy --prebuilt --mode development --no-provision` |

Keep the database connection, Supabase publishable key, Admin addresses, and WhatsApp number in each Worker's Variables and Secrets. The environment-specific Worker targets supply the site and Supabase URLs. Leave `DIRECT_URL` and `SUPABASE_SECRET_KEY` in the operator environment.

The Production deploy job runs after Quality succeeds for a push to `main`. Restrict the `cloudflare-production` GitHub environment to the `main` branch and give `CLOUDFLARE_PRODUCTION_API_TOKEN` the Individual Workers Editor role scoped to `jpscents-production`. The job preserves live settings and records the previous version for rollback. Use the manual procedure below when database or Worker configuration changes need a coordinated release. Confirm the first automatic deployment on the live Worker before relying on this path. [ADR-0015](docs/architecture/adr/0015-cloudflare-production-deployment.md)

For a manual Production release, record the active Worker version and triggers for rollback. Build the checked `main` revision with `npm ci && npm run build:cloudflare -- --mode production`. Upload an inactive version with `npm exec -- cf workers versions create --prebuilt --mode production --tag "$(git rev-parse HEAD)"`. Automatic deployments use that full commit tag to compare releases. Verify that the staged Worker retains the active bindings, including payment settings managed in Cloudflare. Apply any required migrations and complete the release checks before promotion.

With the Paystack Live timeout verified for the offered channels, set `PAYSTACK_LIVE_VERIFIED_UNPAID_CLOSURE_STATUS=failed,abandoned`. The app uses those results only for a server verification started after the saved payment cutoff.

After promotion, apply the triggers from that build with `npm exec -- cf workers triggers deploy --prebuilt --mode production`. Verify both storefront routes, Admin sign-in, and one completed Production sweep. [Deploy triggers](https://developers.cloudflare.com/cf/projects/#deploy-triggers)

If rolling back to a version without the scheduled handler, pause new online payments and reconcile issued attempts first. Restore the recorded trigger settings before promoting the rollback version.

## Vercel rollback deployment

1. Apply production Prisma migrations before deploying code that depends on them.
2. Import the repository into the client-owned Vercel project.
3. Use Vercel's standard Next.js settings and `npm run build`.
4. Add only the variables marked for Vercel above.
5. Deploy from `main`, then verify the public routes, Magic Link callback, Admin image access and a complete order through `/checkout/confirm`.

Do not configure `DIRECT_URL` or `SUPABASE_SECRET_KEY` in Vercel. Preview deployments should not point at the production Supabase project. The Dev payment schedule is declared for the guest-payments Preview in `vercel.mjs`.

## Quality commands

```bash
npm run fix
npm run format
npm run format:check
npm run lint
npm run lint:fix
npm run typecheck
npm test
npm run check
npm run db:validate
npm run build
npm run release:check
```

`npm run fix` formats first, applies ESLint fixes, then formats the result. `format` writes formatting; `format:check` and `lint` only report problems. `lint:fix` applies lint fixes without formatting. `npm run check` runs architecture, formatting, lint, type, and test checks; `release:check` additionally validates the database schema and builds the application.

Prettier covers supported files across the repository, including source, tests, scripts, configuration, styles, and Markdown guidance. Generated files, dependencies, lockfiles, and secret environment files are excluded. Prisma schema formatting remains `npm run db:format`; SQL migrations and Supabase TOML are not formatted by Prettier. ESLint requires braces around control-flow bodies and spacing after imports. This avoids formatter-induced lint failures and makes branching readable. EditorConfig aligns indentation and line endings in supporting editors; editor formatting should use this repository's Prettier configuration.

Keep tests for business rules, state transitions, integrations, failure recovery, and meaningful accessibility interactions. Avoid static-copy, styling, element-count, and trivial rendering tests. Repository changes should follow `AGENTS.md`: preserve unrelated work, verify the result, and commit completed work locally. Pushing remains an explicit user action.

### Agent verification without secret-file access

`npm run check` is safe under the no-secret-file rule: Vitest explicitly disables Vite environment-file loading with `envDir: false`, and the architecture, formatting, lint and type checks exclude secret files. Tests use explicit fixtures/mocks, never live project credentials. For targeted tests, use `npm test -- <test-path>`.

Prisma configuration still loads an environment file even for validation, formatting, or generation. Next.js builds also load environment files. Do not run those commands in the configured checkout under the no-secret-file rule. Build in an isolated copy containing source, public assets, required configuration, generated client and dependencies, excluding every secret file. Supply only synthetic configuration. Use a newly created disposable database for transaction verification; never reset or reseed the project's configured database.

For documentation-only changes, format/check the changed Markdown and inspect links and stale references. For skill changes, run the available skill validator and review behavior against a realistic request. The Codex skill-creator validator requires Python with PyYAML; use an existing compatible interpreter instead of adding Python dependencies to this Node project. If none is available, report that validator limitation and validate YAML metadata, required fields, references, and scenarios with an existing repository YAML parser; do not claim the Python validator passed.

Build or database verification requires an environment that complies with the task's permissions. Never copy or inspect secret files to set it up. If unavailable, complete independent checks and state exactly what remains unverified; unit tests do not replace a Next.js build or actual database checks.

## Agent standards

[AGENTS.md](AGENTS.md) routes ordinary implementation/refactor requests to two core skills: [feature-structure](.agents/skills/feature-structure/SKILL.md) for architectural decisions and [delivery-workflow](.agents/skills/delivery-workflow/SKILL.md) for inspection, verification, diff review, and local commits. [Design-to-development](.agents/skills/design-to-development/SKILL.md) applies only to visual implementation/design work.

"Refactor the catalog feature" targets the entire existing catalogue domain and its affected consumers. Inspect every module's actual responsibility and necessity, remove or merge unjustified abstractions, correct names and locations, preserve behavior, verify, and commit. A few isolated improvements or file moves do not complete a feature-wide refactor.

The feature skill defines this repository's required folder semantics, filename conventions, and root-file allowlist. All Prisma database operations, including transactions and raw SQL, belong in repositories; services/actions must not import the client, receive transaction clients, or control transactions indirectly. Atomic database checks stay with their writes in meaningful repository operations. Client initialization remains in database infrastructure. Create only the responsibility folders a feature needs; do not preserve a root query/mutation/projection module or introduce pass-through layers for symmetry. Customers is the structural reference, with its existing abstractions still subject to review. These current rules supersede historical structural choices, not established product behavior.

`npm run architecture:check` discovers every feature and enforces file/folder names, export-only root entry points, and recognizable Prisma imports/API access outside repositories. It also checks application, script, and seed boundaries, private cross-feature imports, feature-to-route dependencies, and feature-dependent generic shared code. It runs automatically as the first step of `npm run check`. The scoped command `node .agents/skills/feature-structure/scripts/check-structure.mjs src/features/<feature>` is useful during implementation; the full check is required before completion.

These checks cannot establish semantic responsibility or trace arbitrary indirect client access. Review contents, unnecessary abstractions, runtime projections, readability and behavior as well. A file named `*.schema.ts` still needs a real declarative contract; naming alone cannot prove that. Do not add exceptions or change rules to preserve an unjustified abstraction.
