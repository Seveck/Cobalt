import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts";
import "./index.css";
import "./i18n";
import App from "./App";
import { AppErrorBoundary } from "./components/shell/AppErrorBoundary";

const root = document.getElementById("root");
if (!root) {
  throw new Error("#root element missing in index.html");
}

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
