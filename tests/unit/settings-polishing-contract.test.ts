import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function source(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), "utf8");
}

describe("Settings polishing contracts", () => {
  it("uses the reviewed Accounts and App sections with direct RGB and disconnect actions", () => {
    const settings = source("src/components/Settings.tsx");
    const app = source("src/App.tsx");

    expect(settings).toContain("<AccountOverview />");
    expect(settings).toMatch(/<h2[^>]*>\s*App\s*<\/h2>/);
    expect(settings).toContain("await resetWallet()");
    expect(settings).toContain("Reset Wallet");
    expect(settings).toContain("Back up your recovery phrase before resetting");
    expect(app).toContain('<PageHeader title="RGB Lightning"');
  });

  it("drops the top-level RGB Lightning Node tile, reachable only via Accounts > RGB", () => {
    const settings = source("src/components/Settings.tsx");
    const rgbAccountSettings = source("src/components/settings/RgbAccountSettings.tsx");

    expect(settings).not.toContain('title="RGB Lightning Node"');
    expect(settings).not.toContain('setCurrentView("settings-rgb-node")');
    expect(rgbAccountSettings).toContain('setCurrentView("settings-rgb-node")');
  });

  it("adds a Security settings tile whose sub-page carries the storage/Chrome-Sync notice", () => {
    const settings = source("src/components/Settings.tsx");
    const app = source("src/App.tsx");
    const security = source("src/components/settings/Security.tsx");
    const popupUiState = source("src/lib/popup-ui-state.ts");
    const viewTypes = source("src/store/slices/types.ts");

    expect(settings).toContain('title="Security"');
    expect(settings).toContain('setCurrentView("settings-security")');
    expect(app).toContain('"settings-security"');
    expect(popupUiState).toContain("settings-security");
    expect(viewTypes).toContain("settings-security");

    expect(security).toContain('data-testid="security-storage-sync-copy"');
    expect(security).toContain("Wallet data stays on this device");
  });

  it("moves Change Password, Passkey Login, Backup Wallet and Auto-Lock into the Security sub-page", () => {
    const settings = source("src/components/Settings.tsx");
    const security = source("src/components/settings/Security.tsx");

    // Connected Apps is the only Security-section tile left on the main page —
    // everything else now lives behind the single "Security" entry point.
    expect(settings).not.toContain('title="Change Password"');
    expect(settings).not.toContain('title="Passkey Login"');
    expect(settings).not.toContain('title="Backup Wallet"');
    expect(settings).not.toContain("Auto-Lock Timer");
    expect(settings).toContain('title="Connected Apps"');

    expect(security).toContain('setCurrentView("settings-change-password")');
    expect(security).toContain('setCurrentView("settings-passkey-login")');
    expect(security).toContain('setCurrentView("settings-backup")');
    expect(security).toContain("Auto-Lock Timer");
    expect(security).toContain("setLockTimeout");
  });

  it("keeps the Chrome-Sync note on Security short, with no Learn more link", () => {
    const security = source("src/components/settings/Security.tsx");
    const noteStart = security.indexOf('data-testid="security-storage-sync-copy"');
    const noteBlock = security.slice(noteStart, security.indexOf("{lockPanelHeight", noteStart));

    // Regression guard for "reduce the text, just a quick note" — keep this
    // from creeping back into the old multi-paragraph explainer with a link.
    expect(noteBlock.match(/<p /g)).toHaveLength(2);
    expect(noteBlock).not.toContain("Learn more");
  });

  it("removes the Crash & Error Reports toggle from Settings", () => {
    const settings = source("src/components/Settings.tsx");

    expect(settings).not.toContain("Crash &amp; Error Reports");
    expect(settings).not.toContain("setCrashReportingEnabled");
    expect(settings).not.toContain('aria-label="Toggle crash reporting"');
  });

  it("drops the Preferences page", () => {
    const app = source("src/App.tsx");
    const popupUiState = source("src/lib/popup-ui-state.ts");
    const viewTypes = source("src/store/slices/types.ts");

    // "Remove this page, we can add it again when there will be more settings"
    // — with it go Theme, Display Currency and Nostr Autoconnect, whose
    // replacements (Bitcoin Unit / Fiat Currency) already live in Settings > App.
    expect(existsSync(resolve(repoRoot, "src/components/settings/Preferences.tsx"))).toBe(false);
    expect(app).not.toContain("settings-preferences");
    expect(popupUiState).not.toContain("settings-preferences");
    expect(viewTypes).not.toContain("settings-preferences");

    // The Bitcoin Unit dropdown replaced its dedicated page, so the route id
    // is dead weight — Preferences held the only link to it.
    expect(popupUiState).not.toContain("settings-bitcoin-units");
    expect(viewTypes).not.toContain("settings-bitcoin-units");
  });

  it("uses a warning treatment for test networks without changing every account network", () => {
    const spark = source("src/components/settings/SparkAccountSettings.tsx");
    const arkade = source("src/components/settings/ArkadeAccountSettings.tsx");
    const slider = source("src/components/settings/NetworkSlider.tsx");

    // "Change 'Regtest' button to yellow": every test network shares the
    // warning tone and only mainnet is green, on every account page.
    expect(spark).toContain('data-testid="spark-network-picker"');
    expect(arkade).toContain('data-testid="arkade-network-picker"');
    expect(spark).toContain("<NetworkPicker");
    expect(arkade).toContain("<NetworkPicker");
    expect(slider).toContain('test: "border-warning/35 bg-warning/15"');
    expect(slider).toContain('=== "mainnet" ? "mainnet" : "test"');
  });

  it("merges the Nostr private-key warnings into one alert", () => {
    const nostrAccount = source("src/components/settings/NostrAccount.tsx");
    const privateKeyWarnings = nostrAccount.match(/<AlertBanner\s+variant="warning"/g) ?? [];

    expect(privateKeyWarnings).toHaveLength(1);
    expect(nostrAccount).toContain(
      "Never share your private key. Anyone with it controls your Nostr identity.",
    );
    expect(nostrAccount).toContain(
      "This imported key is NOT recoverable from your 12-word phrase.",
    );
  });

  it("uses the exact reviewed Lightning-address claim copy", () => {
    const lightningAddress = source("src/components/settings/KaleidoswapHandle.tsx");

    expect(lightningAddress).toContain("Claim an address to receive from any Lightning wallet");
    expect(lightningAddress).not.toContain("Pick a name at");
  });

  it("uses a compact green Nostr Connect icon and renders client rows", () => {
    const nostrSettings = source("src/components/settings/NostrSettings.tsx");
    const nostrConnect = source("src/components/settings/NostrConnect.tsx");

    expect(nostrSettings).toContain(
      '<img src="/icons/nostr-icon.svg" alt="Nostr" className="size-5 object-contain" />',
    );
    expect(nostrSettings).toContain('<Icon name="key" className="size-5 shrink-0 text-primary" />');
    expect(nostrSettings).toContain(
      '<Icon name="call_received" className="size-5 shrink-0 text-network-arkade" />',
    );
    expect(nostrConnect).toContain('data-testid="nostr-connect-clients"');
    expect(nostrConnect).toContain("authorizedClientPubkeys.map");
    expect(nostrConnect).toContain("shortenClientPubkey");
  });

  it("keeps empty connected-app states visually distinct from populated cards", () => {
    const connectedSites = source("src/components/settings/ConnectedSites.tsx");

    expect(connectedSites).toContain('data-testid="connected-apps-empty"');
    expect(connectedSites).toContain('data-testid="nwc-connections-empty"');
    expect(connectedSites).toContain('data-testid="nip46-connections-empty"');
    expect(connectedSites.match(/border-dashed/g)).toHaveLength(3);
  });

  it("keeps Change Password card-free and uses the established Passkey icon", () => {
    const changePassword = source("src/components/settings/ChangePassword.tsx");
    const passkeyLogin = source("src/components/settings/PasskeyLogin.tsx");

    expect(changePassword).not.toContain("<InfoPanel");
    expect(changePassword).not.toContain("<Card");
    expect(passkeyLogin).toContain(
      '<Icon name="fingerprint" className="text-icon-2xl text-primary" />',
    );
  });

  it("uses Kaleido UI form controls for password and Lightning-address fields", () => {
    const changePassword = source("src/components/settings/ChangePassword.tsx");
    const lightningAddress = source("src/components/settings/KaleidoswapHandle.tsx");
    const backup = source("src/components/settings/BackupWallet.tsx");

    expect(changePassword).not.toContain("<h1");
    expect(changePassword.match(/<Label htmlFor=/g)).toHaveLength(3);
    expect(changePassword.match(/<Input\s/g)).toHaveLength(3);
    expect(changePassword).toContain('id="current-password"');
    expect(changePassword).toContain('id="new-password"');
    expect(changePassword).toContain('id="confirm-password"');
    expect(changePassword).toMatch(/<Button[\s\S]*variant="cta"/);

    expect(lightningAddress).toMatch(/<Label\s+htmlFor="lightning-address-name"/);
    expect(lightningAddress).toContain('id="lightning-address-name"');
    expect(backup).toContain('<Label htmlFor="recovery-password"');
  });

  it("uses the muted section treatment for the Lightning Address danger zone", () => {
    const lightningAddress = source("src/components/settings/KaleidoswapHandle.tsx");

    expect(lightningAddress).toContain(
      'className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1"',
    );
    expect(lightningAddress).not.toContain(
      'className="text-xs font-bold text-danger uppercase tracking-wider px-1"',
    );
  });

  it("uses the exact blocked recovery-phrase prompt and action copy", () => {
    const backup = source("src/components/settings/BackupWallet.tsx");

    expect(backup).toContain("Re-enter your password for backup viewing");
    expect(backup).toContain('placeholder="Your Wallet Password"');
    expect(backup).toContain("Decrypt Recovery Phrase");
    expect(backup).not.toContain("Re-enter your password to view your recovery phrase.");
  });

  it("orders Backup Wallet as phrase, warning, coverage, node backup, info", () => {
    const backup = source("src/components/settings/BackupWallet.tsx");

    const order = [
      "<RecoveryPhraseSection",
      "<BackupCoverageSection",
      "<RgbNodeBackupSection",
      "<BackupFooterNote",
    ].map((marker) => backup.indexOf(marker));

    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));

    // Inside the phrase section the warning banner follows the reveal card.
    const phraseSection = backup.slice(backup.indexOf("function RecoveryPhraseSection"));
    expect(phraseSection.indexOf("<SeedRevealOrUnlock")).toBeLessThan(
      phraseSection.indexOf("<AlertBanner"),
    );
  });

  it("explains what the recovery phrase does and does not cover", () => {
    const backup = source("src/components/settings/BackupWallet.tsx");

    expect(backup).toContain("What Backup Covers");
    // RGB is the one balance the phrase cannot rebuild — that is the whole
    // reason the node-archive section below it exists.
    expect(backup).toContain('data-testid="backup-coverage"');
    expect(backup).toContain("Spark, Arkade and Liquid balances");
    expect(backup).toContain("RGB asset state");
  });

  it("reuses the settings-card icon treatment for the locked phrase prompt", () => {
    const backup = source("src/components/settings/BackupWallet.tsx");

    // "Change icon style, use the same as the settings cards" — square muted
    // tile with a green glyph, not the old round info-tinted circle.
    expect(backup).toContain("size-10 shrink-0 items-center justify-center rounded-xl bg-muted");
    expect(backup).not.toContain("rounded-full bg-info/15 text-info");
  });

  it("uses title-case backup action copy", () => {
    const backup = source("src/components/settings/BackupWallet.tsx");

    expect(backup).toContain("Create Backup File");
    expect(backup).not.toContain("Create backup file");
  });

  it("moves the Storage & Sync copy off the About page and onto Security", () => {
    const about = source("src/components/settings/About.tsx");

    expect(about).not.toContain("Storage & Sync");
    expect(about).not.toContain('name="warning"');
    expect(about).not.toContain("about-storage-sync-copy");
    expect(about).not.toContain("Chrome Sync may transmit encrypted wallet data");
  });

  it("uses the reviewed borderless RGB UTXO hierarchy and shared controls", () => {
    const createUtxos = source("src/components/rgb/CreateRgbUtxosModal.tsx");

    expect(createUtxos.match(/<StepperNumberInput/g)).toHaveLength(3);
    expect(createUtxos).toContain('ariaLabel="Number of UTXOs"');
    expect(createUtxos).toContain('ariaLabel="Size per UTXO"');
    expect(createUtxos).toContain('ariaLabel="Fee rate"');
    expect(createUtxos).toContain('<Icon name="close"');
    expect(createUtxos).toContain('<Icon name="add_circle"');
    expect(createUtxos).not.toContain("LightningNetworkIcon");
    expect(createUtxos).not.toContain("rounded-xl bg-primary/10 px-3 py-2.5");
    expect(createUtxos).toMatch(/variant="cta"[\s\S]*?className="w-full"/);
  });

  it("uses surface states for the RGB Lightning transport switcher", () => {
    const nodeConnection = source("src/components/NodeConnection.tsx");

    expect(nodeConnection).toContain("bg-primary/15 text-primary shadow-inner");
    expect(nodeConnection).not.toContain('transport === opt.id\n                  ? "bg-primary text-background"');
  });

  it("places the exact RLN warning below its connection inputs", () => {
    const app = source("src/App.tsx");
    const nodeConnection = source("src/components/NodeConnection.tsx");
    const warningIndex = nodeConnection.indexOf('data-testid="rln-test-network-notice"');
    const directInputIndex = nodeConnection.indexOf('id="jwt"');
    const nwcInputIndex = nodeConnection.indexOf('id="nwc-uri"');

    expect(app).not.toContain("Advanced · test networks only.");
    expect(nodeConnection).toContain(
      "Test networks only. Connecting a node replaces your node-less RGB connection.",
    );
    expect(nodeConnection).toMatch(/<AlertBanner\s+variant="warning"/);
    expect(warningIndex).toBeGreaterThan(directInputIndex);
    expect(warningIndex).toBeGreaterThan(nwcInputIndex);
  });
});
