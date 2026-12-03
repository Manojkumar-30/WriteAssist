import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Popup } from "../../src/popup/Popup";
import "../../src/popup/popup.css";

const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
dark.addEventListener("change", theme);
theme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Popup />
  </StrictMode>,
);
