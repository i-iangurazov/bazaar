# MMarket integration

## Seller setup

1. Register the shop and wait for MMarket to approve it. The seller guide lists an MBusiness settlement account as a registration prerequisite. [Registration](https://crm.m-market.kg/register) · [Seller guide](https://seller.m-market.kg/)
2. Obtain an API token from MMarket and save it in Bazaar for the environment where it was issued. The import documentation describes a provider-issued token. [MMarket API](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532)
3. In Bazaar, map each participating store to its external branch ID and select the products to send from that store. [MMarket branch ID guide](https://youtu.be/hArnECOIOPI)

Bazaar checks saved settings and product data locally before an import. The provider has supplied no read-only endpoint for validating a token, listing branches, or verifying the resulting catalog.

## Import request

Send one HTTPS `POST` with `Authorization: Token <token>`, `Content-Type: application/json`, and a top-level `products` array. Omit absent optional fields. The table in the provider documentation specifies these fields. [MMarket API](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532)

| Field | Requirement |
| --- | --- |
| `sku` | Unique, stable product identifier. Keep it the same between imports. |
| `name` | 7–250 characters. |
| `price` | Numeric selling price. |
| `category` | Category name. |
| `description` | At least 50 characters. |
| `images` | One or more direct image URLs (provider clarification, 2026-12-17) ending in `.jpg`, `.png`, or `.webp`. MMarket instructs sellers to remove prior images in its cabinet before importing replacements. |
| `stock` | Branch entries with a string `branch_id` and numeric `quantity`. |
| `specs` | Key/value pairs. The listed mandatory keys are `Тип`, `Производители`, `Модель`, and `Цвет`. |
| `discount` | Optional numeric amount to subtract from the price. |
| `similar_products_sku` | Optional array of related product SKUs. |

Bazaar derives spec keys from the Russian labels of category attributes and values from the product. The public API page mentions filtering spec catalogs with `?name=…` and submitting new keys or values for review. It provides no URLs for category, attribute, or attribute-value catalogs. [MMarket API](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532)

## Full snapshot and safeguards

The supplier allows **one import request every 15 minutes** and sets the stock of previously imported SKUs omitted from the next upload to zero. The public contract does not define the provider's account or branch boundary for this behavior. [MMarket API](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532)

Bazaar builds one complete snapshot across mapped stores in the organization from their explicit product selections. The preview blocks the snapshot if a selected store lacks a branch mapping, if two stores use the same external branch ID, if a shared SKU has conflicting branch retail prices, or if a selected product has positive stock tracked by variant. This import has one price and one set of specs per SKU. Bazaar's existing merchant pricing rule remains the selected retail price times 1.10 plus 100 KGS, rounded to two decimal places.
When separate retail and wholesale pricing is enabled, the store's explicit retail price takes priority over its standard price. A wholesale-only price does not set the marketplace price.

A previously sent SKU that is still selected stays in the snapshot with explicit zero branch quantities when its stock runs out. Excluding a formerly sent SKU can remove it from availability on the marketplace. The first import requires a non-empty selection with stock. When a selected product fails validation, fix it before sending the complete snapshot.

The seller reviews and confirms the snapshot before submission. Bazaar binds the export to that confirmation and the saved token and environment. The export uses an organization-wide database-backed cooldown. A change that invalidates confirmation must be reviewed again. Removing the saved token stops new uploads and invalidates any job that has yet to begin dispatch. A request already in flight can still finish.

## Responses and recovery

Bazaar sends a snapshot once, with a 90-second request deadline and no redirect following. It records a successful HTTP exchange as provider acknowledgement. Check the seller cabinet for the results of the import and any moderation before relying on prices or quantities displayed to buyers.

Connection failures, timeouts, and unexpected responses may leave the import outcome uncertain. Before attempting a second full upload, check the seller cabinet and confirm the state with MMarket when needed. The same rule applies to partial provider errors. Bazaar avoids automatically retrying an uncertain write.

Bazaar encrypts stored tokens. Job history records the environment, timestamps, status and provider diagnostics. Downloadable reports limit the size of the response and redact the token and credential fields.

## Endpoints and live pilot

- Test import uses `https://dev.m-market.kg/api/crm/products/import_products/`.
- Bazaar preserves `https://market.mbank.kg/api/crm/products/import_products/` for the live import. The official page links to this URL in its production line, while its displayed hostname reads `m-market.kg`. Confirm the canonical live URL with MMarket during the pilot. [MMarket API](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532)

The Авантехник pilot awaits confirmation of seller approval, the matching provider-issued token, and branch IDs. Use a provider-approved test scope or a dedicated empty shop for the first confirmed snapshot. Compare its response and the seller cabinet against the intended SKUs, prices, images and branch quantities. After the cooldown, verify a second full update and a controlled zero-quantity case. Local validation and a successful Bazaar deployment do not verify these live provider steps.

## Photo previews and export

In the MMarket integration, select the product thumbnail to see its outgoing category and square JPEG copies. This step does not send the catalog. Export also prepares these copies automatically, including when nobody opened the preview. The cover comes first. Bazaar honours camera orientation and fits each full image onto a white 1200 × 1200 canvas. It keeps product photos, prices, stock and other channels unchanged.

Preflight checks distinct direct URLs. The worker verifies the actual raster and requires at least one rendered image and removes duplicates without padding. If a photo fails to load, decode or save to public HTTPS storage, the worker stops before the marketplace request. The job report identifies the SKU and, where applicable, the photo number. Correct the input in Bazaar and check the preview again. Managed copies live in the organization’s dedicated `products/mmarket-v1` prefix. Mutable external URLs are read again at export.

For an existing listing, the [MMarket import guide](https://panoramic-hygienic-bdf.notion.site/API-6f949480532b42c586321903529a4532) requires removal of previous images before importing replacements. Bazaar does not delete remote photos. The outgoing category is a name. Check the seller portal for the actual classification and moderation result. A completed import alone does not establish either.
