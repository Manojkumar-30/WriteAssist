// Writes a CycloneDX 1.5 SBOM covering Cargo and npm production dependencies.
// Usage: node scripts/sbom.mjs [output.json]
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const run = (command) =>
  JSON.parse(execSync(command, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));

const component = (type, name, version, license) => ({
  type: "library",
  name,
  version,
  purl: `pkg:${type}/${name.replace("@", "%40")}@${version}`,
  ...(license ? { licenses: [{ expression: license }] } : {}),
});

const cargo = run("cargo metadata --format-version 1 --locked")
  .packages.filter((p) => p.source)
  .map((p) => component("cargo", p.name, p.version, p.license?.replaceAll("/", " OR ")));

const npm = Object.entries(run("pnpm -r licenses list --prod --json")).flatMap(
  ([license, packages]) =>
    packages.flatMap((p) => p.versions.map((v) => component("npm", p.name, v, license))),
);

const output = process.argv[2] ?? "dist/sbom.cdx.json";
mkdirSync(dirname(output), { recursive: true });
writeFileSync(
  output,
  JSON.stringify(
    { bomFormat: "CycloneDX", specVersion: "1.5", version: 1, components: [...cargo, ...npm] },
    null,
    2,
  ),
);
console.log(`${output}: ${cargo.length} cargo and ${npm.length} npm components`);
