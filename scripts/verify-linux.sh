#!/bin/sh
set -eu
export TEST_DATABASE_URL="$(node -e 'const u=new URL("postgres://postgres@postgres/lake_test");u.password=process.env.PGPASSWORD;console.log(u.href)')"
unset PGPASSWORD
export DATABASE_MIGRATION_URL="$TEST_DATABASE_URL"
corepack enable
pnpm install --frozen-lockfile
if [ "$#" -gt 0 ]; then exec "$@"; fi
pnpm typecheck
pnpm db:init
pnpm db:init
node scripts/model.ts
pnpm verify:runtime
pnpm exec vitest run tests/p0 tests/p1 tests/p2 tests/p3 tests/p4 tests/p5 tests/p6 tests/p7 tests/local-answer.test.ts
