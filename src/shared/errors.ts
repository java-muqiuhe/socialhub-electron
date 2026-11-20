export type AppErrorCode =
  | "AUTH_REQUIRED"
  | "SESSION_EXPIRED"
  | "PERMISSION_DENIED"
  | "SERVER_UNREACHABLE"
  | "COOKIE_MISSING"
  | "BROWSER_CLOSED"
  | "PLATFORM_AUTH_REQUIRED"
  | "PUBLISH_OUTCOME_UNKNOWN"
  | "WRITE_BACK_FAILED"
  | "VALIDATION_FAILED"
  | "INTERNAL_ERROR";

export interface AppErrorShape {
  code: AppErrorCode;
  message: string;
  retryable: boolean;
  context?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  readonly context?: Record<string, unknown>;

  constructor(
    code: AppErrorCode,
    message: string,
    options: { retryable?: boolean; context?: Record<string, unknown>; cause?: unknown } = {}
  ) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.context = options.context;
  }

  toJSON(): AppErrorShape {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.context ? { context: this.context } : {})
    };
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof Error) {
    return new AppError("INTERNAL_ERROR", error.message, { retryable: true, cause: error });
  }
  return new AppError("INTERNAL_ERROR", String(error || "未知错误"), { retryable: true });
}

export function serializeError(error: unknown): AppErrorShape {
  return toAppError(error).toJSON();
}
