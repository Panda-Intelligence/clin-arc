# Admin preview HTTP origin routing — continuation

Date: 2026-12-04 (Asia/Shanghai)

Active task: /Users/isaac/workspace/AI/clin-arc/.trellis/tasks/12-04-clinarc-functional-admin-oauth

## Scope and actual defect

The OIDC origin validator accepts a root trailing slash and canonicalizes a valid HTTPS origin. The Node preview adapter instead concatenated the raw ADMIN_PUBLIC_ORIGIN with req.url. A valid setting ending in / generated //v1/auth/session, missed the auth router and returned the SPA HTML with HTTP 200. The Admin login screen consequently could not read the session or offer provider sign-in.

The same adapter concatenation sent parseable invalid origin configurations into static routes instead of the existing OIDC configuration rejection path.

## Minimal implementation

Owned files:

- cloud-control-plane/scripts/dev-preview.mjs
- cloud-control-plane/test/dev-preview.node.test.ts (new)
- cloud-control-plane/README.md

The adapter derives only the Request transport origin with new URL(configuredOrigin).origin. It still passes the original ADMIN_PUBLIC_ORIGIN unchanged to the Worker, preserving the authoritative OIDC validator's rejection of non-root paths, query, fragment, credentials and HTTP. Provider authorization, session, CSRF and allowlist logic are unchanged.

For PORT=0, the startup message now reports the actual assigned server port. This allows an isolated ephemeral-port preview and reliable transport regression tests.

CLI/MCP boundary: internal Admin preview transport and existing authenticated HTTP API only; no new clinical research capability.

## Regression design

The new native Node suite spawns the actual dev-preview.mjs entrypoint using process.execPath. Each case owns its ephemeral loopback port, temporary fixture HTML, copied immutable migrations, generated signing fixture, SQLite-memory state and process. Cleanup terminates that exact child and waits before removing its exact temporary directory.

A temporary Node --import fixture supplies real RSA-signed Google/Microsoft responses to the production OIDC verifier. It refuses unexpected provider fetch destinations; no real provider network or account credentials are used.

Eight cases cover:

1. Valid bare HTTPS origin.
2. The same origin with a root trailing slash.
3. Invalid path configuration remains unauthorized.
4. Invalid query configuration remains unauthorized.
5. Invalid fragment configuration remains unauthorized.
6. Invalid credential-bearing configuration remains unauthorized.
7. HTTP configuration remains unauthorized.
8. Missing public origin honors explicit ALLOW_LOCAL_PREVIEW_NO_AUTH=0.

Each valid-origin case exercises both Google and Microsoft: session configuration JSON, 302 authorization redirect, canonical callback URI, PKCE declaration, successful signed callback, two separate Set-Cookie headers through Node HTTP, authenticated overview, CSRF-protected logout and subsequent session revocation. Untrusted forwarded host/protocol headers cannot choose the callback origin.

These are transport and signed-fixture results, not live provider consent or production Cloudflare validation.

## Red-to-green evidence

Node fixed to /Users/isaac/.nvm/versions/node/v24.12.0/bin/node.

Before origin normalization, the same HTTP suite had 3 passed / 5 failed / 0 skipped. The trailing-slash failure explicitly observed text/html; charset=utf-8 where application/json was required. Path/query/fragment showed the same routing failure; credential-bearing configuration returned 500.

After the minimal fix:

| Check | Result |
| --- | --- |
| node --test cloud-control-plane/test/dev-preview.node.test.ts | 8/8 passed, 0 skipped |
| ESLint for preview script and new Node suite, no cache | Exit 0; no errors or warnings |
| Cloud TypeScript --noEmit | Exit 0 |
| Scoped git diff --check | Exit 0 |

Final checks completed at 2026-12-04 14:58:04 +08:00. No shared build or whole-repository test was run by this agent.

Evidence directory:

/Users/isaac/workspace/AI/clin-arc/.codex/clinarc-functional-admin-oauth/admin-preview

- before-normalization.json / before-normalization.log
- final-validation.json
- node.log / lint.log / typecheck.log / diff-check.log

## Integration handoff

Root owns module registration, generated consumers, final coordinated validation and task metadata. Register the new native Node suite through the existing ClinArc Node bridge; preserve fullTestReason. The test dynamically executes cloud-control-plane/scripts/dev-preview.mjs and reads cloud-control-plane/migrations into the temporary fixture.

No OAuth server, migrations, dependencies, application bundle, running external preview, W12A worktree or deployment was changed.
