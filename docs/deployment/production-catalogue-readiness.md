# Production catalogue launch — 3 November 2026

Base release: 06d19d72fe877e1ea494a823cfd3a707e464754b. Existing COMMERCE_MODE=catalogue supports browsing/enquiries without starting orders or payments. No new bypass added. Existing transactional startup checks remain mandatory.

Prepared standalone configuration: apphosting.production-catalogue.yaml. Use only as the root apphosting.yaml in an isolated production upload. Do not combine with staging YAML: its payment gateway would be inherited. The configuration references production secrets that must exist before deployment. It retains the current public product-image bucket; verify production catalogue image approvals independently.

Validation: 28 tests passed, 0 failed across commerce-mode.test.ts and payments.test.ts. No database tests or production build completed. No migrations applied or production deployment attempted.

Blocker: read-only connection to the previous production Supabase pooler failed SELF_SIGNED_CERT_IN_CHAIN, including with Node system CAs. Obtain the trusted project CA / validated connection configuration through Supabase before retrying. Do not disable certificate verification. Database contents, schema currency and backup restorability remain unverified.

Before rollout: verify database target and CA; validate restorable backup and migration plan; provision production-database-url, production-cron-secret and production browser maps key; verify remaining shared Firebase/service key access; run build and deployment checks. Keep COMMERCE_MODE=catalogue and omit all payment variables until LIVE Razorpay is ready.

Domain verification TXT and certificate CNAME were saved in GoDaddy. Website A/www records remain unchanged. Resolve GoDaddy's connected-service A-record lock and configure www only after production passes health, catalogue, sign-in and order-refusal smoke checks.

Local dependency install exhausted disk; removed only this worktree's incomplete node_modules and reused existing integration dependencies via symlink for the 28 tests. No application source or staging configuration changed.
