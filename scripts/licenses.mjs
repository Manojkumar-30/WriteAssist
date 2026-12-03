// Collects the license texts of everything compiled or bundled into a binary release.
// Usage: node scripts/licenses.mjs <output file>
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const output = process.argv[2] ?? "THIRD_PARTY_LICENSES.txt";
const NOTICE = /^(licen[sc]e|copying|notice|copyright)/i;

function texts(directory) {
  return readdirSync(directory)
    .filter((name) => NOTICE.test(name) && statSync(join(directory, name)).isFile())
    .map((name) => `--- ${name} ---\n${readFileSync(join(directory, name), "utf8").trim()}`);
}

const entries = [];
const add = (name, version, license, directory) =>
  entries.push({
    title: `${name} ${version} (${license ?? "see files"})`,
    files: texts(directory),
  });

const metadata = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--format-version",
      "1",
      "--locked",
      "--filter-platform",
      "x86_64-pc-windows-msvc",
    ],
    { encoding: "utf8", maxBuffer: 1 << 28 },
  ),
);
const used = new Set(metadata.resolve.nodes.map((node) => node.id));
for (const pkg of metadata.packages) {
  if (pkg.source && used.has(pkg.id)) {
    add(pkg.name, pkg.version, pkg.license, dirname(pkg.manifest_path));
  }
}

// Production npm packages of the desktop app and the extension, and their dependencies.
const seen = new Set();
function npm(name, from) {
  let at = from;
  while (!existsSync(join(at, "node_modules", name, "package.json"))) {
    if (dirname(at) === at) throw new Error(`cannot find npm package ${name}`);
    at = dirname(at);
  }
  const directory = realpathSync(join(at, "node_modules", name));
  if (seen.has(directory)) return;
  seen.add(directory);
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  if (!manifest.name.startsWith("@writeassist/")) {
    add(manifest.name, manifest.version, manifest.license, directory);
  }
  // pnpm places a package's dependencies beside it in the store.
  for (const child of Object.keys(manifest.dependencies ?? {})) npm(child, directory);
}
for (const app of ["apps/desktop", "apps/extension"]) {
  const manifest = JSON.parse(readFileSync(`${app}/package.json`, "utf8"));
  for (const name of Object.keys(manifest.dependencies ?? {})) npm(name, realpathSync(app));
}
// Build tools whose own code ends up in the output (runtime helpers and base styles).
for (const [app, name] of [
  ["apps/extension", "wxt"],
  ["apps/desktop", "tailwindcss"],
]) {
  const directory = realpathSync(join(app, "node_modules", name));
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  add(name, manifest.version, manifest.license, directory);
}

const unlisted = entries.filter((e) => e.files.length === 0).map((e) => e.title);
const body = entries
  .sort((a, b) => a.title.localeCompare(b.title))
  .map(
    (e) =>
      `${"=".repeat(78)}\n${e.title}\n${e.files.join("\n\n") || "No license file in the package; see its declared license above."}`,
  )
  .join("\n\n");
writeFileSync(output, `Third-party software included in this WriteAssist build.\n\n${body}\n`);
console.log(`${entries.length} packages, ${unlisted.length} without a license file`);
