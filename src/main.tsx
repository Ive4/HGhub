import "./legacyRuntime";
import "./index.css";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import CacheSettings from "./plugins/CacheSettings";
import { AppProvider } from "./store";
import { invoke } from "@tauri-apps/api/core";


/* 运行期错误统一落到 debug.log，便于自查 */
function report(kind: string, msg: string) {
  invoke("debug_log", { msg: `[${kind}] ${msg}` }).catch(() => {});
}
window.addEventListener("error", (e) => {
  report("error", `${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`);
});
window.addEventListener("unhandledrejection", (e) => {
  report("reject", String((e.reason && (e.reason.stack || e.reason.message)) || e.reason));
});

const view = new URLSearchParams(window.location.search);
const cacheWindow = view.get("view") === "cache-settings";
if (cacheWindow) {
  const theme = view.get("theme") === "light" ? "light" : "dark";
  document.documentElement.classList.toggle("theme-light", theme === "light");
  document.documentElement.style.colorScheme = theme;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {cacheWindow ? <CacheSettings/> : <AppProvider>
      <App />
    </AppProvider>}
  </React.StrictMode>,
);
