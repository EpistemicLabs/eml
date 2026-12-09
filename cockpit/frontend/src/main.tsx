import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import "@xterm/xterm/css/xterm.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/schibsted-grotesk";
// The redesign's fonts (decision desks-flat-order-geist-fonts); index.css names them.
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./index.css";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { PanelSourceContext } from "@/lib/engram-panel";
import { App } from "@/App";
import { AccountGate } from "@/components/first-run/AccountGate";
import { FirstRunGate } from "@/components/first-run/FirstRun";
import { SingleWindowGate } from "@/components/app/SingleWindowGate";
import { installSpaceHeader } from "@/lib/space-fetch";
import { registerServiceWorker } from "@/lib/push";

// Every host request names the active brain space (lib/space-fetch.ts).
installSpaceHeader();
// Push messages and taps on them (public/sw.js).
registerServiceWorker();

const queryClient = new QueryClient({
  defaultOptions: {
    // Same defaults as packages/web's Providers — the brain views were
    // written against them (30s freshness, no refetch storms on focus).
    queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
  },
});

function Root() {
  const [source, setSource] = useState<string[] | null>(null);
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <PanelSourceContext.Provider value={{ source, setSource }}>
            {/* The account comes first: nobody without an invite makes a brain (setup.ts answers the account routes). */}
            <AccountGate>
              <FirstRunGate>
                <SingleWindowGate>
                  <App />
                </SingleWindowGate>
              </FirstRunGate>
            </AccountGate>
          </PanelSourceContext.Provider>
        </BrowserRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
