import { defineConfig } from "wxt";
import identity from "./identity.json";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // `chrome.*` is used directly; Chrome and Edge are the only targets.
  imports: false,
  manifest: ({ mode }) => ({
    name: "WriteAssist",
    description: "Private grammar and writing suggestions, checked on your own computer.",
    // Fixed identity for unpacked builds, including the GitHub download. Store releases
    // are assigned their own IDs.
    key:
      mode === "production" && !process.env.WRITEASSIST_SIDELOAD
        ? undefined
        : identity.developmentKey,
    permissions: ["nativeMessaging", "storage", "scripting", "activeTab"],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    // Only the automated test build is granted a site in advance.
    host_permissions: mode === "e2e" ? ["http://127.0.0.1/*", "http://localhost/*"] : [],
    incognito: "not_allowed",
    icons: { 32: "icon/32.png", 128: "icon/128.png" },
    action: { default_title: "WriteAssist" },
    commands: {
      "open-panel": {
        suggested_key: { default: "Alt+Shift+W" },
        description: "Show WriteAssist suggestions for the current field",
      },
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; connect-src 'none'",
    },
  }),
});
