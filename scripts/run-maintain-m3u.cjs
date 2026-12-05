const { existsSync } = require("node:fs");
const { resolve } = require("node:path");
const { spawnSync } = require("node:child_process");

const rootDir = resolve(__dirname, "..");
const bundledScript = resolve(rootDir, "dist", "maintain-m3u.js");
const args = process.argv.slice(2);

if (existsSync(bundledScript)) {
  const result = spawnSync(process.execPath, [bundledScript, ...args], {
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

const registerHook = resolve(rootDir, "tests", "register.mjs");
const tsScript = resolve(rootDir, "scripts", "maintain-m3u.ts");
const result = spawnSync(
  process.execPath,
  ["--import", registerHook, tsScript, ...args],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
