# Post-trade Review with Execution Evidence

**Status:** Approved on 2026-12-07 and implemented on `feature/post-trade-review`. Matching schema and functions were synced to the authorized Convex development deployment `allanfoulo:rea:dev/allanfoulo` (`kindred-fly-71`) on 2026-12-14. Production was not targeted. The authenticated synthetic screenshot-only flow was exercised with GPT-5.6 Luna/OpenRouter and left as an unconfirmed draft. The MT5 route had no closed Prints in the selected Test account, so its attachment path remains unverified against a real imported trade.

## Goal

Create a post-trade review workflow separate from pre-market chart analysis. A trader can review an existing MT5-imported trade with an attached chart screenshot, or start from a chart screenshot and confirm a new journal trade. AI can identify visible trade markers and compare chart evidence with a selected immutable strategy version. It must not turn a visual estimate into a broker fact or decide whether the trader followed a strategy.

The feature is an extension of the existing authenticated Review workspace. It preserves the current plan-to-Print decision and self-reported review model. It does not add a second pre-market upload flow.

## Approaches considered

1. **Extend the current Review workspace with two post-trade intake routes (selected).** This keeps execution review beside the existing Trade Print and plan review tools while keeping pre-market setup intake separate. It also allows both screenshot routes to share private image storage, provider-neutral analysis, and review presentation.
2. **Add screenshot review directly to Add trades.** This would put execution evidence beside pre-market planning and manual execution entry, but makes post-trade review harder to distinguish from setup analysis and risks mixing source facts with AI suggestions.
3. **Create a trade immediately from every screenshot.** This is the shortest route, but a chart image often omits exact size, costs, or timestamps. Immediate creation would turn guesses into journal data and weaken provenance.

## User journeys

### Review an MT5 trade with a chart screenshot

1. In **Post-trade review**, select a closed trade already imported from MT5.
2. The app shows the imported instrument, direction, fills, costs, timestamps, and generated Trade Print as broker-sourced facts. The trader adds the chart screenshot corresponding to that execution. Entry and exit marker values come from MT5 fills; if their visual placement on the uploaded image cannot be mapped confidently, show the exact fills beside the image and label any image location as approximate.
3. The trader confirms the immutable strategy version to compare. If an explicit pre-market plan is linked, its strategy version is shown as the default context; the trader confirms it. Without a plan link, the trader selects a strategy version or proceeds without strategy comparison. A strategy association never creates or changes a plan link.
4. The selected image, strategy signal definitions, and only the selected trade's instrument, side, fill prices, and minute-level fill times are sent through the configured provider-neutral chart-analysis adapter. The result proposes visual locations for the known MT5 fills and returns evidence and uncertainty about whether strategy signals are visible, not visible, or uncertain. It does not invent or replace MT5 prices or times. Account names/IDs, broker identifiers, position costs, and connector credentials are not sent.
5. The trader can move, correct, accept, or dismiss the suggested annotations. The original image and MT5 execution facts remain unchanged. The trader then completes the existing self-reported review questions and takeaway.

### Review a trade from a screenshot only

1. Choose **Start from screenshot**, select a journal account, upload the chart image, and optionally select an immutable strategy version.
2. Analysis returns a draft with visible instrument, timeframe, direction, entry/exit candidates, approximate marker locations, evidence, and uncertainty. It can also identify selected strategy signals when the image supports them.
3. The user can edit the suggested markers and enter missing required execution facts. The draft cannot create a journal trade or appear as a completed Trade Print until the user explicitly confirms it.
4. Confirmation requires user-verified instrument, side, opened and closed quantities, entry and exit prices, entry and exit times, and commission and swap values (including explicit zero). The user may add multiple entry fills before exits and multiple partial exit fills, consistent with the existing execution lifecycle. Unclear values stay blank and block confirmation; AI does not fill them by assumption.
5. On confirmation, create a real manual journal trade, its execution fills, and a screenshot-origin Trade Print linked to the preserved image and analysis. Show the source as user-confirmed screenshot entry, never as MT5-verified. The trade then uses the same post-trade review and reflection flow as MT5 trades.

## AI findings and user review

- Keep the uploaded image, provider, model, immutable strategy-version reference, original analysis response, and user-reviewed corrections as separate provenance.
- Marker locations are normalized to image bounds. On MT5 records, values remain the imported fill facts and only visual placement is estimated. On screenshot-only drafts, both marker placement and extracted price/time are AI suggestions until user-confirmed.
- Strategy comparison is strategy-agnostic. The selected version supplies its own signal names and descriptions; the model does not assume ISX or any other named strategy.
- AI may describe whether each defined signal is visible, not visible, or uncertain and explain the evidence. It must not calculate an automatic rule-adherence score or answer the existing self-reported adherence questions.
- Selecting a strategy version does not link a plan. Plan-to-Print association remains a separate explicit, version-pinned user decision under M4.
- Broker fields and fills on an MT5 trade are read-only. AI output cannot edit or replace them.

## Persistence and architecture

Use the existing provider-neutral chart-analysis contract, private Convex image storage, owner checks, strategy-version snapshots, journal fill model, Trade Print artifacts, and Print review records where their semantics fit. Keep new workflow rules in typed domain/application code; React renders and collects decisions, while Convex enforces owner/account authorization and transaction boundaries.

Add an owner-scoped post-trade intake/evidence record with an explicit execution source (`mt5` or `screenshot`), status, optional MT5 trade/Print references, private image reference, selected strategy version, analysis provenance, and user-confirmed annotations. The screenshot-only record stays a draft until confirmation. Confirming it transactionally creates the journal trade, all confirmed execution fills, and a Trade Print with explicit screenshot provenance. Do not reuse the existing `mt5` origin for manual screenshot records or retroactively guess origins for older records.

For the MT5 route, evidence attaches to the selected existing trade/Print; it does not create a second trade or duplicate its broker fills. Append new analysis/review versions when the user retries analysis or revises accepted annotations. Keep original analysis and image available to the owner. Preserve existing minute-precision UTC rules and label any screenshot-derived timestamp that the user cannot verify as approximate.

All protected reads/actions/mutations derive the owner from authenticated server context. Validate account, trade, Print, image, strategy version, and plan-version ownership server-side. Keep uploaded images private. Before analysis, disclose that the selected image and strategy context are sent to the selected provider; for MT5 comparisons, also disclose that instrument, side, fill prices, and minute-level fill times are included. Provider disclosure, usage reporting, error handling, and key storage follow the existing chart-analysis integration. No provider credential or raw private trade data is logged.

## Interface and states

Use the existing **Review** navigation destination as the separate post-trade area; do not add a duplicate destination. Keep the existing deterministic review queue and M4 plan decisions available. Add clear entry choices for **MT5 trade + screenshot** and **Screenshot only**. The work area separates execution facts, chart evidence, AI suggestions, strategy observations, and the user's reflection. Keep the route behind `VITE_PRINT_REVIEWS_ENABLED`; expose it only when the matching Convex schema and functions are available.

Provide explicit loading, empty, upload, analysis, retryable error, needs-confirmation, accepted, and dismissed states. A failed analysis leaves the private image and draft intact. If required screenshot-only facts are missing, state which fields need confirmation and preserve the draft. At phone widths, the two routes and evidence/review sections stack in reading order with the current fixed bottom navigation behavior. Every upload, marker edit, strategy choice, confirmation, and review control remains keyboard accessible and labeled in both themes.

## Acceptance criteria

1. Pre-market chart analysis continues to describe a proposed setup; it is not presented as execution evidence.
2. An MT5 trade can receive private chart evidence and estimated visual placement for its source-derived fills without changing broker-derived fills, prices, costs, or timestamps.
3. Screenshot-only analysis creates a draft only. No trade, fill, or completed Print is written before explicit user confirmation of every required execution fact.
4. Confirming a screenshot-only draft creates one owner/account-scoped manual trade, its confirmed fills, and a Trade Print whose origin explicitly identifies screenshot entry.
5. Partial entries followed by partial exits retain the existing lifecycle rule; over-closing and adding entries after exits begin remain invalid.
6. Screenshot-only AI markers and signal observations are editable suggestions with provenance. MT5 marker values remain exact imported facts while their image placement may be labeled approximate. The original image and analysis remain available, and user corrections do not overwrite MT5 facts.
7. Strategy comparison uses the explicitly selected immutable strategy version. Plan linking remains separate and user-confirmed; AI never answers self-reported adherence.
8. Existing MT5 Trade Prints, M4 review versions, account ownership, private image access, UTC/minute precision, reports, and real-versus-simulated separation remain intact.
9. Desktop and phone layouts clearly distinguish broker facts, user-confirmed screenshot facts, AI suggestions, and user-authored review.

## Implementation sequence

1. Add domain types for post-trade evidence source, reviewable annotations, signal observations, and draft confirmation validation.
2. Add authenticated Convex persistence/actions for evidence upload, provider analysis, MT5 attachment, screenshot-only draft save, and atomic screenshot-only confirmation.
3. Extend chart-analysis provider prompts and validation with execution-marker and selected-strategy observations while retaining strict parsing and uncertainty.
4. Extend the Review workspace with the two intake routes and separate source/AI/user layers, reusing current Trade Print and M4 review components.
5. Build on the separate `feature/trade-entry-flow` work, which adds the manual open-position lifecycle and scale-in-before-scale-out rules used by screenshot-only confirmation.
6. Verification on 2026-12-14: 76 configured Node tests passed; app, Node/Vite configuration, and Convex TypeScript no-emit checks passed; Vite production bundling passed to a temporary output directory. An authenticated browser walkthrough exercised the review queue, screenshot-only draft upload, strategy-free OpenRouter analysis, and the MT5 route's empty state. The screenshot-only draft stayed unconfirmed and the journal trade count did not change. Deployment status above describes the development target only; production was not changed.

## References

- [`2026-11-14-sideprint-m4-review-design.md`](2026-11-14-sideprint-m4-review-design.md)
- [`2026-11-17-image-assisted-plan-design.md`](2026-11-17-image-assisted-plan-design.md)
- [`2026-12-06-trade-entry-flow-design.md`](2026-12-06-trade-entry-flow-design.md)
- [`src/domain/chartAnalysis.ts`](../../../src/domain/chartAnalysis.ts)
- [`convex/schema.ts`](../../../convex/schema.ts)
