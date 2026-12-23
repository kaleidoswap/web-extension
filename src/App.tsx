import { lazy, Suspense, useDeferredValue, useEffect, useState } from "react";
import {
  ErrorBoundary,
  PageHeader,
  ScrollArea,
  SectionTitle,
  PageShell,
  Toaster,
} from "kaleido-ui";
import { Dashboard } from "@/components/Dashboard";
import { IncomingNotifications } from "./components/shared/IncomingNotifications";
import { LockScreen } from "@/components/LockScreen";
import { UnlockReveal } from "@/components/shared/UnlockReveal";
import { useUriIntent } from "@/hooks/useUriIntent";

// Lazily loaded — not needed on the initial render path.
const loadDeposit = () => import("@/components/Deposit");
const loadWithdraw = () => import("@/components/Withdraw");
const loadSettings = () => import("@/components/Settings");
const loadSwap = () => import("@/components/Swap");
const loadAssetDetail = () => import("@/components/AssetDetail");
const loadActivity = () => import("@/components/Activity");

// The screens one tap away from the dashboard. Fetched while the popup idles,
// so opening them never waits on a chunk.
const PRIMARY_SCREEN_LOADERS = [
  loadSwap,
  loadActivity,
  loadDeposit,
  loadWithdraw,
  loadAssetDetail,
  loadSettings,
];

const Deposit = lazy(() => loadDeposit().then((m) => ({ default: m.Deposit })));
const Withdraw = lazy(() => loadWithdraw().then((m) => ({ default: m.Withdraw })));
const LnurlAuth = lazy(() =>
  import("@/components/LnurlAuth").then((m) => ({ default: m.LnurlAuth })),
);
const LnurlWithdraw = lazy(() =>
  import("@/components/LnurlWithdraw").then((m) => ({ default: m.LnurlWithdraw })),
);
const Usdb = lazy(() => import("@/components/Usdb").then((m) => ({ default: m.Usdb })));
const Bridge = lazy(() => import("@/components/Bridge").then((m) => ({ default: m.Bridge })));
const Settings = lazy(() => loadSettings().then((m) => ({ default: m.Settings })));
const NodeConnection = lazy(() =>
  import("@/components/NodeConnection").then((m) => ({ default: m.NodeConnection })),
);
const PhoneCompanion = lazy(() => import("@/components/PhoneCompanion"));
const Onboarding = lazy(() =>
  import("@/components/Onboarding").then((m) => ({ default: m.Onboarding })),
);
const Swap = lazy(() => loadSwap().then((m) => ({ default: m.Swap })));
const AssetDetail = lazy(() => loadAssetDetail().then((m) => ({ default: m.AssetDetail })));
const Activity = lazy(() => loadActivity().then((m) => ({ default: m.Activity })));
const Welcome = lazy(() => import("@/components/Welcome").then((m) => ({ default: m.Welcome })));
const NostrSettings = lazy(() =>
  import("@/components/settings/NostrSettings").then((m) => ({ default: m.NostrSettings })),
);
const NostrAccount = lazy(() =>
  import("@/components/settings/NostrAccount").then((m) => ({ default: m.NostrAccount })),
);
const NostrConnect = lazy(() =>
  import("@/components/settings/NostrConnect").then((m) => ({ default: m.NostrConnect })),
);
const NostrWalletConnect = lazy(() =>
  import("@/components/settings/NostrWalletConnect").then((m) => ({
    default: m.NostrWalletConnect,
  })),
);
const KaleidoswapHandle = lazy(() =>
  import("@/components/settings/KaleidoswapHandle").then((m) => ({ default: m.KaleidoswapHandle })),
);
const LightningNwc = lazy(() =>
  import("@/components/settings/LightningNwc").then((m) => ({
    default: m.LightningNwc,
  })),
);
const About = lazy(() => import("@/components/settings/About").then((m) => ({ default: m.About })));
const SendFeedback = lazy(() =>
  import("@/components/settings/SendFeedback").then((m) => ({ default: m.SendFeedback })),
);
const ChangePassword = lazy(() =>
  import("@/components/settings/ChangePassword").then((m) => ({ default: m.ChangePassword })),
);
const PasskeyLogin = lazy(() =>
  import("@/components/settings/PasskeyLogin").then((m) => ({ default: m.PasskeyLogin })),
);
const BackupWallet = lazy(() =>
  import("@/components/settings/BackupWallet").then((m) => ({ default: m.BackupWallet })),
);
const ConnectedSites = lazy(() =>
  import("@/components/settings/ConnectedSites").then((m) => ({ default: m.ConnectedSites })),
);
const Security = lazy(() =>
  import("@/components/settings/Security").then((m) => ({ default: m.Security })),
);
const ArkadeSettings = lazy(() =>
  import("@/components/settings/ArkadeSettings").then((m) => ({ default: m.ArkadeSettings })),
);

const ArkadeIntentsPage = lazy(() =>
  import("@/components/settings/ArkadeIntentsSettings").then((m) => ({
    default: m.ArkadeIntentsPage,
  })),
);

const RgbAccountSettings = lazy(() =>
  import("@/components/settings/RgbAccountSettings").then((m) => ({
    default: m.RgbAccountSettings,
  })),
);
const RgbL1AccountSettings = lazy(() =>
  import("@/components/settings/RgbL1AccountSettings").then((m) => ({
    default: m.RgbL1AccountSettings,
  })),
);
const LiquidAccountSettings = lazy(() =>
  import("@/components/settings/LiquidAccountSettings").then((m) => ({
    default: m.LiquidAccountSettings,
  })),
);
const BarkAccountSettings = lazy(() =>
  import("@/components/settings/BarkAccountSettings").then((m) => ({
    default: m.BarkAccountSettings,
  })),
);
const RgbUtxosPage = lazy(() =>
  import("@/components/settings/RgbUtxosPage").then((m) => ({ default: m.RgbUtxosPage })),
);
const RgbOffersPage = lazy(() =>
  import("@/components/settings/RgbOffersPage").then((m) => ({ default: m.RgbOffersPage })),
);
const RgbIssueAssetPage = lazy(() =>
  import("@/components/settings/RgbIssueAssetPage").then((m) => ({
    default: m.RgbIssueAssetPage,
  })),
);
const RgbBackupSettings = lazy(() =>
  import("@/components/settings/RgbBackupSettings").then((m) => ({
    default: m.RgbBackupSettings,
  })),
);
const SparkAccountSettings = lazy(() =>
  import("@/components/settings/SparkAccountSettings").then((m) => ({
    default: m.SparkAccountSettings,
  })),
);
const ArkadeAccountSettings = lazy(() =>
  import("@/components/settings/ArkadeAccountSettings").then((m) => ({
    default: m.ArkadeAccountSettings,
  })),
);
const ExperimentalFeatures = lazy(() =>
  import("@/components/settings/ExperimentalFeatures").then((m) => ({
    default: m.ExperimentalFeatures,
  })),
);
import { useWalletStore } from "@/store/wallet-store";
import { useBtcPrice } from "@/hooks/use-btc-price";
import { useAppInitializer } from "@/hooks/use-app-initializer";
import { useLightningAddressLink } from "@/hooks/use-lightning-address-link";
import { LoadingState } from "@/components/shared/loading-state";
import { useDomLocalization } from "@/i18n/dom-localizer";
import { SUPPORTED_ACCOUNT_NETWORKS } from "@/lib/wallet/networks";
import { NetworkPicker } from "@/components/settings/NetworkSlider";
import { ConfirmHost } from "@/components/shared/ConfirmHost";
// -------------------------------------------------------------------------
// Settings sub-screen wrapper
// -------------------------------------------------------------------------

function RgbNodeSubScreen() {
  const accounts = useWalletStore((s) => s.accounts);
  const updateAccountNetwork = useWalletStore((s) => s.updateAccountNetwork);
  const closeNetworkSettings = useWalletStore((s) => s.closeNetworkSettings);
  const handleBack = () => closeNetworkSettings("settings-account-rgb");
  // Canonical page layout: fixed PageHeader outside the scroller, content in
  // a flex-1 ScrollArea — the header never scrolls away with the content.
  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="RGB Lightning" onBack={handleBack} />
      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-3 px-4 pt-2 pb-28"
      >
        <section className="space-y-3">
          <SectionTitle>Network</SectionTitle>
          <NetworkPicker
            account="RGB"
            networks={SUPPORTED_ACCOUNT_NETWORKS.RGB}
            current={accounts.RGB.network}
            onSave={(network) => updateAccountNetwork("RGB", network)}
          />
        </section>
        <NodeConnection />
      </ScrollArea>
    </div>
  );
}

type AppView = ReturnType<typeof useWalletStore.getState>["currentView"];
type RouteConfig = {
  element: React.ReactNode;
  showToaster?: boolean;
  useErrorBoundary?: boolean;
  pageClassName?: string;
};

type PublicView = Extract<AppView, "onboarding" | "phone-companion" | "lock-screen" | "welcome">;

const PUBLIC_ROUTES: Record<PublicView, RouteConfig> = {
  "phone-companion": { element: <PhoneCompanion />, useErrorBoundary: true },
  onboarding: {
    element: <Onboarding />,
    showToaster: true,
  },
  "lock-screen": {
    element: <LockScreen />,
    showToaster: true,
  },
  welcome: {
    element: <Welcome />,
    showToaster: true,
  },
};

const AUTHENTICATED_ROUTES: Partial<Record<AppView, RouteConfig>> = {
  dashboard: {
    element: <Dashboard />,
    showToaster: true,
    useErrorBoundary: true,
    pageClassName: "min-h-screen bg-background",
  },
  deposit: {
    element: <Deposit />,
    showToaster: true,
    useErrorBoundary: true,
  },
  withdraw: {
    element: <Withdraw />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "lnurl-auth": {
    element: <LnurlAuth />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "lnurl-withdraw": {
    element: <LnurlWithdraw />,
    showToaster: true,
    useErrorBoundary: true,
  },
  swap: {
    element: <Swap />,
    useErrorBoundary: true,
  },
  "asset-detail": {
    element: <AssetDetail />,
    useErrorBoundary: true,
  },
  "activity-list": {
    element: <Activity />,
    useErrorBoundary: true,
  },
  usdb: {
    element: <Usdb />,
    showToaster: true,
    useErrorBoundary: true,
  },
  bridge: {
    element: <Bridge />,
    showToaster: true,
    useErrorBoundary: true,
  },
  settings: {
    element: <Settings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-nostr": {
    element: <NostrSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-nostr-account": {
    element: <NostrAccount />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-nostr-connect": {
    element: <NostrConnect />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-nostr-wallet-connect": {
    element: <NostrWalletConnect />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-kaleidoswap-handle": {
    element: <KaleidoswapHandle />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-lightning-nwc": {
    element: <LightningNwc />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-about": {
    element: <About />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-send-feedback": {
    element: <SendFeedback />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-change-password": {
    element: <ChangePassword />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-passkey-login": {
    element: <PasskeyLogin />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-backup": {
    element: <BackupWallet />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-connected-sites": {
    element: <ConnectedSites />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-security": {
    element: <Security />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-arkade": {
    element: <ArkadeSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-arkade-intents": {
    element: <ArkadeIntentsPage />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-account-rgb": {
    element: <RgbAccountSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-account-rgb-l1": {
    element: <RgbL1AccountSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-account-liquid": {
    element: <LiquidAccountSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-account-bark": {
    element: <BarkAccountSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-account-spark": {
    element: <SparkAccountSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-account-arkade": {
    element: <ArkadeAccountSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-experimental": {
    element: <ExperimentalFeatures />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-rgb-node": {
    element: <RgbNodeSubScreen />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-rgb-utxos": {
    element: <RgbUtxosPage />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-rgb-offers": {
    element: <RgbOffersPage />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-rgb-issue": {
    element: <RgbIssueAssetPage />,
    showToaster: true,
    useErrorBoundary: true,
  },
  "settings-rgb-backup": {
    element: <RgbBackupSettings />,
    showToaster: true,
    useErrorBoundary: true,
  },
};

function renderRoute(config: RouteConfig): React.ReactNode {
  let content = (
    <>
      {config.element}
      {config.showToaster ? <Toaster /> : null}
      <ConfirmHost />
    </>
  );

  if (config.pageClassName) {
    content = <div className={config.pageClassName}>{content}</div>;
  }

  content = <Suspense>{content}</Suspense>;

  if (config.useErrorBoundary) {
    content = <ErrorBoundary>{content}</ErrorBoundary>;
  }

  return content;
}

// -------------------------------------------------------------------------
// App
// -------------------------------------------------------------------------

function App() {
  useDomLocalization();
  const currentView = useWalletStore((s) => s.currentView);
  const isFirstTime = useWalletStore((s) => s.isFirstTime);
  const isLocked = useWalletStore((s) => s.isLocked);
  const isAppLoading = useWalletStore((s) => s.startupHydrating);
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const setPendingLnurlIntent = useWalletStore((s) => s.setPendingLnurlIntent);
  const setPendingSendUri = useWalletStore((s) => s.setPendingSendUri);

  // Where a URI intent wants to land. Held rather than navigated to
  // immediately: `useAppInitializer` restores the last view from persisted
  // state several awaits into boot, and would overwrite an early
  // `setCurrentView`. The effect below applies this once boot has settled.
  const [intentView, setIntentView] = useState<AppView | null>(null);

  // Handle protocol intents (bitcoin:, lightning:, lnurl:, etc.)
  useUriIntent({
    onIntent(intent) {
      if (
        intent.type === "bitcoin-onchain" ||
        intent.type === "lightning-payment" ||
        // Generic LNURL (pay or unknown) — withdraw handles it
        intent.type === "lnurl"
      ) {
        // Hand the raw URI to Withdraw — its destination hook already decodes
        // BIP-21, BOLT11, LNURL and Liquid URIs, including the amount.
        setPendingSendUri(intent.uri);
        setIntentView("withdraw");
      } else if (intent.type === "lnurl-auth") {
        setPendingLnurlIntent({ type: "auth", lnurl: String(intent.payload?.lnurl ?? "") });
        setIntentView("lnurl-auth");
      } else if (intent.type === "lnurl-withdraw") {
        setPendingLnurlIntent({ type: "withdraw", lnurl: String(intent.payload?.lnurl ?? "") });
        setIntentView("lnurl-withdraw");
      }
    },
  });

  // Apply the captured intent once the wallet is booted and unlocked, so it
  // wins over the restored view. Holding it across the lock screen means a
  // link clicked against a locked wallet still lands on the right screen after
  // the user unlocks, instead of being dropped.
  useEffect(() => {
    if (!intentView) return;
    if (isAppLoading) return;
    if (isFirstTime) {
      // No wallet to pay from — drop the intent rather than ambushing the user
      // with a send screen the moment onboarding finishes.
      setIntentView(null);
      setPendingSendUri(null);
      setPendingLnurlIntent(null);
      return;
    }
    if (isLocked) return;
    setCurrentView(intentView);
    setIntentView(null);
  }, [
    intentView,
    isAppLoading,
    isFirstTime,
    isLocked,
    setCurrentView,
    setPendingSendUri,
    setPendingLnurlIntent,
  ]);

  // Initialization (onboarding, storage loading, auto-connect)
  useAppInitializer();

  // After Spark connects (e.g. post-restore), link any existing Lightning address
  useLightningAddressLink();

  // Fetch and keep BTC price up-to-date (polls every 5 min)
  useBtcPrice();

  // While a screen's chunk is still loading, keep the current screen up
  // instead of blanking the popup. Reset across a lock so an unlock never
  // starts from the screen that was open before it.
  const deferredView = useDeferredValue(isLocked ? null : currentView);
  const shownView = deferredView ?? currentView;

  const canPreloadScreens = !isAppLoading && !isLocked && !isFirstTime;
  useEffect(() => {
    if (!canPreloadScreens) return;
    const preload = () => {
      for (const load of PRIMARY_SCREEN_LOADERS) void load().catch(() => undefined);
    };
    const idle = window.requestIdleCallback(preload, { timeout: 3000 });
    return () => window.cancelIdleCallback(idle);
  }, [canPreloadScreens]);

  if (isAppLoading) {
    // Boot usually ends within a frame or two and leads to either the lock
    // screen or the dashboard, so the page stays plain and the loader only
    // fades in when the wait is long enough to notice.
    return (
      <PageShell>
        <LoadingState label="Loading KaleidoSwap" />
      </PageShell>
    );
  }

  // Onboarding and lock screens are intentionally outside ErrorBoundary —
  // they must always render to let users recover or reset.
  if (isFirstTime && currentView === "phone-companion") {
    return renderRoute(PUBLIC_ROUTES["phone-companion"]);
  }

  if (isFirstTime && currentView === "onboarding") {
    return renderRoute(PUBLIC_ROUTES.onboarding);
  }

  if (isLocked || currentView === "lock-screen") {
    return renderRoute(PUBLIC_ROUTES["lock-screen"]);
  }

  if (currentView === "welcome") {
    return renderRoute(PUBLIC_ROUTES.welcome);
  }

  // All authenticated views are wrapped in ErrorBoundary so a render crash
  // shows a recoverable error screen instead of a blank popup.
  const route = AUTHENTICATED_ROUTES[shownView] ?? AUTHENTICATED_ROUTES.dashboard;
  return (
    <>
      {renderRoute(route!)}
      <IncomingNotifications />
      <UnlockReveal />
    </>
  );
}

export default App;
