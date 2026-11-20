import type { AuthStatus } from "@shared/contracts";
import { AppError } from "@shared/errors";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface SecretCodec {
  isAvailable(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

export interface StoredSession {
  serverUrl: string;
  token: string;
}

interface SessionFilePayload {
  version: 1;
  encrypted: string;
}

export class SessionStore {
  constructor(
    private readonly sessionFile: string,
    private readonly codec: SecretCodec
  ) {}

  async read(): Promise<StoredSession | null> {
    if (!this.codec.isAvailable()) {
      return null;
    }
    try {
      const raw = JSON.parse(await readFile(this.sessionFile, "utf8")) as SessionFilePayload;
      if (raw.version !== 1 || !raw.encrypted) {
        return null;
      }
      const decoded = this.codec.decrypt(Buffer.from(raw.encrypted, "base64"));
      const payload = JSON.parse(decoded) as Partial<StoredSession>;
      const serverUrl = String(payload.serverUrl || "").trim();
      const token = String(payload.token || "").trim();
      return serverUrl && token ? { serverUrl, token } : null;
    } catch {
      return null;
    }
  }

  async write(session: StoredSession): Promise<void> {
    if (!this.codec.isAvailable()) {
      throw new AppError(
        "INTERNAL_ERROR",
        "系统安全存储不可用，无法保存后台登录凭证，请重新登录"
      );
    }
    await mkdir(dirname(this.sessionFile), { recursive: true });
    const plaintext = JSON.stringify({
      serverUrl: session.serverUrl.trim(),
      token: session.token.trim()
    });
    const encrypted = this.codec.encrypt(plaintext).toString("base64");
    const tempFile = `${this.sessionFile}.tmp`;
    await writeFile(
      tempFile,
      JSON.stringify({ version: 1, encrypted } satisfies SessionFilePayload),
      "utf8"
    );
    await rename(tempFile, this.sessionFile);
  }

  async clear(): Promise<void> {
    await unlink(this.sessionFile).catch(() => undefined);
  }
}

export function emptyAuthStatus(serverUrl: string): AuthStatus {
  return {
    serverUrl,
    authenticated: false,
    tokenAvailable: false
  };
}
