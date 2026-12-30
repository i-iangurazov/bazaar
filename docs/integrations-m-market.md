# M-маркет Integration

## First connection

Open Integrations → MMarket → Connection. Register with the marketplace if needed. Save the seller token and match each participating store to its branch ID. Unsaved IDs survive the token refresh. A duplicate ID or a concurrent mapping change requires review. Saving settings checks the Bazaar configuration only. Credentials and seller ownership still need a provider-side check.

Open Catalog, prepare the selection, then review the remaining exceptions. Start with the largest brand groups where a confirmation is the final missing decision. Open an individual draft to check its category path or replace its channel photo. New water meters cannot use a detector category. For a repeat review only, an unchanged draft already sent under that category can retain it for the same SKU and branches. The operator must review the mismatch and explicitly confirm retention before confirming the full import. This does not correct the marketplace taxonomy or establish moderation.

## Prerequisites

Before export, each product must satisfy all required fields from the M-маркет import contract:

- `sku`: non-empty and unique in export payload.
- One listing belongs to an organization and a product. The integration reads store membership and stock from Bazaar. New offers require an explicit selection and positive stock. A previously exported SKU and branch with an exact recorded zero remains in the repeat preview with that zero. Missing, negative, detached or mismatched records remain blocked. Store filters never scope the outgoing request.
- `name`: 7-250 characters.
- `price` is the exact Bazaar retail price when enabled and set, then the store price or the base price. No percentage or flat charge applies. A missing price blocks the item.
- `category`: non-empty.
- `description`: at least 50 characters.
- `images`: One or more direct image URLs (provider clarification, 2026-12-17) ending in `.jpg`, `.png`, or `.webp`.
- `stock`: generated per mapped store as `{ branch_id, quantity }`.
- `specs`: required. Type, color, manufacturer and model come from the saved MMarket listing.
  - Internal attribute `key` in Bazaar may remain technical (latin).
  - Outgoing M-маркет spec key is taken from attribute `labelRu` (for example, `Тип`, `Цвет`).

Optional fields are omitted if absent (`discount`, `similar_products_sku`) and are never sent as `null`.

## Branch review

Review covers every mapped store independently of search and filters. A product in six stores is one channel listing with six distinct offers. The totals for items, branch offers, selected offers and eligible offers answer different questions. Keep a single unmodified price per SKU and exact quantities per branch. Resolve different prices, missing prices, ambiguous variants, stale drafts, unresolved photo checks and quantities that would be truncated before sending. Do not choose a store price by order or aggregate different stores.

Use a complete statement of the seller catalog, including listings created outside Bazaar. The operator must verify the organization, seller account, export time and coverage. Use a UTF-8 comma, semicolon or tab-separated report with seller SKU, branch ID, quantity and price (for example `sku,branch_id,quantity,price`). Supported RU, KG and EN labels can appear in any order. Preserve identifiers as text, with one row per pair, integer quantities and prices with up to two decimal places. Do not substitute the marketplace article number for the seller SKU. The limits are 10,000 pairs and 1 MiB. Use a fresh file (up to 30 minutes) captured after the last relevant attempt. File modification time cannot prove the source or completeness of the file. This is a manual attestation. For a first import with no history, an explicitly confirmed empty seller account is allowed.

Check added, changed, unchanged and omitted pairs. The server checks recorded sends as well as seller data. An omitted offer can lose availability. Resolve omissions or uncertain earlier sends and repeat review before confirming, even for ready-only export. If identity, branch mappings, content or commercial data change, request a fresh preview. The review itself does not send to the seller or upload photos. It cannot establish moderation. A submission can update remote price and availability and requires separate, explicit approval of the full payload.

Local preparation resumes from the current operator’s browser checkpoint when available. An explicitly approved AI selection is saved as a background job for that operator and organization. The worker checks the latest permission, consent and listing revision before each request. Progress is restored after navigation. Cancel stops pending items and allows in-flight calls to settle. Retry only affected items with new consent. An ambiguous provider call is held for review rather than repeated automatically. After a delivery timeout or ambiguous result, check the seller portal, obtain a new complete statement and reconcile before retrying. Do not retry a send automatically.

## Draft preparation

Drafts are scoped to the organization and accessible mapped stores. Draft actions never change product cards, inclusion, prices, stock, or the export queue.

- The server uses a checked-in snapshot of the [public MMarket v2 tree](https://mmarket.kg/api/categories/?depth=6&version=2). Run `node scripts/refresh-mmarket-categories.mjs` from the repository root to refresh it and review the diff before release. The script validates the hierarchy before replacing the file. The application never contacts the seller service to fill a category.
- The picker searches full paths and saves the terminal category ID with its original name. Ambiguous labels require an explicit choice. A matching storefront category and a complete organization attribute template are separate checks. Neither guarantees moderation. Export reads the checked category from the listing.
- Use the category action to fill blank categories from saved evidence. Use the manufacturer action to choose one brand and select up to 150 SKUs. Enter a verified manufacturer or explicitly confirm the trade brand after checking each item. The latter records a separate `confirmed-brand` decision with the operator and time. Existing values, unresolved photo discrepancies, stale drafts and active AI jobs are excluded. A changed selection fails atomically and must be reloaded.
- Local preparation can use an explicit, consistent trade brand declaration from the source attributes or a labelled line in the product text. The draft records the original evidence as `source-brand`. A name suffix repeated by an older AI review remains a hint. Keep conflicting declarations open for review. A brand discrepancy still allows a size or colour explicitly given in the title to fill a blank.
- Compare readiness on the same set of products and mapped branches before and after preparation. Count ready products separately from product–branch pairs. A new draft exposes field-level problems previously counted only as a missing draft. Problems can overlap. On an isolated 1,281-product replay, readiness rose from 100 to 112 products and from 159 to 182 pairs. A second run made no changes. These counts measure local validation only.
- The draft service supplies the four base characteristics for documented public leaves listed in `mMarketDraftTemplates.ts`. It checks both the unique name and ID. A local template takes precedence, even when partial or disabled. No local attribute definitions or export templates are created or repaired here.
- To investigate an unknown maker without contacting the merchant, compare the original photo with the manufacturer's own model page or technical sheet. Check the article number and the variant (size, rating, construction). Hold ambiguous items for review. A retailer listing, barcode prefix or matching logo alone is insufficient. Resolve any photo discrepancy against the exact source before confirmation.
- In a draft, expand manufacturer verification. Compare the legible maker line on the product label or the official model page with the exact variant. Enter the manufacturer, attach a direct HTTPS reference, confirm the match and save. Bazaar stores the operator, date, URL, model, variant, category and source hash in the draft. The editor invalidates verification on identity changes. A batch may confirm a named manufacturer for explicitly selected, same-brand, exact variants with individual document references.
- The draft filters distinguish a missing manufacturer from other content problems. An exact match in the accessible draft catalog can suggest a manufacturer or an alternate photo. Different sizes or ratings in the same model family appear for comparison only. A replacement photo needs a new check after saving. No background seller lookup runs.
- To check supplier data, download the CSV template for the filtered eligible drafts. Keep brand, model, full variant name and any barcode intact. Complete manufacturer and sourceUrl for the variants with documented sources. Load the UTF-8 file (up to 2 MB and 10,000 rows) in the browser. The comparison keeps leading zeros and rejects mismatching codes. Conflicting manufacturers require review. The file stays in the tab. Only the individual draft save persists accepted fields and evidence.
- These filters cover draft content. Check all mapped branches separately before deciding on export. The seller portal is the source for moderation status.

## After a full import

1. Open History and inspect the receipt. Receipt totals count warnings separately from affected products. A single listing can have several warnings. A receipt acknowledges transport only.
2. Expand unmatched categories to see which merchant categories await marketplace mapping. For unknown fields or values, check the assigned category first. An authorized operator can request the category guide for a known ID from this receipt. This optional GET supplies suggestions, never a whitelist. It does not run on page load. If unavailable, check the seller portal.
3. Use Moderation to compare a seller report locally. The report needs seller SKU and status, with an optional reason. A complete combined report can serve both checks independently. A rejected row links back to a catalog search for the exact seller SKU. Keep leading zeroes and case. Use explicit decisions such as `approved`, `rejected` and `pending`. Ambiguous acknowledgements, missing, extra and conflicting SKUs remain separate. A status alone cannot establish quantities or completeness. Old imports with incomplete SKU evidence require manual verification.
4. Correct the isolated listing. Obtain a fresh, complete seller statement and review all mapped branches again before a new full import. An omitted prior branch offer can lose availability. Resolve omissions with the merchant before sending. Never retry automatically.

### Resolve moderation with BAAM

Open Moderation for the latest completed import or choose the original import in History. Paste seller rows, upload CSV/TSV, or select a common decision and enter one exact seller SKU per line with the moderator's comment. The comparison stays in the open dialog. Closing it requires repeating the comparison. Saved draft edits persist. Decisions come from the seller report. This tool does not poll the marketplace.

Choose BAAM on rejected rows. It uses local rules and the existing category catalog, with up to 50 listings per page. Review each variant before applying a replacement cover or category to the selected drafts. Matching file keys are hints, not evidence that a replacement fits every variant. Check ambiguous comments in the individual editor. For deactivations the operator can copy a question containing the affected SKUs. Nothing is sent automatically.

For a category rejection paste four tab-separated columns in the order seller SKU, status, rejection reason, seller category. Use a header for reordered columns. BAAM compares the reported label to the current draft path and the category name stored with that SKU in the selected import. Older receipts without this field display an unknown value. A group warning such as `NO_CATEGORY_V2` does not identify the individual SKU. Verify the assignment with the import number and the exact seller SKU before changing a valid draft.

The [import contract](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532) uses the string `category`. Keep local tree IDs out of the payload. A shared noun or a similar listing does not justify treating a welded valve as a mixer accessory or a pipe tee as an electrical splitter. Preserve previously exported, unchanged mixer-accessory assignments only with explicit review of the exact existing branch set.

Saving requires a matching import, organization, product ID, current SKU and draft revision. Conflicting or stale selections roll back together. Recheck the edited drafts, including photo review. Saving a draft neither removes previous photos in the seller portal nor changes the moderation decision.

### Offline release checks

A six-branch replay compared two preparations of the same isolated snapshot. Of 5,118 products, 1,572 had stock and photo data. Of these, 1,294 had no missing or conflicting price flag. The starting snapshot passed 100 listings and 159 offers. The earlier preparation passed 112 and 182. The revised preparation passed 114 and 184. A second pass made zero changes. Source table checksums matched across both passes.

On a separate disposable clone, simulating explicit merchant approval of 84 brand suggestions across eight groups produced 198 listings and 370 offers. These are hypothetical decisions, outside the verified result. No customer approvals were recorded.

A synthetic combined report for the 81 previous SKUs and 135 offers reproduced 79 accepted and two rejected decisions. Before the repeat-review change both export modes stayed blocked because two prior offers would disappear (incompatible category and no remaining stock in one branch). No transmission was attempted.

After the change, a six-branch offline replay retained all 135 prior pairs and added 27. The preview contained 102 distinct SKUs and 162 pairs, with one recorded zero and one category requiring a decision. The comparison file was reconstructed locally from history and the copied source, so it does not verify live marketplace data. All 162 prices and quantities matched the copy, the source checksums stayed unchanged and no export job was created. In the Russian light theme at 1280 × 720 and 390 × 844, retaining the old category enabled the separate final confirmation. Sending remained disabled. Other themes and translations were not visually checked in this replay.

With explicit consent, photo analysis flags a watermark, a superimposed logo or an uncertain overlay on the first image for review. Physical packaging marks can remain. Existing complete drafts can be screened individually. A local readiness count does not imply every photo has undergone this optional inspection. Offline tests used simulated vision responses.

The stored receipt exercised warning handling. Category GET responses and CSV moderation decisions were simulated. A live guide response, actual moderation and a subsequent authorized update remain separate release checks.

## AI batch preparation and provider accounting

Select a trial batch (up to ten products), products with a photo, price and stock, all eligible products with photos, or the current selection (up to 5,000 per job). Missing categories never exclude an otherwise eligible photo from the priority selection. Confirm transmission to the AI provider to start. The status and issue filter are available after reopening the catalog. Unknown or conflicting facts still require verification. A successful AI job records generated listing content, which must pass the separate readiness checks before selection for export.

When the only open check is an unreadable marking, a previously automated listing can receive one separately confirmed label recheck, even with all fields filled. The new reading keeps the prior evidence. Check the reason next to the item, then use the pencil to edit the marketplace draft if the label is still unclear. Explicit mismatches stay open for review.

The provider reads the first photo and an optional enlarged crop. Remote label reads have a minimum timeout of 12 seconds. A successful observation may be reused for 30 minutes in the same worker and organization when the prepared image bytes, provider configuration, prompt and schema match exactly. Consent is rechecked for every listing, which retains its own subscription operation and source checks. The vendor budget records actual provider calls. Explicit DN labels and model or rating conflicts are checked against the listing's source name before marking it ready.

With `AI_PROVIDER=auto` and an OpenAI key, MMarket uses the supported, priced `gpt-5.4-mini-2026-03-17` model for its structured listing observations. Explicit `AI_PROVIDER=deepseek` remains supported, and explicit OpenAI requires its own key. Other AI features keep their existing provider rules. The MMarket OpenAI route reserves the existing AI vendor budget before dispatch and settles actual input/output consumption at the published standard-tier rates, without changing plan allowances or customer prices. A missing provider, budget exhaustion or revoked consent stops the batch. Never retry an ambiguous dispatch automatically.

The recovery schedule includes the dedicated MMarket AI runner. Its additive migration creates the job and item tables. When preparing an authorized deployment, migrate first, verify permissions and the active provider configuration, check recovery and synthetic data, then enable the release. If rolling back, cancel pending photo jobs and wait for in-flight outcomes, stop seller submissions, restore the previous application version, and preserve the additive tables and listing/export history. A code rollback does not undo remote seller changes. Reconcile the live seller statement before any separately authorized real submission.

## Photo previews and export

In the MMarket integration, select the product thumbnail to see its outgoing category and square JPEG copies. This step does not send the catalog. Export also prepares these copies automatically, including when nobody opened the preview. The cover comes first. Bazaar honours camera orientation and fits each full image onto a white 1200 × 1200 canvas. This conversion preserves source photos and business records in Bazaar.

Preflight checks distinct direct URLs. The worker verifies the actual raster and requires at least one rendered image and removes duplicates without padding. If a photo fails to load, decode or save to public HTTPS storage, the worker stops before the marketplace request. The job report identifies the SKU and, where applicable, the photo number. Correct the input in Bazaar and check the preview again. Managed copies live in the organization’s dedicated `products/mmarket-v1` prefix. Mutable external URLs are read again at export.

For an existing listing, the [MMarket import guide](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532) requires removal of previous images before importing replacements. Bazaar does not delete remote photos. The outgoing category is a name. Check the seller portal for the actual classification and moderation result. A completed import alone does not establish either.

## Specs Catalog (M-маркет API)

M-маркет treats `specs` as required key/value characteristics.

- Available keys per category are provided by M-маркет catalog APIs.
- Available values per key are provided by M-маркет catalog APIs.
- Both APIs support filtering by `?name=...` (example: `?name=Память`).
- If a value is missing in catalog, it can be submitted as a new value.
- If a key is missing for a category, it can be submitted for review and later added by M-маркет.

### Isolation and user flow

In Integrations → MMarket → Catalog, filter by branch, readiness or issue. Selecting Prepare creates missing listings and fills empty fields in untouched ones using local title facts and exact documented references. It preserves previous edits and pending reviews. A pencil opens a single listing. Images and titles inherit from the product until overridden. Clear the override to restore inheritance. Changing the image set invalidates the old photo review. Preparation is separate from branch inclusion and sending.

- The catalog includes active mapped items with zero or unknown stock so they can be prepared ahead of time. The branch check considers available stock only. A dash denotes unavailable information.
- The marketplace content is stored in MMarketDraft. Do not update products, inventory, prices, attribute definitions, variants or other integrations. Legacy description jobs with source M_MARKET are rejected at creation and processing.
- Prepare uses the existing draft editor, brand review and separate opt-in for AI. A photo, a generated text or a brand match alone cannot certify a manufacturer. A local category with extra required fields outside the four supported keys blocks export until reviewed.
- The readiness buttons and issue filter follow [Akeneo's channel readiness view](https://help.akeneo.com/en_US/product-readiness/product-readiness-overview). The full review step separates item repair from publication, informed by [Channable’s marketplace workflow](https://helpcenter.channable.com/list-advertise/sell-on-marketplaces/get-started-with-marketplaces).

## Branch Mapping

M-маркет requires `stock[].branch_id`.

- In integration settings, map each Bazaar store to a M-маркет `branch_id`.
- A store ID identifies the job context. The payload covers the entire mapped channel. All mapped branches must be accessible. In the branch review, confirm each intended branch, price and quantity.

## Rate Limit and Full Sync

The importer is called with **one request per full export**.

- API cooldown: **1 request every 15 minutes**.
- Lock key: `mmarket:export:<orgId>` in Redis with 15-minute TTL.
- If export is attempted during cooldown, job is saved as `RATE_LIMITED` with remaining seconds.

M-маркет import works as full sync:

- If a previously exported product is missing in the next payload, M-маркет sets its availability/stock to `0`.
- Missing previously sent product and branch pairs block full and ready-only runs. Successful runs record SKU and branch identity. For older rows without these identifiers only the internal pair can be checked. Compare the first run with the seller portal, including offers created outside Bazaar.

## Export Flow

1. Configure environment (`DEV` or `PROD`) and save API token.
2. Map stores to `branch_id` values.
3. Prepare listings and explicitly select eligible products in each branch.
4. Review the complete selection, including skipped products. The confirmation covers all listed branches. The service rejects stale fingerprints, missing confirmation, incomplete history, ambiguous prices, non-positive prices and non-integer quantities.
5. The worker rechecks the selected listings, token, destination and stock after photo preparation and stops on a changed snapshot. External moderation is a separate seller-portal check. A successful job only indicates the API accepted the request.

## Endpoints

- DEV: `https://dev.m-market.kg/api/crm/products/import_products/`
- PROD: `https://market.mbank.kg/api/crm/products/import_products/`

Auth header format:

- `Authorization: Token <token>`

## Audit and Security

- The token is encrypted at rest. The settings page discloses only whether a token exists. Replacing a token requires an explicit action.
- Configuration, mapping and export require access to every store and both product and integration management permissions. Impersonation is blocked. Reports for multi-store jobs require access to every recorded branch.
- Branch changes cannot detach a previously exported store or reuse another store's historical branch ID.
- The import client rejects redirects and responses larger than 64 KiB. An ambiguous response, including an empty 2xx response, requires a fresh check against the seller catalog before another submission.
- Audit events:
  - `MMARKET_CONFIG_UPDATED`
  - `MMARKET_EXPORT_STARTED`
  - `MMARKET_EXPORT_FINISHED`
  - `MMARKET_EXPORT_FAILED`

## Error Reports

Each failed export stores `errorReportJson` in `MMarketExportJob`.

- UI exposes downloadable JSON report per job.
- Response payload (without secrets) is persisted in `responseJson` for debugging.
