# Commerce completion — 31 October 2026

Authorized by owner to implement the independently audited fixes. Base ee0e790.

1. [MODIFY] lib/services/checkout.ts; [NEW] refund replay regression tests: preserve refunded state and deduplicate capture identities, including concurrent settlement.
2. [NEW] lib/order-summary.ts and tests; [MODIFY] printable order summary page: reconcile money and payment status; preserve historical evidence.
3. [MODIFY] address persistence contract and web/mobile presentation as required: preserve server-authoritative serviceability, clearly reject state mismatches rather than silently overwrite corrections; add persistence coverage.
4. [NEW] durable order email outbox service, migration and tests; [MODIFY] shared checkout transitions, email transport, cleanup job and web action; optional mobile receipt contact uses shared validation if added. Delivery happens outside commerce transactions and retries are bounded.
5. [MODIFY] docs/KNOWN_ISSUES.md, docs/DATABASE_SCHEMA.md and system_architecture.md; [NEW] AGENTS.md pointer and implementation handoff.

No live provider calls, migrations or deployment are required to implement locally. Launch-mode choice is pending; keep existing payment safeguards until owner answers. Unapproved business policies and backlog modules remain explicit gaps.

Validation: regression failures before fixes; local-only database tests; typecheck/lint/UI checks; application build using local test database; review diff and schema rollback instructions. Record blocked checks honestly.
