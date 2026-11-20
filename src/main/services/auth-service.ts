import { PUBLISH_PERMISSION_MESSAGE } from "@shared/constants";
import type { AuthResult, AuthStatus, ConnectionResult } from "@shared/contracts";
import { AppError } from "@shared/errors";
import { EventEmitter } from "node:events";
import { session } from "electron";
import { PARTITIONS } from "@shared/constants";
import { ApiClient } from "./api-client";
import { LogService } from "./logger";
import { resolveSsoRedirectUrl, type SsoLoginWindow } from "./sso-window";
import type { SessionStore } from "./session-store";
import { emptyAuthStatus } from "./session-store";
import type { SettingsService } from "./settings-service";

export class AuthService {
  private status: AuthStatus;
  private readonly events = new EventEmitter();
  private loginPromise: Promise<AuthResult> | null = null;

  constructor(
    private readonly sessionStore: SessionStore,
    private readonly settings: SettingsService,
    private readonly ssoWindow: SsoLoginWindow,
    private readonly logger: LogService,
    private readonly clientFactory: (input: {
      serverUrl: string;
      token?: string;
      onUnauthorized?: () => void;
    }) => ApiClient = ({ serverUrl, token, onUnauthorized }) =>
      new ApiClient({ baseUrl: serverUrl, token, onUnauthorized })
  ) {
    this.status = emptyAuthStatus(settings.get().serverUrl);
  }

  async initialize(): Promise<AuthStatus> {
    const stored = await this.sessionStore.read();
    if (!stored) {
      this.status = emptyAuthStatus(this.settings.get().serverUrl);
      return this.getStatus();
    }
    this.status = {
      serverUrl: stored.serverUrl,
      authenticated: false,
      tokenAvailable: true,
      message: "正在校验本地登录状态…"
    };
    const validation = await this.validateToken(stored.serverUrl, stored.token);
    if (validation.valid) {
      this.status = {
        serverUrl: stored.serverUrl,
        authenticated: true,
        serverReachable: true,
        permissionDenied: validation.permissionDenied,
        tokenAvailable: true,
        displayName: decodeTokenDisplayName(stored.token),
        message: validation.permissionDenied ? PUBLISH_PERMISSION_MESSAGE : undefined
      };
      this.settings.get().serverUrl !== stored.serverUrl &&
        (await this.settings
          .update({ serverUrl: stored.serverUrl })
          .catch(() => this.settings.get()));
    } else if (!validation.reachable) {
      this.currentToken = stored.token;
      this.status = {
        serverUrl: stored.serverUrl,
        authenticated: false,
        serverReachable: false,
        permissionDenied: false,
        tokenAvailable: true,
        displayName: decodeTokenDisplayName(stored.token),
        message: "暂时无法连接服务器，本地登录凭证已保留；网络恢复后请重新启动或重新登录"
      };
    } else {
      await this.sessionStore.clear();
      this.currentToken = undefined;
      this.status = {
        serverUrl: stored.serverUrl,
        authenticated: false,
        serverReachable: validation.reachable,
        tokenAvailable: false,
        message: validation.message
      };
    }
    this.emit();
    return this.getStatus();
  }

  getStatus(): AuthStatus {
    return { ...this.status };
  }

  getToken(): string | undefined {
    return this.currentToken;
  }

  getServerUrl(): string {
    return this.status.serverUrl || this.settings.get().serverUrl;
  }

  requireToken(): string {
    if (!this.currentToken) {
      throw new AppError("AUTH_REQUIRED", "请先登录管理后台");
    }
    return this.currentToken;
  }

  createClient(): ApiClient {
    return this.clientFactory({
      serverUrl: this.getServerUrl(),
      token: this.currentToken,
      onUnauthorized: () => this.markExpired()
    });
  }

  async login(input: { serverUrl: string }): Promise<AuthResult> {
    if (this.loginPromise) {
      return this.loginPromise;
    }
    this.loginPromise = this.loginInternal(input.serverUrl).finally(() => {
      this.loginPromise = null;
    });
    return this.loginPromise;
  }

  async testConnection(input: { serverUrl: string }): Promise<ConnectionResult> {
    const serverUrl = normalizeUrl(input.serverUrl);
    const sameServer =
      normalizeUrl(this.status.serverUrl) === serverUrl && Boolean(this.currentToken);
    const client = this.clientFactory({
      serverUrl,
      token: sameServer ? this.currentToken : undefined
    });
    try {
      await client.healthCheck();
      return {
        reachable: true,
        tokenValid: sameServer,
        permissionDenied: false,
        message: sameServer ? "连接成功，Token 有效" : "服务器可达，请先打开浏览器登录"
      };
    } catch (error) {
      if (error instanceof AppError && error.code === "PERMISSION_DENIED") {
        return {
          reachable: true,
          tokenValid: sameServer,
          permissionDenied: true,
          message: PUBLISH_PERMISSION_MESSAGE
        };
      }
      if (error instanceof AppError && error.code === "SESSION_EXPIRED") {
        return {
          reachable: true,
          tokenValid: false,
          permissionDenied: false,
          message: "服务器可达，请先打开浏览器登录"
        };
      }
      return {
        reachable: false,
        tokenValid: false,
        permissionDenied: false,
        message: error instanceof Error ? error.message : "无法连接服务器"
      };
    }
  }

  async logout(): Promise<void> {
    await this.sessionStore.clear();
    this.currentToken = undefined;
    this.status = emptyAuthStatus(this.settings.get().serverUrl);
    try {
      await session.fromPartition(PARTITIONS.auth).clearStorageData();
    } catch {
      // 清理 SSO 会话失败不改变已退出状态。
    }
    this.emit();
    this.logger.info("auth", "已退出后台登录");
  }

  onChanged(handler: (status: AuthStatus) => void): () => void {
    this.events.on("changed", handler);
    return () => this.events.off("changed", handler);
  }

  private currentToken?: string;

  private async loginInternal(rawServerUrl: string): Promise<AuthResult> {
    const serverUrl = normalizeUrl(rawServerUrl);
    const anonymousClient = this.clientFactory({ serverUrl });
    const callbackUrl = resolveSsoRedirectUrl(serverUrl);
    this.logger.info("auth", `开始统一登录，服务器：${serverUrl}`);
    let authUrl: string;
    try {
      const result = await anonymousClient.postRoot<{ authUrl?: string }>("/sso/getSsoAuthUrl", {
        clientLoginUrl: callbackUrl
      });
      authUrl = String(result.authUrl || "").trim();
    } catch (error) {
      throw new AppError("SERVER_UNREACHABLE", "获取统一登录地址失败，请检查服务器地址和网络", {
        retryable: true,
        cause: error
      });
    }
    if (!authUrl) {
      throw new AppError("INTERNAL_ERROR", "获取统一登录地址响应缺少 authUrl");
    }
    const ticket = await this.ssoWindow.open({ authUrl, callbackUrl });
    let token: string;
    try {
      const result = await anonymousClient.postRoot<{ token?: string }>("/sso/doLoginByTicket", {
        ticket
      });
      token = String(result.token || "").trim();
    } catch (error) {
      throw new AppError("AUTH_REQUIRED", "统一登录票据换票失败，请重新登录", {
        retryable: true,
        cause: error
      });
    }
    if (!token) {
      throw new AppError("AUTH_REQUIRED", "票据登录响应缺少 token");
    }
    let persistenceMessage: string | undefined;
    try {
      await this.sessionStore.write({ serverUrl, token });
    } catch (error) {
      persistenceMessage =
        error instanceof Error
          ? error.message
          : "系统安全存储不可用，本次登录仅在当前运行期间有效，重启后需重新登录";
      this.logger.warning("auth", persistenceMessage);
    }
    this.currentToken = token;
    await this.settings.update({ serverUrl }).catch(() => this.settings.get());
    this.status = {
      serverUrl,
      authenticated: true,
      serverReachable: true,
      tokenAvailable: true,
      displayName: decodeTokenDisplayName(token),
      message: persistenceMessage
    };
    this.emit();
    this.logger.success("auth", "后台登录成功");
    return { status: this.getStatus(), reusedSavedToken: false };
  }

  private async validateToken(
    serverUrl: string,
    token: string
  ): Promise<{
    valid: boolean;
    reachable: boolean;
    permissionDenied: boolean;
    message?: string;
  }> {
    const client = this.clientFactory({ serverUrl, token });
    try {
      await client.healthCheck();
      this.currentToken = token;
      return { valid: true, reachable: true, permissionDenied: false };
    } catch (error) {
      if (error instanceof AppError && error.code === "PERMISSION_DENIED") {
        this.currentToken = token;
        return {
          valid: true,
          reachable: true,
          permissionDenied: true,
          message: PUBLISH_PERMISSION_MESSAGE
        };
      }
      if (error instanceof AppError && error.code === "SERVER_UNREACHABLE") {
        return {
          valid: false,
          reachable: false,
          permissionDenied: false,
          message: "暂时无法连接服务器，无法校验本地登录状态"
        };
      }
      return {
        valid: false,
        reachable: true,
        permissionDenied: false,
        message: error instanceof Error ? error.message : "后台登录已失效"
      };
    }
  }

  private markExpired(): void {
    if (!this.currentToken) {
      return;
    }
    this.currentToken = undefined;
    void this.sessionStore.clear();
    this.status = {
      ...this.status,
      authenticated: false,
      tokenAvailable: false,
      message: "登录凭证已过期或无效，请重新登录"
    };
    this.emit();
  }

  private emit(): void {
    this.events.emit("changed", this.getStatus());
  }
}

export function normalizeUrl(value: string): string {
  const text = String(value || "").trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("invalid protocol");
    }
    return text;
  } catch {
    throw new AppError("VALIDATION_FAILED", "服务器地址必须是有效的 HTTP 或 HTTPS 地址");
  }
}

export function decodeTokenDisplayName(token: string): string | undefined {
  try {
    const payloadText = token.split(".")[1];
    if (!payloadText) {
      return undefined;
    }
    const payload = JSON.parse(
      Buffer.from(payloadText.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    ) as Record<string, unknown>;
    const candidate =
      payload.realName || payload.realname || payload.nickname || payload.username || payload.sub;
    const name = String(candidate || "").trim();
    return name || undefined;
  } catch {
    return undefined;
  }
}
