const { spawn } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { dirname, join } = require("node:path");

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
const electronExecutable = join(
  runtimeRoot,
  process.platform === "win32" ? "electron.exe" : "electron"
);

if (!existsSync(electronExecutable)) {
  console.error("Electron runtime is missing. Run pnpm install first.");
  process.exit(1);
}

const electronVitePackagePath = require.resolve("electron-vite/package.json");
const electronVitePackage = JSON.parse(readFileSync(electronVitePackagePath, "utf8"));
const electronViteCli = join(
  dirname(electronVitePackagePath),
  electronVitePackage.bin["electron-vite"]
);
const child = spawn(process.execPath, [electronViteCli, ...process.argv.slice(2)], {
  env: { ...process.env, ELECTRON_EXEC_PATH: electronExecutable },
  stdio: "inherit"
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) {
      child.kill(signal);
    }
  });
}

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
