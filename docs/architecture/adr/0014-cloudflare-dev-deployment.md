# ADR-0014 · Cloudflare Dev deployment from GitHub Actions

- **Status** — Accepted
- **Decision revision** — 1
- **Decision and recording date** — 7 December 2026
- **Owner approval** — “Approved. Go ahead and use GitHub Actions to build and deploy to Cloudflare with a Dev-only credential.” [Cloudflare build PR](https://github.com/JPScents/JPScents/pull/5)

## Context

A GitHub push triggered native Cloudflare Workers Builds for `jpscents-dev-preview`. The runner rejected the account token scoped to that Worker before installing dependencies. Native Workers Builds currently requires a user token, and the user-token form only offers Workers edit permission across the account. That scope would include the live Worker. [Cloudflare build token requirements](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token)

## Decision

Use GitHub Actions in `JPScents/JPScents` to build and deploy the Dev Worker after a push to `codex/cloudflare-build`. Restrict the `cloudflare-dev` GitHub environment to that branch. The environment holds one Cloudflare account token with the Individual Workers Editor role scoped to `jpscents-dev-preview`. The deploy step alone receives the token. Existing Worker bindings supply the app configuration at runtime.

Tag each deployed Dev version with the source commit. Verify the push-triggered run, the active version, and the Dev storefront, checkout, and Admin before using that deployment path for delivery-rates release verification. Branch changes require a corresponding update to the environment allowlist.

## Alternatives and trade-offs

Native Workers Builds would keep the runner in Cloudflare and require an account-wide Worker edit grant for this setup. GitHub Actions already runs repository checks and can deploy with the individual Worker grant. Keep the Dev deployment job separate from `JPScents quality`, which remains the required merge check.

## Scope and verification

This decision applies to the PR #5 Dev pilot and the hosted verification prerequisite for shipping delivery rates. Approval for the live Worker and its promotion follows the existing release process. [ADR-0004](0004-merge-and-release-verification.md) and VER-01–03 govern candidate evidence and review. [Verification requirements](../ARCHITECTURE.md#4-verification-and-exceptions)
