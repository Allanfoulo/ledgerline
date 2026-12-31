# Private chart image storage with Cloudflare R2

## Status

Implemented on `feature/r2-private-chart-images` and synced to the configured Convex development deployment. Production has not been changed. The development deployment has all four R2 variables; the account setting accepts either the bare Cloudflare account ID or its standard R2 S3 endpoint. A synthetic pre-market image completed the R2 upload and preview readback, and OpenRouter `openai/gpt-5.6-luna` returned a validated suggestion.

## Storage boundary

New pre-market plan images and post-trade chart uploads are stored in a private Cloudflare R2 bucket. The browser receives a server-generated, five-minute presigned PUT URL for a random staging key. The URL binds the image Content-Type. After upload, a signed-in Convex action downloads the image, checks its size, media type, and file signature, copies the verified original to a separate final key, saves the private JPEG preview, deletes the staging object, then commits final object keys to the owner-scoped Convex record. Reusing a still-valid upload URL cannot change the attached evidence.

Image reads pass through owner-checked Convex actions, and draft removal is an owner-checked Convex mutation that schedules deletion of its private R2 objects. A browser never receives R2 credentials or a persistent object URL. The selected chart is sent to the configured analysis provider only when the user explicitly starts chart analysis. The current requested provider/model is OpenRouter `openai/gpt-5.6-luna`; no Gemma call is part of this flow.

Existing plan and post-trade images stored in Convex File Storage remain readable. New screenshot-origin Trade Prints point to their R2 preview. MT5 chart captures and strategy examples continue to use their existing Convex storage flows.

An unattached upload reservation expires after one hour. Its scheduled cleanup action removes the staging, original, and preview objects, then clears the reservation. Staging keys also have a separate cleanup scheduled after ten minutes. The 8 MB original-file limit is checked by Convex after the direct upload, so the UI rejects oversized files before upload and the server deletes any oversized staged object. Post-trade uploads cap active reservations at five per review. Draft removal commits the database deletion first and schedules R2 cleanup after that transaction, so a storage outage cannot leave a visible image record pointing to missing data.

## Development setup

Create a private R2 bucket and an R2 API token scoped to that bucket with object read and write permissions. In the **Convex development deployment** environment settings, add these values directly; do not place secrets in `.env.local`, source control, or chat:

| Variable | Value |
| --- | --- |
| `R2_ACCOUNT_ID` | Cloudflare account ID, or the standard `https://<account-id>.r2.cloudflarestorage.com` endpoint |
| `R2_BUCKET_NAME` | Private chart image bucket name |
| `R2_ACCESS_KEY_ID` | Access key ID for the bucket-scoped R2 token |
| `R2_SECRET_ACCESS_KEY` | Secret access key for that token |

Configure bucket CORS to allow browser uploads from the origins you actually use. For local development and the public app, a starting rule is:

```json
[
  {
    "AllowedOrigins": [
      "http://localhost:5174",
      "http://127.0.0.1:5174",
      "http://localhost:5175",
      "http://127.0.0.1:5175",
      "https://sideprint.netlify.app"
    ],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type"],
    "MaxAgeSeconds": 300
  }
]
```

Add the exact Netlify deploy-preview origin when testing a preview; do not rely on a wildcard. Presigned requests use the account S3 API endpoint (`<account-id>.r2.cloudflarestorage.com`), not a public bucket or custom domain. Cloudflare documents the [aws4fetch signing flow](https://developers.cloudflare.com/r2/examples/aws/aws4fetch/), [presigned URL behavior](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), and [bucket CORS rules](https://developers.cloudflare.com/r2/buckets/cors/).

## Verification status

An earlier authenticated development API walkthrough verified R2 CORS and an OpenRouter `openai/gpt-5.6-luna` pre-market plan-image analysis. R2 returned HTTP 204 for `PUT` with `Content-Type` from `http://localhost:5174` and `https://sideprint.netlify.app`; staging upload, server-side final copy, and owner-checked JPEG preview readback succeeded. The pre-market image returned one validated suggestion. Its temporary image was removed and the draft's prior image count was restored. On 2026-12-15, BrowserAct also verified the local feature branch at `http://localhost:5175`: the synthetic chart uploaded and its private preview rendered, then the test attachment was removed and the existing chart remained. The older app on port 5174 was not used for that UI walkthrough.

On 2026-12-15, a read-only BrowserAct walkthrough opened the Test account's existing screenshot-only draft and confirmed its attached 1600×760 preview rendered through the owner-checked image action. The account had no closed MT5 Trade Prints available. This existing-draft preview does not verify a new R2 post-trade upload or a screenshot-origin Trade Print; no journal records or attachments were changed during this check.

On 2026-12-15, the PR branch was built with Trade Prints and Review enabled against the existing Convex development deployment, then published as a separate manual Netlify Drop at `https://dancing-longma-2bda8a.netlify.app`. BrowserAct signed into the Test account and verified the Review route, existing screenshot draft, and MT5 intake route. The old screenshot predates the R2 change and is a legacy-storage readback. An isolated upload probe from this exact Drop origin initially received HTTP 403 on the R2 CORS preflight, before any image bytes reached the bucket; no image was attached. The production site was not changed.

After the Drop origin was added to bucket CORS, the preflight and staging PUT succeeded. The server rejected the intentionally invalid probe bytes and discarded that reservation. A separate synthetic 1200×650 chart was attached to a new screenshot-only draft in the Test account. The app reported private file storage and rendered the preview. The closed-trade count remained one. This verifies a new R2-backed post-trade screenshot upload and preview from the manual Drop origin.

Automated R2 regressions were added under `tests/`: the post-trade suite covers reservation, signed upload, verified original/preview storage, staging removal, owner-only readback, invalid-image cleanup and expiry cleanup; existing plan-image tests now exercise the R2 path too. `npm test` passes all 79 tests. The suite uses synthetic R2 settings and a mocked transport.

On 2026-12-15, one OpenRouter chart-analysis request using `openai/gpt-5.6-luna` ran against that synthetic draft with “No strategy” selected. It recorded 1,673 tokens and returned no entry, exit or signal markers, and no strategy signal observations. The result remains in “Needs review”; it was not accepted, and no execution fills or trade confirmation were saved. The screenshot-only draft remains unconfirmed for inspection.

Still unverified: the Test account has no closed MT5 Trade Prints available, so an MT5-linked screenshot attachment and the resulting Trade Print preview could not be exercised. The Netlify Drop remains separate from the production site; no production sync or deploy occurred.

## M5-based release review (2026-12-31)

The R2 changes were applied to the reviewed M5 branch. The combined `npm test` suite passes 83/83, app and Node TypeScript no-emit checks pass, and the Vite production build passes with the existing chunk advisories. The combined branch has not been synced to Convex or deployed. Authenticated visual review remains pending because this session has no available browser surface.
