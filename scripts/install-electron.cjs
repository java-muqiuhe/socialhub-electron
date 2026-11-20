const { spawnSync } = require("node:child_process");
const { cpSync, existsSync, mkdirSync, readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { dirname, join } = require("node:path");

process.env.ELECTRON_MIRROR ||= "https://npmmirror.com/mirrors/electron/";

const installer = require.resolve("electron/install.js");
const result = spawnSync(process.execPath, [installer], { stdio: "inherit" });

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const electronPackagePath = require.resolve("electron/package.json");
const electronPackage = JSON.parse(readFileSync(electronPackagePath, "utf8"));
const runtimeRoot =
  process.env.SOCIALHUB_ELECTRON_RUNTIME ||
  join(
    process.env.LOCALAPPDATA || join(homedir(), ".cache"),
    "SocialHubElectron",
    "runtime",
    `electron-${electronPackage.version}`
  );
const runtimeExecutable = join(
  runtimeRoot,
  process.platform === "win32" ? "electron.exe" : "electron"
);

if (!existsSync(runtimeExecutable)) {
  mkdirSync(runtimeRoot, { recursive: true });
  console.log(`Preparing Electron runtime: ${runtimeRoot}`);
  cpSync(join(dirname(electronPackagePath), "dist"), runtimeRoot, {
    recursive: true,
    force: true
  });
}

if (!existsSync(runtimeExecutable)) {
  throw new Error(`Electron runtime copy failed: ${runtimeExecutable}`);
}
