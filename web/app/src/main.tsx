import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { applyColorVars } from "./colors.ts";
import "./theme.css";
import "./styles.css";

applyColorVars();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
