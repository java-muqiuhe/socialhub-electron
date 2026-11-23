import { app } from "electron";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface AppPaths {
  data: string;
  secure: string;
  logs: string;
  screenshots: string;
  cache: string;
  settings: string;
  session: string;
  accountCookies: string;
}

export function resolveAppPaths(): AppPaths {
  const data = app.getPath("userData");
  return {
    data,
    secure: join(data, "secure"),
    logs: join(data, "logs"),
    screenshots: join(data, "screenshots"),
    cache: join(data, "cache"),
    settings: join(data, "settings.json"),
    session: join(data, "secure", "session.bin"),
    accountCookies: join(data, "secure", "account-cookies.bin")
  };
}

export async function ensureAppPaths(paths: AppPaths): Promise<void> {
  await Promise.all(
    [paths.data, paths.secure, paths.logs, paths.screenshots, paths.cache].map((path) =>
      mkdir(path, { recursive: true })
    )
  );
}
