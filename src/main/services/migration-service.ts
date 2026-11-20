import { readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionStore } from "./session-store";
import type { SettingsService } from "./settings-service";
import type { LogService } from "./logger";

export class MigrationService {
  constructor(
    private readonly settings: SettingsService,
    private readonly sessionStore: SessionStore,
    private readonly logger: LogService
  ) {}

  async run(): Promise<void> {
    const legacyDirectory = join(homedir(), ".socialhub");
    await this.migrateSettings(join(legacyDirectory, "settings.json"));
    await this.migrateSession(join(legacyDirectory, "session.json"));
  }

  private async migrateSettings(path: string): Promise<void> {
    const imported = await this.settings.importLegacySettings(path);
    if (imported) {
      this.logger.info("migration", "已迁移旧版客户端发布方式设置");
    }
  }

  private async migrateSession(path: string): Promise<void> {
    const existing = await this.sessionStore.read();
    if (existing) {
      return;
    }
    try {
      const payload = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      const serverUrl = String(payload.server || "").trim().replace(/\/+$/, "");
      const token = String(payload.token || "").trim();
      if (!serverUrl || !token) {
        return;
      }
      await this.sessionStore.write({ serverUrl, token });
      await unlink(path).catch(() => undefined);
      this.logger.info("migration", "已迁移旧版客户端登录凭证");
    } catch (error) {
      this.logger.warning(
        "migration",
        `旧版登录凭证迁移跳过：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
