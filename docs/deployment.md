# Deployment

## What already exists on Cloudflare

| Resource | Value |
|---|---|
| D1 database (dev) | `health_sync_dev` — `401a02a9-7c70-47dc-bc4c-15063f491c51` |
| Region | ENAM (Eastern North America), no jurisdiction set |
| Schema | All three migrations applied and recorded in `d1_migrations` |
| Seed | `tnt_dev` / `usr_dev` present |

Both `wrangler.toml` files already point at it, so `npm run dev:ingest` and
`npm run dev:mcp` work against the live dev database with no further setup.

**Staging and prod databases are deliberately not created.** Where a D1
database lives is a data-residency decision, and for health data it has to be
made on purpose rather than inherited from wherever the creating API call
happened to land — see [compliance.md](compliance.md). The dev database above
is in ENAM because that is where it was created; that is fine for your own test
data and is not a precedent for anything else.

## The pipeline

`.github/workflows/api-deploy.yml` runs on every push and pull request that
touches `packages/`:

1. **verify** — `npm ci`, `npm run typecheck`, `npm test` across all workspaces.
2. **deploy-dev** — only on push to `main`, and only after verify passes:
   applies D1 migrations with `wrangler d1 migrations apply --remote`, then
   deploys the ingest Worker and the MCP Worker.

Migrations run before the deploy, so a Worker never starts against a schema
older than the code expecting it.

`android-build.yml` runs the Kotlin unit tests and assembles a debug APK.
`ios-build.yml` is a placeholder that stays green until an Xcode project exists.

## Repository secrets the pipeline needs

Set these at **Settings → Secrets and variables → Actions** in the GitHub repo:

| Secret | Where it comes from |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID |
| `CLOUDFLARE_API_TOKEN` | Cloudflare dashboard → My Profile → API Tokens → Create Token |

Create the API token from **Edit Cloudflare Workers**, then add **D1: Edit** so
migrations can run. Scope it to the one account. Until both secrets exist the
deploy job is skipped rather than failing, so CI stays green on a fresh clone.

## Worker secrets

These are set per Worker with `wrangler secret put`, never in `wrangler.toml`:

```bash
cd packages/ingest-api
npx wrangler secret put STATIC_TOKENS
# {"<token>":{"tenant_id":"tnt_dev","user_id":"usr_dev"}}

cd ../mcp-server
npx wrangler secret put STATIC_TOKENS
```

From phase 2, `AUTH_MODE` becomes `jwt` and both Workers need
`JWT_SIGNING_KEY` instead. The two Workers must **not** share an audience: the
`JWT_AUDIENCE` var is what stops a token minted for ingest being replayed
against the MCP server.

## First deploy

```bash
cd packages/ingest-api && npx wrangler deploy
cd ../mcp-server      && npx wrangler deploy
```

Then check both:

```bash
curl https://health-sync-ingest.<subdomain>.workers.dev/health
curl https://health-sync-mcp.<subdomain>.workers.dev/health
```

Custom domains (`ingest.<domain>`, `mcp.<domain>`) are configured in the
Cloudflare dashboard per Worker. The MCP server needs its public URL in
`RESOURCE_URL`, because that value is what the OAuth challenge advertises to
clients.

## Rolling back

`wrangler rollback` per Worker. Migrations do not roll back — write a forward
migration instead. Production schema is never hand-edited, including from the
dashboard console.
