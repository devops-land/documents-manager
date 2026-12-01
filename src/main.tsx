import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./live.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable + offline (see public/sw.js). Not in dev, so hot reload stays simple.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").then((reg) => {
      // Pick up a newer sw.js when the hosted build changes.
      void reg.update();
      reg.addEventListener("updatefound", () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener("statechange", () => {
          if (next.state === "installed" && navigator.serviceWorker.controller) next.postMessage("SKIP_WAITING");
        });
      });
    });
  });
}
