import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { resolveMigrationDatabaseUrl } from "../../src/server/db/connection";

// Review each additive migration before adding it to the production rollout.
export const approvedProductionMigrations = {
  "20261228143000_marketplace_manual_entitlements": "42dde66c764ddaf8140b022fe512b08d108445ef49f4ee2aec9b3df0e14946fc",
  "20261220235500_mmarket_catalog_read_model": "8ebb5e8b8cb2264aaa078b78dc280decf9c2a62938a6aafc1fb79737f777dc2f",
  "20261221000500_mmarket_catalog_local_job": "764c497422efe0085b124f4a1bcac3d098b9f537531e6a86dc698384a1b8f00b",
  "20261221000600_mmarket_catalog_workspace_index": "a8f801306183d99d949b287d203e76d5748e04c18cbad91d752de4652a5f8152",
  "20261221000700_mmarket_catalog_pair_counts": "b5f2b1bd07715ba40649302dfbb12ba0cba4378b988c8f85362cf825cf3a2e53",
  "20261221000800_mmarket_catalog_scoped_search": "404b710ab4536e89ccc43ba3ef400c4ee70656f05941380f9b304cb7ba45e3e0",
  "20261221001000_mmarket_catalog_unicode_search": "2a70f24c9ba10e5fdba24c5f6e17b6211f2feb8650a41942a4ce57874d969ef8",
  "20261221001100_mmarket_catalog_delta_refresh": "89d9a362df42fb330c4c80fa70ae89163cf16b1ee050590344938cde150f82ec",
  "20261221001300_mmarket_catalog_search_facts": "ef805d198c4216210adf8d26c430f747d6e5567f09f8395c8f3cc6754f022178",
  "20261217173000_mmarket_drafts": "915fc5204b2a23ad9a6a4485e932f87b59cd223a7e03b01d398610b72f9489bd",
  "20261217183000_mmarket_draft_review": "e1ee1ce33d7cfbb941b2bd97ca31ff2ea081571d6553df48fc1fec2f41273860",
  "20261217184500_mmarket_draft_catalog": "af11ba488fc0f29527249dbf74e764035ee08d57c945132e3e6c6ee01105f25c",
  "20261220050000_mmarket_listing": "60fd27e0274c136a4c2b9059c4c396850a92ea933bc364f8ed9ebb66de8501ac",
  "20261220130000_mmarket_draft_jobs": "d9e452010242b6494569b52f581c50f9ae9ffa2603fc9d5b3a0d70bfa7fb768f",
  "20261211150000_permission_overrides":
    "6b25b2782cf142684dcf299a28ed5b9c1228c4b2eecbb04884fd69148d6424ba",
  "20261125190000_user_login_phone":
    "cee515c3c95b969a76a575441eb88fa12f2715d6dcc2d4cfebe3067d5197cedb",
  "20261125200000_o_market_product_descriptions":
    "c8f8eb440969d82932e4fd53b8fbce72c2b018a67844bafe25a0987abb6a77f3",
  "20261118130000_subscription_early_access":
    "52c737bfa4c860b72ae9e2db905db103b227674b809a42001e441ad3326276a1",
  "20261114110000_product_photo_features":
    "13f4fd872deda89ac210cd8c2f4b968d433a302857f3f5e08162b9de6adeab9e",
  "20261113140000_apple_temporary_upward_rounding":
    "7d637cab8fdc8d519a32f1f52ed790cb755dfc381d79adfe982aecf4d0c7f808",
  "20261113130000_apple_temporary_minimum_charge":
    "c928c60955d3f34b0a4c919bd40ffa59cc9fec60e3c685e6434ac8585c18b323",
  "20261113120000_apple_consumption_information":
    "adc1b13b7c9b3c673662a25577ee8b13e6f9fd33f3e115ad2b3d0ed0a8e4c34a",
  "20261111170000_apple_completion_utc_clock":
    "5b2bdce206b878ba9c616fbaf661c2c585acf81384de54ce2da334fd6f41016e",
  "20261111160000_apple_deferred_outcomes":
    "66437a9da6224b1cfcc3a3c7d4ddc3be695119c7a00547a1256fa76f7c14201e",
  "20261111150000_apple_temporary_upgrades":
    "a13faf83ce11ad2c39480fbce1791299b82fd4fa58971bf3548f905c629a714f",
  "20261111140000_apple_native_attempt_recovery":
    "1b3d22538c669d7f940e45dc14127842c25fe14accbe753c8a2b7e3efed32d0b",
  "20261111130000_apple_lifecycle_recovery":
    "4d43cb3a27d30016fde92eb2465ff9f6ec8f148faf8d41495be89063fde2dc10",
  "20261111120000_ios_apple_billing_privacy":
    "734e62c89a76aaedb153eb0b8029021f7713074b4526ca5501dac9abd41e2f38",
  "20261117130000_sales_correction_settlement":
    "78207fa470de40fa3427f9e10438cffb0982e7a8403f1a4c69fb01959d2f9dc6",
  "20261116170000_client_feedback_sales":
    "d1024f1ab4ce1df1be62bfc5229f53f432629ad4eee4fe67b302f5b12ad383e1",
  "20261111020000_manual_subscription_refunds":
    "800cd487fb2d4b0ecd5501e5edc7182c4a06b851f68b0b02c18e40d795370b87",
  "20261111010000_order_email_template_version":
    "0b57c05e0618f623da10a6366224fd85f75681a8afc214e761f41d30329a2aea",
  "20261110180000_subscription_payment_notifications":
    "732f343376ae3803db8fa354e4fa369f014b8c5d17c32f4c78d999d8f3aa153c",
  "20261109230000_seven_day_trials": "d5ae19e55c2bd81f4cc0e467fb5b8621a4db12693d7f9f3c8a58ddd3922ff550",
  "20261109190000_gopay_billing": "4c775beec38a55d8f8aad1d91e8b99b674e2d17ec6905bfe72c28da713fb4b92",
  "20261107190000_whatsapp_ai": "0ec7c95f7b9f327d68202b1cd9d61f1b19821d4bcfd28ff3f7274b0d417e5bf9",
  "20261107100000_subscription_contracts": "b792622c58aa01afa2bb47b86083873ff40ace5dbb2b131f4c1c81774e69ac33",
  "20261107110000_subscription_usage": "ec1cfb3e4722d7abc30d32162fba84a1bb9036647eee526707d1bf3f2a87f3fc",
  "20261107120000_subscription_marketplace_channel": "5d89deff84d1d22c4cddb75a800ce4d620ef870fcc8f5b8e9e5ee7e1af9d3fb8",
  "20261107130000_subscription_scheduled_limits": "8e9588d8659b050e5f830ddd72718729b8e2a4528af3f8c93f303764fca1b850",
  "20261107140000_initial_product_import_session": "94ee450aab07088e2c6f1c63aca2fe16157018c06ad59dcfe4507ff9f2a8181d",
  "20261107150000_subscription_provider_budget": "85882c774830a2f36392c76c34e1e35c62d1a875237712dca8d517305b9f3bb5",
  "20261107160000_subscription_reminders": "a8b4ab417af6a4f8bef9ece05445f8d4582d807c954e0ae457a8d48699bd28a0",
  "20261103120000_signup_attribution": "3726afa7b924f95f71a4fd3ec43c86514a6febd51d417e6b4e62a0510a4b4f74",
  "20261030100000_catalog_visibility_and_order_archive": "c3fe73baae37a01f36ce410a409a1c500a0970387c8435fdaac30415388f52dd",
  "20261021170000_subscription_payments": "82dce9c6cf1511cb8c970071d9849bf54e9f919bdcf2db639dc131de86275203",
  "20261022090000_studio_quality": "1c4ef58753f96ff3697cabb969eafc5840178d482e3f7b3232b3186b7589c8a4",
  "20261029180000_shared_price_books": "34caf7ee88c4cfb69c3e949cd72e7fe44e6bb78449923b774beaf88f9c31b14a",
  "20261029190000_price_book_references": "29aa80564b641431c59525b1ba562940d1146cb86e4fa6ac9970ecab554c8707",
  "20261029200000_price_book_snapshots": "3ce9eec33b1c15556774fa4ec2117b47f7e6bda159defb69a15127d0e37fb775",

  "20261024090000_store_product_visibility": "06f0cd5ff4cf9b3e1de17b0fccb891e05eb8e6239ba50d726551e921188e4f88",
  "20261007155000_fractional_product_quantities": "56adfd70e51aaa098f6116de7470856e59260ef5f77dc7fb71d108c7d8522a30",
  "20261002010000_organization_price_types": "728a6ca4e0b566c2a81c228267c17aa0db7439a48556d4f8cd5e1bee283ca0e2",
  "20260930120000_loyalty_foundation": "86bafee280af9b8e9095167ea17889220b163d1965056c02bd5f309c820cc7cc",
  "20260930160000_loyalty_customer_identity": "11e064c167ecbf7baf30d048c5d0df6124a7382c737e3167b7c5ecbf1b98dde3",
  "20260930180000_loyalty_account_reserved": "e9ed032d071778a4244484f5a52400da715f6d4f48ea18992b1f29d8fde026b0",
  "20261001190000_loyalty_redemption_consent": "eea02050602114e3b8ff1528b1498d2950dd3807ff489395767a1be296f00e20",
  "20261001200000_store_price_types_pos_transfer": "17735c800747364b911fcc8fb81c1b41e00e0b16b3d9ecbde74e4ca8da5b199c",
  "20261001210000_label_text_styles": "39b99d43272903667242de8b90bcf3695f88f74153045edf53e7c94a964f20de",
  "20261001220000_inherited_standard_price": "5aa9a9adacc83ac9168fd27fe75308251b24e49f642f222216a5db3792eaf43c",
  "20261001230000_separate_store_price_types": "72bb82141e90e4a601334447cf48de2a5a4f893005b7bc3a10c46630f8f63692",
  "20261001240000_store_price_types_delete_compatibility": "095bc227da3f71444cfbeb162e02efff184b17c87ddaa15dbb033d48914e2ce1",
  "20261002000000_legacy_pos_price_provenance": "391fb9f84e6092338b428f2dcea1bc64de23c2eea82ef63d0b5bc9e6643272da",
  "20260928041000_catalog_source_legacy_guard": "96b4db19be5f981693930c6127245ca90294f7f62c7dfca6124d576949c64b9a",
  "20260928040000_catalog_sources": "0dff005db2dae6bfe5c8be76a651b320272a16b071fbb0e8ace2129865d4df6a",
  "20260928010000_directional_assortments": "9167211cb9a8db9284f868a4ee00413fe05cbc1995e2ae3274394fffbac47ae4",
  "20260928020000_sale_channel": "8025720884209a3ddcbf2535a1d9a413053423417dcf8351d996b9f908d586ca",
  "20260928030000_customer_purchase_identity": "317e494cacd638de634287cf2886711776de1a2fd4119a6dd4a2780eee52b728",
  "20260911001500_baam_workflows": "c09ddb810b7bf1e7f770cbbbaf03d6b3bb034cfc18f5c3c273463ac1111f7303",
  "20260910013000_baam_companion": "875212109f6f7c66bc5b555b43a3bd3d729fb60481a5136a090faa9e3709fec5",
  "20260910000000_inventory_stock_version": "f8a60abef26b45afa0e185ba8623b4e7ab7eb353e6dec5ea42a82418742749df",
  "20261209130000_stock_movement_balances": "747b4f1c0c2fb3d04c8315dfbdaac4dfb5efff86191eb907ad34904ac2db1936",
  "20260905140000_user_session_version": "5578b1bf0e83de2ff743ba32ae7b080d89c8ae122f76b139cac54de6658cba04",
  "20260905150000_dead_letter_retry_claim": "3cb56dbbea878d9980a92fc7f88079ec569c935b840a04fd2b1525c2c27c1814",
} as const;

// Observed completed production ledger entries, verified against Git history.
// These are not pending-migration approvals and are never restored or replayed.
// Provenance and scope: docs/deployment-migration-history.md.
export const acknowledgedAppliedHistory: Readonly<Record<string, {
  recordedChecksum: string; releaseChecksum: string | null;
}>> = {
  "20260429123000_bazaar_api_keys": {
    recordedChecksum: "01d8eafc05ce163d68a9906c0ce83e2b2b3188ca21af59739f74785defcfbc95",
    releaseChecksum: "ef6bd40462fd79d293eb9eab79e92518a1b5a37136c53f147ba6eaa4b356341c",
  },
  "20260831122000_allow_zero_cost_stock_movement": {
    recordedChecksum: "0c472ace8b0b64bcc5e83fffc5f17040d9b27b2e64ee8a01420db37478a63a98", releaseChecksum: null,
  },
  "20260831120000_product_cost_precise_basis_value": {
    recordedChecksum: "8b4b977fa0fb4cc2a6e91389cd6ea33d70f5b66cfa7fdf96690101418ea77d66", releaseChecksum: null,
  },
  "20260831121000_stock_movement_inventory_value": {
    recordedChecksum: "2d3c0b3fa238ff8d48acf78c8d165acaaf3bff411d75f0a7967820400c5d06c2", releaseChecksum: null,
  },
  "20260831121500_stock_movement_valuation_cursor_index": {
    recordedChecksum: "378043484b656d0fc0c3f061e0f556944a7db95eb6b0f3911775931f5fd34445", releaseChecksum: null,
  },
};

type MigrationFile = { name: string; checksum: string };
type MigrationRecord = {
  migration_name: string;
  checksum: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
};

export function planProductionMigrations(
  files: MigrationFile[],
  history: MigrationRecord[],
  approved: Readonly<Record<string, string>> = approvedProductionMigrations,
) {
  for (const [name, checksum] of Object.entries(approved)) {
    if (!files.some((file) => file.name === name && file.checksum === checksum)) {
      throw new Error("A reviewed release migration is missing or its SQL changed.");
    }
  }
  const active = history.filter((record) => !record.rolled_back_at);
  if (active.some((record) => !record.finished_at)) throw new Error("Unfinished migration requires recovery.");
  const divergentHistory = active.flatMap((record) => {
    const file = files.find((candidate) => candidate.name === record.migration_name);
    if (!file || file.checksum !== record.checksum) {
      const acknowledged = acknowledgedAppliedHistory[record.migration_name];
      if (acknowledged?.recordedChecksum === record.checksum &&
          acknowledged.releaseChecksum === (file?.checksum ?? null)) return [];
      return [{ name: record.migration_name, recordedChecksum: record.checksum, releaseChecksum: file?.checksum ?? null }];
    }
    return [];
  });
  if (divergentHistory.length) {
    // Migration names and SQL digests are safe deployment diagnostics. No
    // database URL, credentials, customer rows or provider values are logged.
    throw new Error(`Database migration history differs from this release: ${JSON.stringify(divergentHistory)}`);
  }
  const completed = new Set(active.map((record) => record.migration_name));
  const pending = files.filter((file) => !completed.has(file.name)).map((file) => file.name);
  if (pending.some((name) => !Object.hasOwn(approved, name))) {
    throw new Error("An unapproved migration is pending; this release will not apply it.");
  }
  return pending;
}

async function main() {
  if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "production") {
    console.log("Production migrations run only inside a Vercel production build.");
    return;
  }
  const migrationsPath = resolve("prisma/migrations");
  const folders = (await readdir(migrationsPath, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const files = await Promise.all(folders.map(async (name) => ({
    name,
    checksum: createHash("sha256").update(await readFile(resolve(migrationsPath, name, "migration.sql"))).digest("hex"),
  })));
  const migrationUrl = resolveMigrationDatabaseUrl(process.env);
  const database = new PrismaClient({ datasourceUrl: migrationUrl });
  let pending: string[];
  try {
    const history = await database.$queryRaw<MigrationRecord[]>`
      SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations"
    `;
    pending = planProductionMigrations(files, history);
  } finally {
    await database.$disconnect();
  }
  if (!pending.length) {
    console.log("Production migration history already includes this release's migrations.");
    return;
  }
  console.log(`Applying ${pending.length} reviewed additive migration(s): ${pending.join(", ")}`);
  const result = spawnSync("pnpm", ["prisma:migrate"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: migrationUrl },
  });
  if (result.error || result.status !== 0) throw new Error("Production migration did not finish successfully.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    // Prisma configuration remains in the provider environment; never print it.
    console.error(error instanceof Error && !error.name.startsWith("Prisma")
      ? error.message : "Production migration preflight failed; inspect the provider's database status.");
    process.exitCode = 1;
  });
}
