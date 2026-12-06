import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

// One-time cleanup (Phase 13): an older build kept the chosen model under this key.
// Nothing reads or writes it any more; the model comes from the admin assignments.
try {
  localStorage.removeItem("selectedModel");
} catch {
  // Storage unavailable (private window, blocked): nothing to clean.
}

createRoot(document.getElementById("root")!).render(<App />);
