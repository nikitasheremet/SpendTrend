# Risk map

How the PR reviewer decides how much damage a bug in a hunk could do. `risk-map.json` is what the scripts read; this file explains it. Change both together, in the same PR as the code they describe. Source: the vault's `PRD - PR review agent`, R3.

## Rules

- **Tiers.** Tier 1: a bug loses money, data or privacy, or breaks prod. Tier 2: it breaks a feature, but visibly and recoverably. Tier 3: cosmetic or contained.
- **Paths.** A file takes the highest tier (lowest number) of every area whose `paths` match it, minus that area's `except` globs. Globs are relative to the repo root; `**` spans folders, `*` stays in one folder, dotfiles match like any other name.
- **Tests.** A test file counts as tier 3, unless it sits in a tier 1 area: weakening a tier 1 test is a tier 1 risk.
- **Content triggers** move a hunk to tier 1 wherever the file lives, when one of its added or removed lines matches (see the table below).
- **One-hop callers** of a changed export take the tier of the hunk that changed it.
- **Completeness.** Every `git ls-files` path must match a glob. An unmatched file defaults to tier 2 and the review reports the gap. Run `npx tsx .claude/skills/pr-review/scripts/checkMap.ts`.
- The model may raise a tier, never lower it (from phase P1).

## Areas

### Tier 1

| Area | Paths | Invariants to check |
|---|---|---|
| Money maths and totals (`money`) | `packages/backend/src/utilities/decimalToInteger.ts`, `packages/backend/src/utilities/integerToDecimal.ts`, `packages/backend/src/expense/service/**`, `packages/backend/src/income/service/**`, `packages/frontend/src/helpers/dataSummaryCalculations/**`, `packages/frontend/src/helpers/showNumberAsDollar.ts`, `packages/frontend/src/helpers/bankInfoFormatting/cleanNumber.ts`, `packages/frontend/src/components/DataSummary/helpers/**`, `packages/frontend/src/components/AddExpenseTable/hooks/useAddExpense.ts`, `packages/frontend/src/components/ExpenseDataTable/hooks/useUpdateExpense.ts`, `packages/frontend/src/components/AddExpenseTable/AddExpenseTable.vue`, `packages/frontend/src/components/ExpenseDataTable/ExpenseDataTable.vue`, `packages/frontend/src/components/ExpenseDataTable/EditableCell/ExpenseDataCell.vue` | Cents in the DB, decimal dollars on the wire. Conversion happens only in */service/, and rounding only in decimalToInteger. A value of 0 converts correctly (no truthiness checks on amounts). The net amount is amount - paid back, computed the same way everywhere. Sums are rounded to cents before they are displayed or compared. |
| Dates and periods (`dates`) | `packages/frontend/src/helpers/date/**`, `packages/frontend/src/store/storeSummaryPeriod.ts` | A transaction stays in its calendar month in the user's timezone. No toISOString() or UTC getters on local dates without an explicit reason. |
| Add Data Paste parsing (`paste-parsing`) | `packages/frontend/src/helpers/bankInfoFormatting/**`, `packages/frontend/src/views/AddDataView.vue`, `packages/frontend/src/types/lastAddDataPaste.ts` | Date, name, amount and type are right for each row of every supported bank. A row is never silently dropped. Parse failures stay reportable (W-0095). |
| Privacy of bank data (`privacy`) | `packages/frontend/src/helpers/pasteScrambler/**`, `packages/frontend/src/components/FailedPasteReportModal/**`, `packages/frontend/src/views/AddDataView.vue`, `packages/frontend/src/gateway/failedPasteReport/**`, `contracts/failedPasteReport/**`, `packages/backend/src/failedPasteReport/**`, `packages/backend/src/lib/linearClient.ts` | Raw paste text never leaves the browser; only scramblePaste output is sent (ADR-0002). The scramble allowlist only grows with structural tokens. Report content is never logged outside local (debug_only_print). |
| Auth and tenant isolation (`auth`) | `packages/backend/src/lib/auth.ts`, `packages/backend/src/lib/databaseHooks/**`, `packages/backend/src/app.ts`, `packages/backend/src/server.ts`, `packages/backend/src/lib/allowedOrigins.ts`, `packages/backend/src/lib/localPasswordSignIn.ts`, `packages/backend/src/lib/localDatabaseUrl.ts`, `packages/backend/src/models/sessionUser.ts`, `packages/backend/src/*/handler/**`, `packages/backend/src/*/repository/**`, `packages/frontend/src/lib/auth-client.ts`, `packages/frontend/src/helpers/auth/**`, `packages/frontend/src/gateway/*.ts`, `packages/frontend/src/router/**` | Handlers take userId/accountId from ctx.get('sessionUser'), never from the request. Every read, update and delete where clause includes accountId. The NODE_ENV=test fixed user and local password sign-in (ADR-0004) can't be reached in prod. A 401 still sends the user to login. CORS and cookie settings aren't loosened. Sign-up still seeds default categories exactly once and never fails a sign-up. |
| DB schema and migrations (`db`) | `packages/backend/src/db/**`, `packages/backend/drizzle/**`, `packages/backend/drizzle.config.ts` | The generated SQL matches schema.ts, and the journal and snapshot are updated. No destructive change (drop, rename, NOT NULL without a default) without a backfill or a stated plan. Migrations still run in the build. |
| Drafts and duplicates (`drafts`) | `packages/frontend/src/store/store.ts`, `packages/frontend/src/store/storeDraftPersistence.ts`, `packages/frontend/src/store/storeDrafts.ts`, `packages/frontend/src/store/storeDuplicate*.ts`, `packages/frontend/src/store/storeExpenseDuplicates.ts`, `packages/frontend/src/store/storeIncomeDuplicates.ts`, `packages/frontend/src/helpers/removeDuplicates.ts` | Drafts survive a refresh and re-login (W-0010). A change to the localStorage shape migrates or tolerates old data. Duplicate matching doesn't hide a real new transaction. |
| Build, env, CI and deploy (`build`) | `.github/workflows/**`, `render.yaml`, `docker-compose.yml`, `package.json`, `package-lock.json`, `packages/*/package.json`, `packages/*/vite.config.ts`, `packages/*/env/**`, `packages/frontend/.env*`, `packages/frontend/env.d.ts`, `packages/frontend/src/main.ts`, `packages/frontend/src/components/ReleaseNotes/changelog.ts`, `packages/frontend/src/components/ReleaseNotes/semver.ts`, `packages/frontend/src/components/ReleaseNotes/lastSeenVersion.ts`, `tsconfig.json`, `contracts/tsconfig.json`, `packages/*/tsconfig.json` | No secret or local-only env (env/.env.local.notsafe) is baked into a production bundle; check the backend vite.config.ts define of process.env. PR checks still run for every package a change affects. The App Version bump and Release Notes stamping still happen once per production deploy (ADR-0001). |

### Tier 2

| Area | Paths | Invariants to check |
|---|---|---|
| Contracts and mappers (`contracts`) | `contracts/**`, `packages/frontend/src/gateway/mappers/**`, `packages/backend/src/utilities/mappers/**`, `packages/backend/src/models/**`, `packages/frontend/src/types/**` | Frontend and backend agree on every field. Optional and nullable fields are handled on both sides. |
| Validation and errors (`validation`) | `packages/backend/src/*/validation/**`, `packages/backend/src/utilities/errorStatusMapper.ts`, `packages/backend/src/utilities/*.ts`, `packages/backend/src/expenseCategories/service/**`, `packages/backend/src/expenseSubCategories/service/**`, `packages/frontend/src/gateway/**`, `packages/backend/src/utilities/typeUtilities/**` | Bad input gets a 4xx, not a 500, and never reaches the DB. |
| Store and services (`store`) | `packages/frontend/src/store/**`, `packages/frontend/src/service/**` | Store state stays consistent after a failed request. |
| Release Notes content (`release-notes`) | `packages/frontend/src/releaseNotes/**` | Valid JSON. Uses glossary terms. |
| Frontend features (`frontend-features`) | `packages/frontend/src/components/**`, `packages/frontend/src/views/**`, `packages/frontend/src/helpers/**`, `packages/frontend/src/App.vue`, `packages/frontend/index.html`. Except: `packages/frontend/src/components/DesignSystem/**`, `packages/frontend/src/components/icons/**`, `packages/frontend/src/helpers/css/**`, `packages/frontend/src/helpers/textFormatting/**`, `packages/frontend/src/helpers/sleep.ts`, `packages/frontend/src/helpers/splitString.ts` | The feature still works for the user, and errors are shown, not swallowed. |
| PR review skill (`review-tooling`) | `.claude/skills/pr-review/**`, `.claude/settings.json` | The reviewer never edits the PR branch, pushes, approves or merges. Checks leave the tree unchanged. The verdict is never clear while the phase does not allow it. |

### Tier 3

| Area | Paths | Invariants to check |
|---|---|---|
| Cosmetic and contained (`cosmetic`) | `packages/frontend/src/components/DesignSystem/**`, `packages/frontend/src/components/icons/**`, `packages/frontend/src/assets/**`, `packages/frontend/public/**`, `packages/frontend/src/helpers/css/**`, `packages/frontend/src/helpers/textFormatting/**`, `packages/frontend/src/helpers/sleep.ts`, `packages/frontend/src/helpers/splitString.ts`, `packages/frontend/vue.json` | None. |
| Tests only (`tests`) | `**/__tests__/**`, `**/__mocks__/**`, `**/*.test.ts`, `**/*.spec.ts`, `packages/backend/e2e/**`, `packages/frontend/vitest.setup.ts`, `packages/backend/src/vitest-types/**` | None. |
| Docs, plans and local dev tooling (`docs-and-tooling`) | `**/*.md`, `docs/**`, `plan/**`, `.claude/plans/**`, `.claude/skills/**`, `.github/prompts/**`, `LICENSE`, `.gitignore`, `.editorconfig`, `.prettierrc.json`, `.vscode/**`, `eslint.config.js`, `packages/*/eslint.config.js`, `packages/backend/src/scripts/**`, `packages/frontend/src/releaseNotes/.gitkeep` | None. |

## Content triggers

Matched against the changed lines of each hunk. Any match moves the hunk to tier 1.

| Trigger | Lines | Pattern | Notes |
|---|---|---|---|
| money and date fields (`money-date-fields`) | both | `\b(amount\|paidBackAmount\|netAmount\|date)\b` | case-insensitive |
| calls to tier 1 helpers (`tier1-helpers`) | both | `\b(decimalToInteger\|integerToDecimal\|showNumberAsDollar\|cleanNumber\|scramblePaste\|formatDate\|getTotalAmountForMonth\|removeDuplicates)\b` |  |
| paste data (`paste-data`) | both | `\blastPaste\b\|clipboardData\|text/html` |  |
| localStorage or sessionStorage (`browser-storage`) | both | `\b(localStorage\|sessionStorage)\b` |  |
| tenant fields (`tenant-fields`) | both | `\b(accountId\|userId\|sessionUser)\b` |  |
| environment (`environment`) | both | `\b(NODE_ENV\|APP_ENV)\b\|import\.meta\.env\|process\.env\|--mode\b\|\bmode\s*[:=]` |  |
| a new external host or fetch target (`external-host`) | added | `https?://\|\bfetch\s*\(` |  |
| a new runtime dependency (`new-dependency`) | added | `^\s*"(@[\w.-]+/)?[\w.-]+"\s*:\s*"[\^~]?\d` | only in `package.json`, `packages/*/package.json` |
| deleted tests (`removed-tests`) | removed | `\b(it\|test\|describe)\s*\(` |  |
| skipped tests or a lowered threshold (`skipped-tests`) | added | `\.(skip\|only\|todo)\s*\(\|\b(xit\|xdescribe\|xtest)\s*\(\|\bthresholds?\b` |  |
| lint or type suppression in non-test code (`suppressions`) | added | `eslint-disable\|@ts-ignore\|@ts-expect-error\|\bas any\b` | not in test files |

## Size limit

800 changed lines. Test files (`testGlobs`) count at half weight. These don't count but are still reviewed: `package-lock.json`, `packages/backend/drizzle/meta/*.json`, `packages/frontend/src/releaseNotes/*.json`.

## Known violations (baseline)

Existing code that already breaks an invariant. The reviewer reports only new or wider violations. Remove an entry when its fix lands.

| Invariant | Where | Detail | Fixed by |
|---|---|---|---|
| Every read, update and delete where clause includes accountId. | `packages/backend/src/*/handler/** and packages/backend/src/*/repository/**` | Handlers take accountId from the request, and update/delete queries filter by id only. | no work item yet |
