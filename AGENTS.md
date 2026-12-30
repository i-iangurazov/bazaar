# Working agreement for Bazaar improvements

## Web release identity

- Use the connected GitHub repository `i-iangurazov/bazaar` and the production branch `main`. Before an authorized push check the Git link and the blocking GitHub `release-gate`. Let Vercel build from Git once. Never follow a push with an archive upload or promote past a pending check. Verify the live SHA, the main push job and the matching Vercel check run, then run public smoke. A green PR alone is insufficient.
- Only use the read-only version of `scripts/deployment/stage-web.sh` that calls `verify-web-gate.mjs`. Earlier versions upload an archive. Use `--preflight` before release and pass the full commit SHA after assignment.

## MMarket catalog

- Check suspicious retail prices on the server before MMarket submission, including selected branches and queued jobs. Show affected SKUs before confirmation. Never silently omit an existing offer, change source values or retry an import to resolve a price warning.

- Repeat imports must retain exact previously sent SKU and branch pairs with a recorded zero balance. Keep unknown, negative and new zero balances blocked. Require explicit review of unchanged historical category conflicts, never propagate them to new offers. Verify the full selection on an isolated copy and distinguish a simulated comparison from a live seller check.

- For self-service onboarding, verify first setup, evidence-based bulk preparation, category mismatches, photo overlay review, moderation and subsequent full-catalog reconciliation. Check category-specific API guidance and actionable import warnings. Verify preparation, moderation reconciliation and repeat export previews on an isolated copy. Never treat a receipt as moderation or transmit a test catalog to the provider.

- Count distinct listings and product–branch pairs separately. Prepare shared content once per verified product identity, count it once in every applicable branch, and show both totals with explicit labels. Keep quantities per branch. Never infer shared identity from names alone, merge variants or treat a missing balance as zero.
- Keep the MMarket catalog inside its existing integration page. Prioritize the merchant’s next action, fast correction in place, preserved filters and a clear all-branch preview before confirmation. Validate usability on mobile and desktop. Use the same organization-scoped marketplace listings for all editing, AI, previews and export. Isolate listing titles, photos and attributes from source records. Preparation has read-only access to products, variants, templates, media, commercial data and inventory. Never change source cards, inclusion, prices or stock, or submit to a marketplace as part of preparation. Run catalog checks offline on an isolated copy. Do not send customer data to an external AI service during offline checks.
- Put reusable, evidence-backed corrections in the main Prepare workflow. Never depend on customer-specific scripts or turn one-off brand confirmations into global defaults. Verify gains, outstanding checks and a no-op second pass on an isolated copy.
- The main Prepare button fills empty fields locally for both new and untouched listings in the current selection. Preserve edits, evidence, pending reviews and paid AI consent. Repeating preparation must not change an unchanged draft. Report actual readiness separately from field gains.
- Keep previously loaded catalog rows visible when saving a single draft. Refresh only affected draft summaries and recalculate cross-product suggestions separately. Skip previously prepared listings unless the server finds new local facts. Measure first and repeated preparation and single-card saves with a realistic multi-thousand-item catalog before accepting performance changes.
- Use server-side pagination, search, sorting and filters across the whole selection. Transfer at most the requested page and bounded aggregates during ordinary navigation. Retrieve full-scope action targets only on explicit bulk actions and preserve exact selection across edits. Never use a cached preview as publication authorization.
- MMarket performance targets are p95 ≤ 300 ms for ordinary APIs, including broad and single-character catalog search under concurrent access, ≤ 500 ms for single saves, ≤ 1.5 s for first catalog open and usable readiness, and ≤ 500 ms for page changes and filters. Measure response bytes, API calls, SQL plans, React interactions, concurrency and failure recovery on isolated realistic 5k/50k/200k catalogs. Record first visible rows, full readiness, single-edit recalculation, cold, warm and cache-miss timings separately. Preserve exact counts and safe action gating. Successful builds and test counts alone do not establish readiness.
- Implement catalog diagnostics, photo rechecks, safe automated fixes and per-branch readiness in Bazaar itself. Use ad hoc scripts only for verification. Reuse valid evidence first and restrict paid retries to explicitly approved revisions. Show the specific remaining conflict inline and keep manual editing available for unresolved cases.
- Mass photo preparation uses an explicitly approved list of listing revisions and a durable background job. Recheck current access and AI consent for each item. Preserve processing status after navigation, report cancellation and incomplete results, and require a new user action for any retry that may consume AI credits.
- Preserve the scoped photo observation with its exact automatically saved draft revision. Reapply improved deterministic category, brand and photo rules locally to proven automated revisions. Keep explicit conflicting observations and manual corrections pending; old jobs with no saved observation may be reanalysed only through a fresh paid batch confirmation. Measure actual ready listings and branch positions before and after on the same isolated cohort.
- Preparation should find locally verifiable matches and group only unresolved decisions. Reuse documented manufacturer evidence within the authorized catalog for the exact model and variant only. Photo and catalog suggestions must preserve the original, disclose conflicts and require review. Do not query an undocumented seller API or silently publish data.
- The MMarket import contract permits new characteristic values. Do not invent a whitelist of manufacturers, brands or models or require provider approval of these values. The marketplace field «Производители» accepts the verified trade brand when the actual manufacturer name is unavailable, with provenance distinguishing the brand from a manufacturer declaration. Use a verified model or explicit product variant designation; never fabricate an identifier. Preserve evidence and leave ambiguous matches open. Require explicit confirmation for unverified values in selected drafts, preserving existing values and unresolved checks. Read the photo independently of the title and flag discrepancies for review before treating a draft as complete.
- Match draft categories against the full public MMarket tree, keeping IDs, paths and organization templates distinct. Merchants can choose a category in the isolated catalog individually or in groups. Use the four required marketplace fields for every verified leaf. Bazaar attribute templates supply defaults and must never be an extra publication requirement. Never overwrite organization templates. If no appropriate category is found, keep the listing pending instead of assigning an unrelated one. Missing price is a concrete item-level readiness issue; never invent or change a price during preparation. Reconcile the seller cabinet independently in read-only mode when asked, including all previous offers and their actual status, prices and quantities.

- One usable product photo is sufficient (provider clarification, 2026-12-17). Keep preparation, preview, export and translations consistent. Preserve additional distinct images, never pad with duplicates, and fit copies to 1200 × 1200 without cropping or changing originals.
- Verify the complete catalog by SKU and mapped branch before submission. Compare draft content across all mapped branches independently of UI filters. Use the same unmodified retail price in preparation, preview and export. Never add a percentage, flat surcharge or fabricated price. Preserve exact quantities in the preview. Distinguish local checks, verified remote coverage and actual moderation. Retain previously sent products, surface price conflicts and missing facts, and verify moderation in the seller portal. Treat prices, stock and availability as read-only in both Bazaar and MMarket. Preparing cards or approving a site release never authorizes syncing these values. Do not run an export that could change them or zero omitted SKUs without explicit permission covering those effects.
- The public MMarket contract requires one complete import at intervals of at least 15 minutes. Distinguish Bazaar's internal limits from published provider limits. Do not invent provider capacity, split a full import, assume atomicity or retry an uncertain transmission without verified reconciliation. Confirm a changed endpoint before sending credentials to it.

## App distribution on the existing landing page

- Support automatic in-app updates for Windows, macOS and direct Android builds. Verify identity, integrity and version before installation, let the user defer restarts, and preserve local profiles. Keep iOS outside this workflow. A release without an updater needs a one-time installer upgrade.

- Preserve the original Bazaar landing page. Only add the installation section. Leave its hero, text, navigation, visuals, pricing, logos and SEO as they are. Keep all four platforms easy to find and distinguish verified downloads from browser installation. Preserve RU/KG/EN and keyboard access.
- Distribute Android directly as a signed APK without Google Play. Use the verified App Store link for iPhone. Verify published file hashes, signatures where applicable, upgrades and critical workflows. Keep unavailable files off the page. Keep platform captions concise with architecture, OS requirements and size. For Windows 1.0.1, distribute the unsigned x64 installer with the same compact caption style as macOS. Record the outstanding real Windows check separately.

## CI performance

Measure elapsed time on comparable green runs before and after CI changes. Preserve every check, the full test inventory and the blocking release gate. Parallel database suites must have separate disposable databases and Redis instances.

## Shared improvement branch

- Collect product improvements on `codex/playground`. It was created from the freshly fetched `origin/main` at `6aadb6c8947b82df7632fdd0ef4d82eddbd72e47` on 2026-10-21.
- Continue using this branch for subsequent improvements unless the human explicitly requests another branch. Check the current branch and working tree before editing; preserve unrelated work.
- Do not merge improvements into `main`, push to `main`, or deploy production until the human explicitly authorizes that action. A request to implement an improvement is not permission to merge the accumulated branch.
- Keep reviewable commits, a record of verification and any remaining limitations. Before an eventual merge, verify the accumulated result against the then-current `main`, including conflicts and regressions across earlier improvements.

## Quality of every delivery

### Bazaar POS iOS 1.1.0

- Build this release only on `release/ios-1.1.0`, branched from the freshly fetched `origin/main`. Treat previous release artifacts solely as evidence. Do not edit the shared improvement checkout or import its changes.
- Measure tap feedback and warm route readiness separately (targets ≤100 ms and ≤250 ms). Verify the same synthetic workflows before and after on web and on iOS Simulator. Keep Apple Sandbox and hardware acceptance separate.
- Use the official Playwright MCP in extension mode with only the owner-selected App Store Connect tab. Reconcile uncertain writes and confirm an unused build number before preparing the store candidate. Upload, review submission and publication require separate authorization.

- The human confirmed on 2026-10-26 that the two-column operational layouts were requested by customers. Preserve the established column order, proportions, always-visible product selection, action placement and responsive behavior in receiving, transfers, write-offs and stock counts. The reference before the unrequested rearrangement is `c276f30`; stock counts retain their existing lines/summary columns. Espresso styling does not authorize replacing these workflows with a single-column document or collapsed product picker.
- Distinguish a demonstrated defect from a design preference. Do not call an established layout a defect because it differs from ERPNext. Preserve customer workflows during the redesign; change them only on an explicit human request.
- Table-row actions use the existing icon set without visible button text, with localized accessible names and tooltips. Apply the same presentation to the corresponding mobile list actions. Keep readable entity links, field values and selection controls; overflow menus retain labelled items with icons. This convention does not remove confirmation dialogs, disabled/loading states or permission checks.
- The human withdrew product row/name navigation on 2026-10-27. Preserve the previous product list behavior: ordinary row/name clicks do not open a product card; existing row actions and inline editing remain. Do not reintroduce the new-tab row/name navigation from `0650901` without a new explicit request.

- Treat this branch with the same care as production. A playground branch is a place to accumulate finished improvements, not permission for unfinished behavior or lower quality.
- Understand the complete affected user flow, domain rules, authorization, data model and integrations before changing them. Preserve existing capabilities, records and previously granted access unless the requested change explicitly requires otherwise.
- Finish the requested behavior, including loading, empty, error, retry and recovery states where relevant. Do not represent a stub, simulated payment, untested provider or partial flow as complete.
- Verify the actual behavior with meaningful regression tests. For affected business flows, include real database integration checks in a disposable test environment. For UI changes, inspect the affected desktop/mobile states. Cover relevant roles, organizations, stores, subscription gates, currencies and business dates.
- Run type checks, lint, translation validation and the relevant tests. Run a production build when application code changes. Broaden regression checks according to the affected shared code; record commands, outcomes and checks that could not be completed.
- Use only explicitly isolated test infrastructure. Never reset, seed, migrate or create test transactions in customer/production databases. Keep provider calls and production changes outside automated tests.
- Add user-facing strings for Russian, Kyrgyz and English. Keep public product promises consistent with server-enforced capabilities and with the application UI.
- Format POS receipt PDF timestamps with the shared `Asia/Bishkek` business timezone used in the journal. Preserve the recorded operation timestamps. Verify rendering from a UTC server and across local midnight.
- Preserve financial, inventory and external-operation idempotency. Language models do not establish payment success or calculate authoritative business amounts.

## Permanent product deletion

- Only an active administrator may confirm removal of an accidental initial quantity fully reversed by a manual correction. Verify zero on hand and on order in every store and variant, exclude operational history and linked documents, recheck the signed preview under lock, and retain the original movements in the deletion audit atomically. Never clear balances to permit deletion.

## Sales cost gaps

- Let authorized users enter unit costs and recalculate directly in the missing-cost report without finding each product in the catalog. Scope corrections to the selected period, filters and exact variants. Preserve recorded costs, including zero, and leave product cards, prices and stock unchanged.

## Subscription direction

- Prioritize payment methods usable by customers in Kyrgyzstan, with KGS and a confirmed merchant setup. International coverage is secondary.
- The human confirmed on 2026-10-21 that the seller is an IP (individual entrepreneur) with a KICB account; acquiring is not connected yet. Do not assume an existing provider contract or collect provider secrets in chat.
- Complete tariff consistency and the confirmed forecasting store-access defect before introducing payment collection.
- Confirm the actual seller, merchant capabilities and the treatment of existing businesses before enabling payments. Preserve existing approved/free access while preparing payment integration.
- Separate the merchant's subscription to Bazaar from customer purchases in merchant stores. Provider redirects are not proof of payment; verified server results and reconciliation determine payment state.
