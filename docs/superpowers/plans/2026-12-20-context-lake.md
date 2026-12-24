# Context Lake Implementation Plan

**Goal** Improve retrieval quality, graph navigation, ingestion and cost while retaining current access controls.

**Architecture** Keep the PostgreSQL and Node modular monolith. Reuse authorized projections for shared retrieval and materialize only safe, versioned inputs. Keep the browser client compatible with existing sessions.

**Spec** [Review](../../graph-retrieval-review.md) and P8–P17 acceptance criteria in this session.

## Global constraints

Keep existing user changes and local login. Use disposable fixtures. Measure cold and warm paths separately. Never cache an authorization decision across reads.

## Delivery and verification

- [x] P8 and P16. Extend scripts/bench-browse.ts and quality reports with actual SQL, scoped fixtures, percentiles and failure conditions. Run Docker verification and browser tests.
- [x] P9 and P10. Add SQL migrations after 077 for snapshot, permission and graph read costs. Exercise revocation, visibility, identical pin and traversal behavior in tests/p6.
- [x] P11. Optimize src/retrieval/pinned.ts, ranking and vector plans. Compare exact, lexical and semantic behavior with tests/p5 and tests/p6.
- [x] P12 and P13. Build server-side context and verified answer routing in src/http and apps/web. Test unsupported statements, source identity, citation and structured queries.
- [x] P14. Enhance apps/web graph rendering, large graph navigation, interaction and accessible fallback. Exercise in Playwright.
- [x] P15. Optimize ingestion in src/publish, src/sync and src/enrichment. Verify idempotency, quota and recovery.
- [x] P17. Cross-review, test, document rollout and unverified targets. Keep the current session untouched.

## Decisions

Work in the shared checkout with isolated file ownership. A fresh checkout would omit the untracked application and migrations. Do not commit unrelated work or change the active branch.

## Verification scope

The checklist records the implemented steps above. The Linux verification run passed 248 tests across 44 files. The browser run passed 9 tests with local chat enabled. The [benchmark](../../benchmark.md) records a single reader on 100,000 synthetic resources. The [review](../../graph-retrieval-review.md) lists remaining limits including first resolve latency, production recall, concurrent load, live ServiceNow synchronization and rendering throughput. The personal deployment was left untouched.
