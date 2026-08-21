# iOS client — phase 3

Not started. Phase 1 is deliberately Android-only: get one metric flowing end
to end before doubling the client surface (spec §10).

What lands here, and what to watch for when it does:

| Concern | Detail |
|---|---|
| Data source | HealthKit (`HKHealthStore`) |
| Permissions | `NSHealthShareUsageDescription` in Info.plist, plus a per-type authorization request |
| Incremental reads | `HKAnchoredObjectQuery` with a persisted `HKQueryAnchor` — this is the native cursor, use it rather than tracking timestamps by hand |
| Background sync | `HKObserverQuery` + `enableBackgroundDelivery`, which is markedly more dependable than Android's equivalent |
| Local queue | Core Data or SQLite, mirroring the Android outbox |

## The trap

**A denied read permission is not detectable on iOS.** HealthKit deliberately
returns empty results rather than an authorization error, so that an app cannot
infer what a person declined to share. Any UI that says "no data found" is
therefore possibly lying: it must name both possibilities. The Android client
already words its status line that way (`clients/android`), so the copy carries
across unchanged.

## Parity requirement

The mapper must produce byte-identical canonical records to the Android one for
equivalent input. Phase 3 includes a shared fixture set exercised by both
clients — same input, same canonical output — because a divergence here is
invisible at the API boundary and permanent in the data.

Deletions are surfaced by anchored queries as deleted objects. Handle them, or
the dataset drifts from the source of truth (spec §13).
