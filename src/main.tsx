import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DiscPromptWindow } from "./DiscPrompt";
import "./styles.css";

const isPrompt = location.hash === "#disc-prompt";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isPrompt ? <DiscPromptWindow /> : <App />}
  </React.StrictMode>,
);
