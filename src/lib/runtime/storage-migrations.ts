/**
 * chrome.storage.local schema migrations, run before unlock at background
 * startup. To add one, bump `STORAGE_SCHEMA_VERSION` and append a `Migration`.
 *
 * The legacy plaintext-JWT → encrypted-JWT migration is NOT here: it needs the
 * master mnemonic (only available post-unlock) so it runs lazily on first read
 * in `src/lib/wallet/credential-store.ts`.
 */

import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  migrateGrantWalletReads,
  migratePermissionsToExplicitGrants,
} from "@/background/permission-store";
import { migrateLegacyArkadeServer } from "@/lib/runtime/migrate-legacy-arkade-server";
import {
  migrateMempoolMainnetIndexer,
  migrateMutinynetIndexer,
  migrateRgbL1Network,
  pinRgbL1PreviousDefault,
} from "@/lib/runtime/migrate-rgb-l1-network";
import { migrateConnectionHistory } from "@/lib/wallet/connection-history";

export const STORAGE_SCHEMA_VERSION = 9;

interface Migration {
  version: number;
  name: string;
  /** Transform stored data from `version - 1` to `version`. Must be idempotent. */
  migrate: () => Promise<void>;
}

// Version 1 is the baseline (pre-versioning installs); future schema changes append here.
const MIGRATIONS: Migration[] = [
  {
    version: 2,
    name: "explicit dApp grants",
    migrate: migratePermissionsToExplicitGrants,
  },
  {
    version: 3,
    name: "legacy signet Arkade server → Mutinynet",
    migrate: migrateLegacyArkadeServer,
  },
  {
    version: 4,
    name: "RGB-L1 signet → mutinynet, unset → mainnet",
    migrate: migrateRgbL1Network,
  },
  {
    version: 5,
    name: "RGB-L1 unset → mutinynet before the default moves to signet",
    migrate: pinRgbL1PreviousDefault,
  },
  {
    version: 6,
    name: "connection history metadata",
    migrate: async () => {
      await migrateConnectionHistory();
    },
  },
  {
    version: 7,
    name: "wallet reads need an explicit dApp grant",
    migrate: migrateGrantWalletReads,
  },
  {
    version: 8,
    name: "dedicated Mutinynet Esplora hostname",
    migrate: migrateMutinynetIndexer,
  },
  {
    version: 9,
    name: "RGB-L1 mainnet indexer mempool.space → default",
    migrate: migrateMempoolMainnetIndexer,
  },
];

async function isFreshInstall(): Promise<boolean> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
    STORAGE_KEYS.FIRST_TIME_SETUP,
    STORAGE_KEYS.PASSKEY_CREDENTIAL,
    STORAGE_KEYS.RLN_CONNECTION_HISTORY,
  ]);
  return (
    !stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] &&
    !stored[STORAGE_KEYS.FIRST_TIME_SETUP] &&
    !stored[STORAGE_KEYS.PASSKEY_CREDENTIAL] &&
    stored[STORAGE_KEYS.RLN_CONNECTION_HISTORY] === undefined
  );
}

export async function runStorageMigrations(): Promise<void> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.STORAGE_SCHEMA_VERSION);
  const rawVersion = stored[STORAGE_KEYS.STORAGE_SCHEMA_VERSION];
  const fromVersion = typeof rawVersion === "number" ? rawVersion : 0;

  if (fromVersion >= STORAGE_SCHEMA_VERSION) return;

  if (fromVersion === 0 && (await isFreshInstall())) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: STORAGE_SCHEMA_VERSION,
    });
    return;
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= fromVersion || migration.version > STORAGE_SCHEMA_VERSION) {
      continue;
    }
    try {
      log.info(`[StorageMigration] Applying v${migration.version}: ${migration.name}`);
      await migration.migrate();
    } catch (err) {
      log.error(`[StorageMigration] v${migration.version} failed:`, err);
      throw err;
    }
  }

  await chrome.storage.local.set({
    [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: STORAGE_SCHEMA_VERSION,
  });
  log.info(`[StorageMigration] Storage upgraded ${fromVersion} -> ${STORAGE_SCHEMA_VERSION}`);
}
