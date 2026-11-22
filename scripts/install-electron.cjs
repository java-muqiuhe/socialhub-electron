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

// 手动复制出来的目录不会带上安装器才会写入的 AppContainer ACL；
// 缺少该权限时，Windows 11 部分版本上沙箱子进程（GPU 等）无法读取运行时文件而启动失败。
// 参见 electron/electron#51761、#52098。授予失败不阻断安装。
if (process.platform === "win32") {
  const grant = spawnSync(
    "icacls",
    [
      runtimeRoot,
      "/grant",
      "*S-1-15-2-1:(OI)(CI)(RX)",
      "*S-1-15-2-2:(OI)(CI)(RX)",
      "/T"
    ],
    { stdio: "pipe" }
  );
  if (grant.status !== 0) {
    console.warn(`icacls grant failed (exit ${grant.status}); sandboxed child processes may fail to start`);
  }
}
