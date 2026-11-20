import type { LogEvent } from "@shared/contracts";
import { randomUUID } from "node:crypto";
import { appendFile, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

const MAX_LOG_SIZE = 10 * 1024 * 1024;
const RETENTION_DAYS = 14;

export class LogService {
  private readonly logFile: string;
  private readonly oldLogFile: string;
  private writeQueue: Promise<void> = Promise.resolve();
  private emitEvent?: (event: LogEvent) => void;

  constructor(
    private readonly logDirectory: string,
    emitEvent?: (event: LogEvent) => void
  ) {
    this.logFile = join(logDirectory, "app.log");
    this.oldLogFile = join(logDirectory, "app.1.log");
    this.emitEvent = emitEvent;
  }

  setEventSink(sink: (event: LogEvent) => void): void {
    this.emitEvent = sink;
  }

  async initialize(): Promise<void> {
    await this.rotateIfNeeded();
    await this.cleanupExpired();
  }

  info(scope: string, message: string, traceId: string = randomUUID()): LogEvent {
    return this.write(scope, "info", message, traceId);
  }

  success(scope: string, message: string, traceId: string = randomUUID()): LogEvent {
    return this.write(scope, "success", message, traceId);
  }

  warning(scope: string, message: string, traceId: string = randomUUID()): LogEvent {
    return this.write(scope, "warning", message, traceId);
  }

  error(scope: string, message: string, traceId: string = randomUUID()): LogEvent {
    return this.write(scope, "error", message, traceId);
  }

  createTraceId(): string {
    return randomUUID();
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  private write(
    scope: string,
    level: LogEvent["level"],
    message: string,
    traceId: string
  ): LogEvent {
    const event: LogEvent = {
      id: randomUUID(),
      traceId,
      scope,
      level,
      message: redact(message),
      occurredAt: new Date().toISOString()
    };
    this.emitEvent?.(event);
    const line = JSON.stringify(event);
    this.writeQueue = this.writeQueue
      .then(() => this.rotateIfNeeded())
      .then(() => appendFile(this.logFile, `${line}\n`, "utf8"))
      .catch(() => undefined);
    return event;
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      const info = await stat(this.logFile);
      if (info.size < MAX_LOG_SIZE) {
        return;
      }
      await unlink(this.oldLogFile).catch(() => undefined);
      await rename(this.logFile, this.oldLogFile);
    } catch {
      // 首次启动时日志文件尚不存在。
    }
  }

  private async cleanupExpired(): Promise<void> {
    const deadline = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
    try {
      const names = await readdir(this.logDirectory);
      await Promise.all(
        names
          .filter((name) => name.endsWith(".log"))
          .map(async (name) => {
            const path = join(this.logDirectory, name);
            const info = await stat(path).catch(() => null);
            if (info && info.mtimeMs < deadline) {
              await unlink(path).catch(() => undefined);
            }
          })
      );
    } catch {
      // 日志清理失败不应阻塞应用启动。
    }
  }
}

export function redact(value: string): string {
  return String(value || "")
    .replace(/("?(?:X-Access-Token|Authorization|Cookie|Set-Cookie)"?\s*[:=]\s*)[^\r\n,}]+/gi, "$1[REDACTED]")
    .replace(/(\b(?:token|ticket|access_token|cookie|z_c0|SUB|WBPSESS|web_session)=)[^&\s;]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|ticket|code)=)[^&\s]+/gi, "$1[REDACTED]");
}
