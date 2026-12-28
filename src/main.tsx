import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { loadSettings } from "./lib/settings";
import { applyTheme } from "./lib/theme";
import "highlight.js/styles/github-dark.css";
import "./index.css";

// Before the first paint; App takes over from here.
applyTheme(loadSettings().theme)();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
