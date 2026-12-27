# Security Specification: InPursuit

> **Deployment status**: `firestore.rules` was **DEPLOYED** to `ai-studio-habitloop-33f2dc93-28d6-4ce8-ba1a-5396adaf85f7` (`ancient-toolbox-k3rp2`) via AI Studio `DeployRules` on 2026-12-26. Live production documents were not modified or audited from this environment.

## 0. Firebase Deployment Target
- **Project ID** (`firebase-applet-config.json`): `ancient-toolbox-k3rp2`
- **Firestore Database ID** (`firebase.json`, `firebase-applet-config.json`, `src/services/firebase.ts`, `api/_lib/firebaseAdmin.ts`): `ai-studio-habitloop-33f2dc93-28d6-4ce8-ba1a-5396adaf85f7` (named database — **not** `(default)`).
- **`.firebaserc`**: Not present; future CLI deployments must pass `--project ancient-toolbox-k3rp2` explicitly:
  ```bash
  firebase deploy --only firestore:rules --project ancient-toolbox-k3rp2
  ```

## 1. Data Invariants
1. **User Data Isolation**: Only the authenticated user whose `request.auth.uid == userId` may read/write `/users/{userId}` and its v4 subcollections (`lifeAreas`, `goals`, `projects`, `tasks`, `habits`, `habitLogMonths`, `habitSteps`, `dailyPlans`, `dailyReviews`, `personalOS/default`, and `mindArchitecture/default`). Collection listing (`allow list`) on `/users` is strictly disabled (`if false`).
2. **Verified Identity**: All writes (`create`, `update`, `delete`) under `/users/{userId}` and all admin operations require `request.auth.token.email_verified == true`.
3. **Path Integrity**: `{userId}` and entity IDs MUST satisfy `isValidId(id)` (`1..128` chars matching `^[a-zA-Z0-9_-]+$`); date-keyed docs require `YYYY-MM-DD` / `YYYY-MM`; `habitSteps/{goalId}` requires `data.goalId == goalId`; Mind Architecture and Personal OS doc IDs are constrained to `'default'`.
4. **Root `/users/{userId}` V3/V4 Update Rules, Deletion Semantics & Expression Optimization**:
   - `allow create` and `allow update` short-circuit on `request.resource.data.schemaVersion == 3` vs `request.resource.data.schemaVersion == 4` so valid V3 writes only run `isValidV3Workspace` and valid V4 writes only run `isValidV4Meta`.
   - **V3 updates** require `request.resource.data.schemaVersion == 3 && resource.data.schemaVersion in [2, 3] && isValidV3Workspace(request.resource.data)` (blocking V4-to-V3 downgrades). Allowed keys: `schemaVersion`, `syncVersion`, `lifeAreas`, `goals`, `projects`, `tasks`, `habits`, `habitLogs`, `dailyPlans`, `dailyReviews`, `dailyHabitSteps` (map `<= 200`), `dailyHabitStepsBackfilledAt` (timestamp string `<= 40`), `personalOS`, `ultimateGoal`, `tombstones`, `lastModifiedByDevice`, `updatedAt`.
   - **V4 metadata updates** require `request.resource.data.schemaVersion == 4 && isValidV4Meta(request.resource.data)`. Allowed keys: `schemaVersion`, `migrationStatus`, `migratedFromSchema`, `ultimateGoal`, `dailyHabitStepsBackfilledAt`, `updatedAt`.
   - **Expression optimization**: Redundant `incoming().diff(existing()).addedKeys().hasOnly(...)` and `changedKeys().hasOnly(...)` calls were removed because both validators already enforce `hasAll(req)` and `hasOnly(allowed)` on the post-write document state. Fixed-schema maps (`personalOS`, `capacity`, `ultimateGoal`) use mathematically equivalent `hasAll(req) && keys().size() == N`. Index-0 `is map` spot-checks on the 8 legacy monolithic V3 arrays were removed (list type and length bounds remain enforced; per-element field validation remains in client `sanitizeAppData()` and v4 subcollection rules). With these optimizations, fully populated 17-key V3 creates/updates (including `personalOS`, 6-pillar `ultimateGoal`, and all 11 `tombstones` buckets) succeed cleanly under the 1,000-expression cap. Note: on rejected `/users/{userId}` `update` calls, the Firestore Emulator's error-trace evaluator still logs `maximum of 1000 expressions` (12 negative assertions in `firestoreRules.emulator.test.ts`) and fails closed with `PERMISSION_DENIED`; security bounds were intentionally not weakened just to silence failure-path traces.
   - **Deletion semantics (`deleteField()`)**: `affectedKeys().hasOnly(...)` is intentionally **not** used because removing optional fields (`ultimateGoal`, `dailyHabitStepsBackfilledAt`, `personalOS`, `tombstones`, etc.) via `deleteField()` and V3-to-V4 migration cleanup of legacy fields must remain permitted. Required keys cannot be removed because `hasAll(req)` validates `request.resource.data`.
5. **Strict Schema Enforcement & CEL Boundary**:
   - Every v4 subcollection doc (`lifeAreas`, `goals`, `projects`, `tasks`, `habits`, `habitLogMonths`, `habitSteps`, `dailyPlans`, `dailyReviews`, `personalOS/default`, `mindArchitecture/default`) and dailyPlan (`priorityTaskIds[0..2]`) is validated in Firestore Rules.
   - `habitSteps/{goalId}` enforces `goalId == docId`, `keys().hasOnly(['goalId', 'steps', 'updatedAt'])`, `steps is map && steps.size() <= 4000`, `updatedAt` timestamp string (`<= 40`), and updates restricted to `['steps', 'updatedAt']`.
   - **Accepted CEL limitations**: Firestore Rules CEL cannot iterate arbitrary-length lists or arbitrary map keys. Per-element sanitization inside V3 arrays and per-day `[0, 1]` numeric clamping inside `habitSteps.steps` / `dailyHabitSteps` are enforced **client-side** (`sanitizeAppData()`, `isValidLockedStep()`, `clampDayStep()`), **not** server-side.
   - `/users/{userId}/mindArchitecture/default` validates `schemaVersion in [1, 2]`, v2 epistemic `model` structure (`sources <= 500`, `observations <= 1000`, `claims <= 800`, `relationships <= 1200`, `selfReports <= 500`, `reviewEvents <= 1000`), strict profile fields (`title`, `subtitle`, `mode in ['sample', 'custom']`), bounded custom arrays (`sources <= 200`, `nodes <= 600`, `edges <= 1200`), `hypothesisDecisions <= 400`, `recentExplorations <= 12`, enforces `customDataset == null` in `'sample'` mode, and forbids schema downgrades (`incoming().schemaVersion >= existing().schemaVersion`).
6. **Privilege Isolation (Monetization & PR2 Payments)**:
   - `/admins/{userId}`: owner `get` only; `list` and `write` denied (`allow list, write: if false`).
   - `/entitlements/{userId}`: owner/admin `get`, admin `list`/write only (`isAdmin()` requires `email_verified == true`); enforces `free` / `pro_monthly` / `pro_annual` / `founder_lifetime` invariants (`planId`, `billingType`, `isLifetime`, `expiresAt`). Users cannot self-assign Pro or Founder access.
   - `/paymentRequests/{requestId}`: `allow create: if false`. V2 USD requests (`schemaVersion == 2`) are strictly immutable to all clients including admins (server Admin SDK only). Legacy v1 IDR pending requests may be reviewed only by `isAdmin()` without altering `userId`, `plan`, `amountIdr`, `referenceCode`, or `createdAt` (`29000` monthly, `249000` annual).
   - `/paymentAuditEvents/{eventId}`: admin read-only; all client writes denied.
   - `/systemCounters/{counterId}`: admin `get`-only; `list` and `write` denied.
   - `/founderClaims/{userId}`: owner/admin `get`-only; `list` and `write` denied.
   - `/paymentIdempotency/{keyId}` and `/activePaymentLocks/{lockId}`: completely closed to client SDKs (`allow read, write: if false`).
7. **Default Deny**: All other Firestore paths are denied via `match /{document=**} { allow read, write: if false; }`.

## 2. Adversarial Payloads Blocked by Rules
1. **Cross-User Get/Write**: User A accesses `/users/userB`, `/users/userB/tasks/*`, `/users/userB/habitSteps/*`, or `/entitlements/userB` -> `PERMISSION_DENIED`.
2. **Collection Enumeration**: Client attempts `list(/users)`, `list(/admins)`, `list(/entitlements)`, `list(/systemCounters)`, or `list(/founderClaims)` -> `PERMISSION_DENIED`.
3. **Self-Granted Pro/Founder Privilege Escalation**: User A writes `/entitlements/userA` -> `PERMISSION_DENIED`.
4. **Client Payment Request Creation / Replay / Tampering**: Any client `create` on `/paymentRequests/*` or `update`/`delete` on v2 payment requests or `/paymentAuditEvents/*` -> `PERMISSION_DENIED`.
5. **Admin Spoofing / Unverified Admin**: User A writes `/admins/userA` or `email_verified: false` admin attempts privileged action -> `PERMISSION_DENIED`.
6. **Unauthenticated / Unverified Write**: Anonymous or `email_verified: false` write under `/users/{uid}` -> `PERMISSION_DENIED`.
7. **Ghost / Shadow Field Injection**: Write payload containing unknown fields (e.g., `role: "admin"`, `isPro: true`, `unexpectedField`) on `/users/{uid}` or `habitSteps/{goalId}` -> `PERMISSION_DENIED` (rejected by `hasOnly(...)`; note emulator diagnostic trace still logs the 1,000-expression cap on rejected `/users/{uid}` updates while failing closed).
8. **Immutable Field Mutation & V4 Downgrade**: Updating `createdAt` on v4 entity docs, mutating `goalId` on `habitSteps/{goalId}`, or overwriting a v4 `/users/{uid}` doc with a v3 payload -> `PERMISSION_DENIED`.
9. **Invalid Schema Version, Bad DailyPlan IDs, or Malformed Date Keys**: Writing `dailyReviews/not-a-date`, `priorityTaskIds[1] = "bad id"`, or `schemaVersion: 99` -> `PERMISSION_DENIED`.
10. **Denial-of-Wallet Oversized Payloads**: Writing strings exceeding max length or maps/lists exceeding bounds (`dailyHabitSteps <= 200`, `habitSteps.steps <= 4000`, `personalOS.reflections <= 1000`) -> `PERMISSION_DENIED`.

