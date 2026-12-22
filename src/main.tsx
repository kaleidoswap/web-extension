import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { i18nReady } from "@/i18n";
import { isPopupView, isTabView } from "@/lib/runtime/view-context";
import {
  buildCrashReport,
  isCrashReportingEnabledSync,
  watchCrashReportingPref,
  sendReport,
} from "@/lib/crash-reporter";

// Mark the rendering surface explicitly. Viewport dimensions are not a reliable
// proxy: a 400×800 popup crosses the first side-panel breakpoint, inflating
// every rem-based font/control by 6.25% and causing browser-specific overlaps.
// Popup and tab URLs are explicit; the unmarked wallet surface is the MV3 side
// panel.
if (isTabView()) {
  document.documentElement.classList.add("ks-tab-view");
} else if (isPopupView()) {
  document.documentElement.classList.add("ks-popup-view");
} else {
  document.documentElement.classList.add("ks-side-panel");
}

// Popup-side crash reporting.
//
// The service worker reported its unhandled rejections, but nothing reported a
// crash in the popup — so the failures a user actually SEES (the error screen,
// or a dead view) never reached us, while background promise rejections did.
//
// kaleido-ui's ErrorBoundary exposes no onError hook, so the report is taken at
// the React root instead: React 19 routes render errors to onCaughtError when a
// boundary handles them and onUncaughtError when none does, which covers both.
// Opt-in and redacted, exactly like the background path, and fire-and-forget so
// telemetry never blocks a render.
function reportRenderCrash(scope: string, error: unknown, info?: { componentStack?: string }) {
  if (!isCrashReportingEnabledSync()) return;
  void sendReport(
    buildCrashReport(
      scope,
      error,
      info?.componentStack ? { componentStack: info.componentStack } : undefined,
    ),
  ).catch(() => {
    /* best-effort */
  });
}

watchCrashReportingPref();

// Async failures in the popup, mirroring the service worker's handler.
window.addEventListener("unhandledrejection", (event) => {
  reportRenderCrash("popup:unhandledrejection", event.reason);
});

void i18nReady.then(() => {
  ReactDOM.createRoot(document.getElementById("root")!, {
    onCaughtError: (error, info) => reportRenderCrash("popup:caught", error, info),
    onUncaughtError: (error, info) => reportRenderCrash("popup:uncaught", error, info),
  }).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
