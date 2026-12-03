import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/target/**",
      "**/node_modules/**",
      "**/src-tauri/gen/**",
      "**/.output/**",
      "**/.wxt/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: Object.fromEntries(
        ["process", "console", "fetch", "WebSocket", "Buffer", "setTimeout"].map((n) => [
          n,
          "readonly",
        ]),
      ),
    },
  },
);
