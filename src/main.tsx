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
  addEventListener("load", () => void navigator.serviceWorker.register("/sw.js"));
}
