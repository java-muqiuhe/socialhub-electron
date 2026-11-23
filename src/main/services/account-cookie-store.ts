import type { Platform } from "@shared/constants";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { SecretCodec } from "./session-store";

export interface CachedAccountCookie {
  serverUrl: string;
  accountId: string;
  platform: Platform;
  nickname?: string;
  uid?: string;
  cookies: string;
  savedAt: string;
}

interface CookieFilePayload {
  version: 1;
  encrypted: string;
}

interface CookiePlainPayload {
  version: 1;
  entries: CachedAccountCookie[];
}

export class AccountCookieStore {
  private entries = new Map<string, CachedAccountCookie>();
  private loaded = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly cookieFile: string,
    private readonly codec: SecretCodec
  ) {}

  async get(serverUrl: string, accountId: string): Promise<CachedAccountCookie | null> {
    await this.load();
    const entry = this.entries.get(cacheKey(serverUrl, accountId));
    return entry ? { ...entry } : null;
  }

  async list(serverUrl: string): Promise<CachedAccountCookie[]> {
    await this.load();
    return [...this.entries.values()]
      .filter((entry) => entry.serverUrl === serverUrl)
      .map((entry) => ({ ...entry }));
  }

  async set(entry: Omit<CachedAccountCookie, "savedAt">): Promise<void> {
    await this.load();
    this.entries.set(cacheKey(entry.serverUrl, entry.accountId), {
      ...entry,
      savedAt: new Date().toISOString()
    });
    await this.persist();
  }

  async remove(serverUrl: string, accountId: string): Promise<void> {
    await this.load();
    if (!this.entries.delete(cacheKey(serverUrl, accountId))) {
      return;
    }
    await this.persist();
  }

  async clear(): Promise<void> {
    this.entries.clear();
    this.loaded = true;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(() => unlink(this.cookieFile).catch(() => undefined));
    await this.writeChain;
  }

  private async load(): Promise<void> {
    if (this.loaded || !this.codec.isAvailable()) {
      return;
    }
    this.loaded = true;
    try {
      const raw = JSON.parse(
        await readFile(this.cookieFile, "utf8")
      ) as CookieFilePayload;
      if (raw.version !== 1 || !raw.encrypted) {
        return;
      }
      const plaintext = this.codec.decrypt(Buffer.from(raw.encrypted, "base64"));
      const payload = JSON.parse(plaintext) as Partial<CookiePlainPayload>;
      if (payload.version !== 1 || !Array.isArray(payload.entries)) {
        return;
      }
      for (const entry of payload.entries) {
        if (!isValidEntry(entry)) {
          continue;
        }
        this.entries.set(cacheKey(entry.serverUrl, entry.accountId), { ...entry });
      }
    } catch {
      // 缓存损坏或系统安全存储不可用时，按无本地 Cookie 处理。
    }
  }

  private persist(): Promise<void> {
    this.writeChain = this.writeChain.catch(() => undefined).then(async () => {
      if (!this.codec.isAvailable()) {
        return;
      }
      await mkdir(dirname(this.cookieFile), { recursive: true });
      const payload: CookiePlainPayload = {
        version: 1,
        entries: [...this.entries.values()]
      };
      const encrypted = this.codec
        .encrypt(JSON.stringify(payload))
        .toString("base64");
      const tempFile = `${this.cookieFile}.tmp`;
      await writeFile(
        tempFile,
        JSON.stringify({ version: 1, encrypted } satisfies CookieFilePayload),
        "utf8"
      );
      await rename(tempFile, this.cookieFile);
    });
    return this.writeChain;
  }
}

function cacheKey(serverUrl: string, accountId: string): string {
  return `${serverUrl.trim()}|${accountId.trim()}`;
}

function isValidEntry(value: unknown): value is CachedAccountCookie {
  if (!value || typeof value !== "object") {
    return false;
  }
  const entry = value as Partial<CachedAccountCookie>;
  return Boolean(
    entry.serverUrl &&
      entry.accountId &&
      ["zhihu", "weibo", "xiaohongshu"].includes(String(entry.platform)) &&
      entry.cookies &&
      entry.savedAt
  );
}
