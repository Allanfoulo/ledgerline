# Trade entry: AI review, pre-market, and current execution

**Status:** Design approved; implementation awaits written-spec review.

## Purpose

Make the Add trades page a clear workspace for reviewing chart analysis, preparing a pre-market plan, and recording the current execution. Keep those as independent panels, with deliberate handoffs where the trader chooses to reuse reviewed information.

## Current product context

- `JournalEditor` records closed trades manually and imports closed trades from CSV.
- `ExecutionPlans` stores account-owned, versioned pre-market plans and strategy snapshots.
- `PlanImageWorkflow` stores private chart images and lets a trader review provider suggestions before applying them to a draft.
- `journalTrades` currently represents closed trades. `tradeExecutions` preserves individual fills, including partial MT5 fills.
- The MT5 connector imports supported closed positions. It does not place orders or import open positions.

The new workflow extends these models and preserves CSV and MT5 as separate import routes.

## Approved product decisions

- The Add trades page has three separate tabs: **AI review**, **Pre-market**, and **Current execution**. This is not a required sequence.
- A reviewed AI extraction may be carried into a pre-market plan only after the user chooses to do so.
- Execution can be recorded without a plan, or linked to an immutable committed plan version.
- Manual executions may remain open. They support multiple entry fills followed by multiple exit fills. All entries must precede the first exit; interleaved adds are not supported in this milestone.
- Fill actions must match the position direction: long entries are buys and exits are sells; short entries are sells and exits are buys.
- Open positions show remaining size and fill history. They do not show estimated unrealized P&L and enter realized performance summaries only after fully closing.

## Page structure and interaction

The page keeps its Add trades heading and selected-account control. A compact tab row shows **AI review**, **Pre-market**, and **Current execution**, with useful counts for reviews awaiting attention, plan drafts, and open positions. Each tab shows one full-width workspace; users can move between tabs in any order.

On desktop, the AI review workspace places the review list beside the selected chart and its editable suggestions. The pre-market workspace reuses the existing plan list and editor. The execution workspace places open positions and their fill history first, followed by closed executions. On phones, each tab shows one panel at a time and stacks its internal content; controls remain touch-sized and the existing fixed bottom navigation stays in view. The dark and light themes use the existing SidePrint tokens.

The panels have different structures for their work: a chart-review queue and evidence view, the existing plan editor, and an open-position list with an execution timeline. The UI does not use a forced step indicator or add a fourth manual-entry panel. CSV and MT5 import remain available through their existing routes.

### AI review

- Starting a review creates a private draft associated with the selected account and an `executionPlan` in an `ai_review` workflow stage. The existing plan-image storage and provider adapters handle uploads and analysis. Existing plans with no workflow stage are treated as `pre_market`.
- The user may select a strategy version as optional analysis context. The extraction remains strategy agnostic: strategy signal names are included only when supported by chart evidence.
- A completed analysis is persisted with the original image, provider, model, strategy version, usage when reported, and original suggestions. Its review status is `needs_review` until the user accepts, edits, or dismisses it.
- Suggestions remain unverified and editable in the review. Evidence and visible-versus-interpretation labels stay beside their fields. Editing or accepting a suggestion does not write to a plan; only **Use in pre-market** performs that handoff. AI output never changes a committed plan or execution automatically.
- **Use in pre-market** saves accepted values into the same editable plan draft and changes its workflow stage to `pre_market`. The original analysis and image stay linked as provenance. Dismissing a review preserves its history and removes it from the attention queue.
- If analysis fails, the review draft and image remain available for retry or manual planning. Users can create a pre-market plan without an AI review.

### Pre-market

- Reuse the existing execution-plan list, guided/quick editor, versioning, strategy selection, image evidence, and validation.
- Show plans for the selected account. Existing accountless plans may remain accessible through the existing plan workspace, but Add trades handoffs bind a plan to the selected account only on explicit user action.
- A plan must be committed before it can be pinned to an execution. Revisions create new immutable versions; they do not alter versions already linked to trades.
- **Start execution** carries instrument and direction context from the selected version. The user confirms these values and the target account before saving.

### Current execution

- Require a selected account. Let the user start a position manually, either from a committed plan version or without a plan.
- Opening a position requires at least one entry fill. Record individual UTC entry and exit fills with action, price, and lot size. Long entries are buys and exits are sells; short entries are sells and exits are buys. Multiple entries can be added while the position has no exit fills. Once the first exit is recorded, further entry fills are disabled. Retain the user-entered sequence for same-minute fills; do not fabricate finer timestamps.
- Reject an exit volume greater than the currently open volume. A position remains `open` while opened lots exceed exited lots; it becomes `closed` when the totals match within the existing lot reconciliation tolerance.
- Keep the fill history as the source for weighted-average entry and exit prices. `journalTrades.lots` represents total opened lots; remaining open lots are derived from the fill rows. A closed trade uses the existing instrument contract sizes and fee/swap semantics for net P&L.
- Commission and swap are stored as position-level totals and may be updated as costs become known. No market quote or unrealized valuation is introduced.
- Open positions are listed in Current execution with open lots, side, instrument, linked plan version when present, and fill timeline. They are excluded from closed-trade tables, calendar, equity curve, win rate, and realized P&L until fully closed. Closing a position makes it eligible for existing trade detail, reports, and realized summaries.
- Fill writes use an idempotency token so a retry cannot duplicate a manual fill. Existing records without a status or plan link remain closed and unlinked.

## Data flow and architecture

The browser composes the three workspaces. Domain code owns the position lifecycle, volume checks, fill aggregation, and closed-trade calculation. Convex adapters and functions enforce owner/account access, persist chart reviews and plan-stage transitions, and append execution fills. UI state does not grant authority.

Use the existing `executionPlans`, `planImages`, `planAnalysisRuns`, and strategy-version records for AI review and pre-market provenance. Add a workflow stage to plans and a review state to analysis runs so drafts can appear in the correct tab. On handoff, save the accepted values into the plan draft, preserving the original provider suggestions and strategy version.

Extend journal trade records with explicit `open`/`closed` state, optional exit summary fields for open positions, and an optional immutable plan-version reference. Continue using `tradeExecutions` for each fill. New mutations validate ownership, account consistency, direction, timestamp ordering, fill size, and the entry-before-exit rule. Existing rows are interpreted as closed during the additive migration. No existing account is reassigned.

The feature does not change the MT5 connector, automatic Trade Print generation, broker reconciliation, backtesting, live pricing, or order placement. A manual trade is not silently treated as MT5-sourced.

## Failure and recovery states

- AI review shows upload, provider configuration, analyzing, retryable failure, `needs_review`, accepted, and dismissed states. Provider output stays sanitized and user review remains required.
- The plan editor keeps its existing draft revision checks. Failed handoffs leave the review and plan draft intact.
- Execution fill validation errors identify the specific row and remaining volume. A failed save leaves the position and fills unchanged. Retrying a request with the same idempotency token has no duplicate effect.
- Loading, empty-account, no-review, no-plan, no-open-position, and no-closed-trade states have explicit next actions. All controls remain keyboard accessible with visible focus.

## Acceptance criteria

1. Add trades exposes three separate tabs and retains the selected account context. Each tab remains usable on desktop and mobile without horizontal page overflow.
2. A chart review persists its private image, provider/model provenance, strategy context, suggestions, and review state. A user can edit suggestions in the review or dismiss them without applying them to a plan.
3. Choosing **Use in pre-market** creates or updates an editable plan draft with the accepted values; original AI evidence remains attributable. Manual pre-market planning works without AI.
4. A user can start execution with no plan or pin it to a committed plan version owned by the same user and account. Later plan revisions do not change the pinned version.
5. A user can open a position, add several entry fills, then add partial exits. Over-closing and adding entries after exits begin are rejected. Remaining lots and status stay correct after each successful save.
6. Open positions remain out of realized P&L views. After all lots are closed, the weighted-average fill summary, fees, swap, trade details, and reports agree with existing trade calculation rules.
7. Existing closed trades, CSV imports, MT5 sync, strategy snapshots, and Trade Print ownership remain compatible.
8. Every query and mutation is account-owner scoped; private chart files remain private; no live orders or live prices are introduced.

## Implementation sequence

1. Add domain types and pure lifecycle rules for open/closed positions, ordered entry/exit fills, and weighted averages.
2. Extend Convex schema and account-owned functions for review stages, persisted pending analysis, trade status, plan-version links, idempotent fills, and position updates.
3. Extract or adapt the existing pre-market plan workspace for embedding in the Pre-market tab without duplicating plan validation or version behavior.
4. Build the three-tab Add trades composition with responsive, theme-aware AI review, plan, and execution workspaces.
5. Connect manual execution and existing closed-trade/report selectors while keeping open positions outside realized calculations.
6. Verify the rendered page at desktop, tablet, and phone widths, and verify schema/function synchronization only when separately authorized.

## References

- Product truth and design tokens: `PRODUCT.md`, `DESIGN.md`
- Current trade form and CSV import: `src/JournalEditor.tsx`, `src/application/tradeImport.ts`
- Current chart review and plans: `src/PlanImageWorkflow.tsx`, `src/ExecutionPlans.tsx`, `src/domain/executionPlan.ts`
- Trade calculations and execution persistence: `src/domain/trade.ts`, `src/lib/analytics.ts`, `convex/journal.ts`, `convex/schema.ts`
