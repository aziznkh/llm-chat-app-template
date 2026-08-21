# Compliance

Phase 4. None of this blocks the prototype running on your own data; all of it
is load-bearing before any patient data touches the system.

## Built early, on purpose

Three things are painful to retrofit, so they exist already:

- **Audit logging.** `audit_log` is written on every mutation in the ingest API
  and every read in the MCP server, with actor, action, resource and timestamp.
  Values are never recorded — counts and ids only. Retrofitting audit coverage
  across a finished codebase means auditing the whole thing; writing it in costs
  one function.
- **Tenant isolation, with tests.** The tenant comes from the token, every
  query filters on it, every row carries it, and every read tool has a
  cross-tenant test asserting empty results.
- **Timestamps with offsets.** Local time is never stored, so no later
  migration has to guess what "09:00" meant.

## Still required before regulated data

- **Encryption at rest.** D1 encrypts at rest by default — verify and document
  it. Consider application-layer encryption for the most sensitive fields.
- **Data residency.** Cloudflare's Data Localization Suite offers jurisdictional
  restrictions. Decide the required jurisdiction *before* production data lands
  anywhere; moving it afterwards is a migration, not a setting.
  As it stands, the dev database `health_sync_dev` was created in **ENAM**
  (Eastern North America) with **no jurisdiction set**, because that is where
  the creating call landed. That is acceptable for one engineer's own test data
  and acceptable for nothing else. The staging and prod databases have
  deliberately not been created: creating them is the moment the jurisdiction
  gets decided, so that decision is not made by accident.
- **Retention and deletion.** A real delete path, not a soft-delete flag. Users
  and tenants must be able to request full erasure, including from backups. The
  current schema has no delete path at all — this is unbuilt.
- **Access controls.** A role model, least privilege, no shared admin
  credentials. There is no admin surface today, which is the easiest time to
  design one properly.
- **BAA and processor agreements.** Required with Cloudflare and any other
  processor before regulated data flows. This is procurement lead time, not
  engineering time — start it early.

## Store requirements (from phase 3)

- Health data must not be used for advertising or shared with data brokers.
- Every requested data type needs a specific usage justification string.
- The privacy policy must be linked and accurate.
- HealthKit data cannot be written to iCloud.

These are disclosure and consent requirements, not obstacles. A correctly
documented clinical app passes review.

## What the prototype is not

The phase 1 system authenticates with static bearer tokens held as Worker
secrets, provisions tenants and users implicitly from those tokens, and has no
deletion path. It is suitable for one engineer syncing their own data and
nothing else. The gap between here and clinical readiness is the list above,
and it is deliberate rather than overlooked.
