/* App shell: boot settings + vault, then unlock gate or the main document UI. */
import { useEffect, useState } from "react";
import { MainScreen } from "./app/MainScreen";
import { Unlock } from "./components/Unlock";
import { cleanupOldData } from "./lib/db";
import { initSettings } from "./lib/settings";
import { initVault, startIdleLock, useVault } from "./lib/vault";

export type { Toast } from "./app/MainScreen";

export default function App() {
  const [ready, setReady] = useState(false);
  const vault = useVault();
  useEffect(() => {
    (async () => {
      await initSettings();
      await initVault();
      await cleanupOldData();
      startIdleLock();
      setReady(true);
    })();
  }, []);
  if (!ready) return <div data-testid="app-booting" aria-busy="true" />;
  if (vault.hasVault && !vault.unlocked) return <Unlock />;
  return <MainScreen />;
}
