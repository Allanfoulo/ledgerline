# Private chart image storage with Cloudflare R2

## Status

Implemented locally on `feature/r2-private-chart-images`. The change has not been synced to Convex or deployed. R2 credentials and bucket CORS are not configured in the development deployment, so an end-to-end upload and OpenRouter analysis have not yet been run.

## Storage boundary

New pre-market plan images and post-trade chart uploads are stored in a private Cloudflare R2 bucket. The browser receives a server-generated, five-minute presigned PUT URL for a random staging key. The URL binds the image Content-Type. After upload, a signed-in Convex action downloads the image, checks its size, media type, and file signature, copies the verified original to a separate final key, saves the private JPEG preview, deletes the staging object, then commits final object keys to the owner-scoped Convex record. Reusing a still-valid upload URL cannot change the attached evidence.

Image reads pass through owner-checked Convex actions, and draft removal is an owner-checked Convex mutation that schedules deletion of its private R2 objects. A browser never receives R2 credentials or a persistent object URL. The selected chart is sent to the configured analysis provider only when the user explicitly starts chart analysis. The current requested provider/model is OpenRouter `openai/gpt-5.6-luna`; no Gemma call is part of this flow.

Existing plan and post-trade images stored in Convex File Storage remain readable. New screenshot-origin Trade Prints point to their R2 preview. MT5 chart captures and strategy examples continue to use their existing Convex storage flows.

An unattached upload reservation expires after one hour. Its scheduled cleanup action removes the staging, original, and preview objects, then clears the reservation. Staging keys also have a separate cleanup scheduled after ten minutes. The 8 MB original-file limit is checked by Convex after the direct upload, so the UI rejects oversized files before upload and the server deletes any oversized staged object. Post-trade uploads cap active reservations at five per review. Draft removal commits the database deletion first and schedules R2 cleanup after that transaction, so a storage outage cannot leave a visible image record pointing to missing data.

## Development setup

Create a private R2 bucket and an R2 API token scoped to that bucket with object read and write permissions. In the **Convex development deployment** environment settings, add these values directly; do not place secrets in `.env.local`, source control, or chat:

| Variable | Value |
| --- | --- |
| `R2_ACCOUNT_ID` | Cloudflare account ID used by the S3 endpoint |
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
      "https://ledgerlinejournal.netlify.app"
    ],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type"],
    "MaxAgeSeconds": 300
  }
]
```

Add the exact Netlify deploy-preview origin when testing a preview; do not rely on a wildcard. Presigned requests use the account S3 API endpoint (`<account-id>.r2.cloudflarestorage.com`), not a public bucket or custom domain. Cloudflare documents the [aws4fetch signing flow](https://developers.cloudflare.com/r2/examples/aws/aws4fetch/), [presigned URL behavior](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), and [bucket CORS rules](https://developers.cloudflare.com/r2/buckets/cors/).

## Verification still required

After setting the development secrets and CORS origins, sync this branch to the configured development deployment, open the app on an allowed origin, upload one chart to a draft plan and one to a post-trade review, confirm both appear in the private preview, then explicitly run OpenRouter analysis with `openai/gpt-5.6-luna`. Verify the saved post-trade image remains visible in the resulting Trade Print. No production sync or deployment is implied by this document.
