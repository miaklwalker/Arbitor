import "./styles.css";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("No #root element.");
const Devtools = import.meta.env.DEV ? lazy(() => import("./simulator-devtools.tsx")) : null;

createRoot(root).render(
    <StrictMode>
        {Devtools ? <Suspense fallback={null}><Devtools /></Suspense> : <App />}
    </StrictMode>,
);
