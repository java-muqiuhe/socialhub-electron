import {
  APP_VERSION,
  DEFAULT_SETTINGS,
  SERVER_OPTIONS,
  type Platform
} from "@shared/constants";
import type { Settings, SettingsUpdateInput } from "@shared/contracts";
import { AppError } from "@shared/errors";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

const settingsSchema = z
  .object({
    serverUrl: z.string().url().optional(),
    publishEngine: z.enum(["api", "dom"]).optional(),
    defaultSlots: z.number().int().min(1).max(5).optional(),
    accountValidateIntervalMinutes: z.number().int().min(5).max(1440).optional(),
    metricHour: z.number().int().min(0).max(23).optional()
  })
  .passthrough();

type PersistedSettings = z.infer<typeof settingsSchema>;

export class SettingsService {
  private settings: Settings;

  constructor(
    private readonly dataDirectory: string,
    private readonly settingsFile = join(dataDirectory, "settings.json")
  ) {
    this.settings = {
      ...DEFAULT_SETTINGS,
      dataDirectory
    } as Settings;
  }

  async load(): Promise<Settings> {
    let payload: PersistedSettings = {};
    try {
      const text = await readFile(this.settingsFile, "utf8");
      payload = settingsSchema.parse(JSON.parse(text));
    } catch {
      payload = {};
    }
    this.settings = this.normalize(payload, this.settings);
    return this.get();
  }

  get(): Settings {
    return {
      ...this.settings,
      dataDirectory: this.dataDirectory,
      version: APP_VERSION
    };
  }

  async update(input: SettingsUpdateInput): Promise<Settings> {
    const next = this.normalize(input, this.settings);
    this.settings = next;
    await mkdir(dirname(this.settingsFile), { recursive: true });
    const tempFile = `${this.settingsFile}.tmp`;
    await writeFile(
      tempFile,
      `${JSON.stringify(
        {
          serverUrl: next.serverUrl,
          publishEngine: next.publishEngine,
          defaultSlots: next.defaultSlots,
          accountValidateIntervalMinutes: next.accountValidateIntervalMinutes,
          metricHour: next.metricHour
        },
        null,
        2
      )}\n`,
      "utf8"
    );
    await rename(tempFile, this.settingsFile);
    return this.get();
  }

  async importLegacySettings(path: string): Promise<boolean> {
    try {
      const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      const engine = String(raw.publishEngine || "").toLowerCase();
      if (engine === "api" || engine === "dom") {
        await this.update({ publishEngine: engine });
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  resolveDataDirectoryPath(key: string): string {
    const mapping: Record<string, string> = {
      data: this.dataDirectory,
      secure: join(this.dataDirectory, "secure"),
      settings: this.settingsFile,
      logs: join(this.dataDirectory, "logs"),
      screenshots: join(this.dataDirectory, "screenshots"),
      cache: join(this.dataDirectory, "cache")
    };
    const resolved = mapping[key];
    if (!resolved) {
      throw new AppError("VALIDATION_FAILED", `未知的数据目录: ${key}`);
    }
    return resolved;
  }

  private normalize(input: SettingsUpdateInput, previous?: Settings): Settings {
    const serverUrl = normalizeServerUrl(input.serverUrl ?? previous?.serverUrl);
    const publishEngine =
      input.publishEngine === "dom" || input.publishEngine === "api"
        ? input.publishEngine
        : previous?.publishEngine ?? DEFAULT_SETTINGS.publishEngine;
    const defaultSlots = clamp(
      Number(input.defaultSlots ?? previous?.defaultSlots ?? DEFAULT_SETTINGS.defaultSlots),
      1,
      5
    );
    const interval = clamp(
      Number(
        input.accountValidateIntervalMinutes ??
          previous?.accountValidateIntervalMinutes ??
          DEFAULT_SETTINGS.accountValidateIntervalMinutes
      ),
      5,
      1440
    );
    const metricHour = clamp(
      Number(input.metricHour ?? previous?.metricHour ?? DEFAULT_SETTINGS.metricHour),
      0,
      23
    );
    return {
      serverUrl,
      publishEngine,
      defaultSlots,
      accountValidateIntervalMinutes: interval,
      metricHour,
      dataDirectory: this.dataDirectory,
      version: APP_VERSION
    };
  }
}

export function normalizeServerUrl(value: unknown): string {
  const text = String(value || "").trim().replace(/\/+$/, "");
  if (!text) {
    return DEFAULT_SETTINGS.serverUrl;
  }
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("unsupported protocol");
    }
    return text;
  } catch {
    throw new AppError("VALIDATION_FAILED", "服务器地址必须是有效的 HTTP 或 HTTPS 地址");
  }
}

export function knownServerOptions(): Array<{ label: string; value: string }> {
  return SERVER_OPTIONS.map((item) => ({ ...item }));
}

export function serverPlatformParam(platform?: Platform): string | undefined {
  return platform ? platform.toUpperCase() : undefined;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}
