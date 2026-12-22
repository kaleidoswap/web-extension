import React from "react";
import ReactDOM from "react-dom/client";
import ConfirmationApp from "./App";
import "../index.css";
import "./popup-layout.css";
import { i18nReady } from "@/i18n";

void i18nReady.then(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <ConfirmationApp />
    </React.StrictMode>,
  );
});
