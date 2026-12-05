import { createRoot } from "react-dom/client";
import App from "./App";
import SettingsView from "./SettingsView";
// Inter ships inside the app (OFL-1.1), so text looks the same on every PC and needs no network.
import "@fontsource-variable/inter";
// Display face for titles and big numbers: designed in Indonesia, OFL-1.1.
import "@fontsource-variable/plus-jakarta-sans";
import "./island.css";

// One bundle, two windows: the Island and Settings (opened with ?view=settings).
const settings = new URLSearchParams(location.search).get("view") === "settings";
createRoot(document.getElementById("root")!).render(settings ? <SettingsView /> : <App />);
