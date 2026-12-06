# OpenRouter chart analysis and AI Calibration

**Status:** Implemented locally on `feature/openrouter-calibration`; Convex deployment and live-provider verification remain pending.

## Purpose

Use OpenRouter's GPT-5.6 Luna to analyze user-uploaded pre-market chart images in SidePrint's existing strategy-agnostic execution-plan workflow. Give the journal's super-admin a private place to manage the shared provider key and review usage.

## User flow

1. An authenticated user uploads a chart and explicitly chooses Analyze, as in the current workflow. SidePrint sends the chart and optional strategy context to the selected provider, then presents editable suggestions with the existing evidence and uncertainty labels. Analysis does not submit trades or alter committed plans.
2. OpenRouter is added to the provider-neutral catalog with model ID `openai/gpt-5.6-luna`. Existing providers remain selectable; SidePrint never silently falls back to another provider.
3. The super-admin opens AI Calibration to replace or remove the shared OpenRouter key. A replacement is validated with OpenRouter before it is encrypted and stored. The plaintext key is write-only and never returned to the browser.
4. AI Calibration separates OpenRouter key-level spend and configured budget from SidePrint's own analysis runs. It shows available daily, weekly, and monthly usage/budget fields, plus per-run model, timestamp, input/output tokens, and reported cost. Missing usage fields are shown as unavailable, not zero.

## Authorization and data boundaries

- Add a single configured super-admin identity using Convex environment variable `SUPER_ADMIN_EMAIL`. Normalize and compare against the authenticated Convex user's stored email on the server. The UI may hide the page from other users, but every calibration query/action independently enforces the same check.
- Store the shared OpenRouter credential separately from user-owned `providerKeys`, encrypted with the existing `JOURNAL_ENCRYPTION_KEY` AES-GCM mechanism and authenticated associated data. Do not log, return, or put it in browser storage.
- Only the super-admin can read key status, replace/remove the shared key, or see global usage. Signed-in users can use the configured provider in chart analysis. User chart and strategy ownership checks remain unchanged.
- Save OpenRouter response usage with analysis provenance when present. Aggregate application runs in an admin-only query. Keep the OpenRouter key's account-wide usage as a separate source because it may include activity outside SidePrint.
- Provider HTTP and OpenRouter response parsing stay in the backend adapter; domain parsing remains provider-neutral. Keep API key setup and future provider additions at the integration boundary.

## Provider request and failure behavior

- Use OpenRouter's chat completions endpoint with the image as a base64 data URL, the current extraction prompt, and the selected model ID. Keep the shared `ChartAnalysisDraft` contract and strict parser.
- Bound request time and response size. Return actionable but sanitized errors for invalid key, unavailable model/service, request rejection, timeout, or malformed suggestions. Do not expose provider response bodies or secrets to clients.
- Validate the key before replacing the active key so a bad replacement does not disable the last working configuration. Do not retry a billable request automatically or switch providers without the user's explicit choice.
- Record actual usage/cost reported by OpenRouter; do not estimate cost from static model prices.

## AI Calibration screen

- Add a dedicated navigation entry visible only when the backend confirms super-admin access.
- Show OpenRouter configuration state, fixed model ID, masked key label when available, last successful validation time, and a password input for key rotation/removal.
- Show key-level spend, remaining limit, reset interval, and daily/weekly/monthly fields returned by OpenRouter, alongside SidePrint's own analysis count, tokens, cost, and recent runs.
- Include loading, empty, unavailable, and error states. Never present absent provider metrics as zero or imply that SidePrint sees OpenRouter activity unrelated to the configured key.
- Use the existing dark/light theme tokens, keyboard-accessible controls, and responsive panels.

## Schema and migration

- Add an app-level encrypted provider configuration record for the shared key, update timestamp, and updating admin ID.
- Extend analysis-run records with optional input-token, output-token, total-token, cost, and provider generation identifiers; older runs remain valid and display missing metrics as unavailable.
- Keep the change additive and compatible with existing Google provider keys and saved analysis provenance.

## Acceptance and verification

- A non-admin cannot invoke any calibration query or mutation even if calling Convex directly; an unauthenticated user cannot access calibration or chart analysis.
- The configured admin can save, validate, rotate, and remove the OpenRouter key. Invalid replacement keys preserve the current active key. Plaintext is never returned, logged, or saved in the browser.
- GPT-5.6 Luna accepts the image request and valid structured output is parsed into editable suggestions; provider errors and malformed responses leave the user's manual plan draft intact.
- Analysis provenance and available usage metrics persist; aggregate data is admin-only; pre-existing runs remain readable.
- Run focused tests, `npm test`, and `npm run build`. Deploy Convex or publish a preview only after separately requested.

## References

- [OpenRouter GPT-5.6 Luna model](https://openrouter.ai/openai/gpt-5.6-luna)
- [OpenRouter image understanding request format](https://openrouter.ai/blog/tutorials/send-image-to-llm/)
- [OpenRouter current API key and usage endpoint](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)
