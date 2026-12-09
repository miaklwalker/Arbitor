import "./styles.css";
import { aiDevtoolsPlugin } from "@tanstack/react-ai-devtools";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("No #root element.");

createRoot(root).render(
    <StrictMode>
        <App />
        {import.meta.env.DEV ? <TanStackDevtools plugins={[aiDevtoolsPlugin()]} eventBusConfig={{ connectToServerBus: true }} /> : null}
    </StrictMode>,
);
