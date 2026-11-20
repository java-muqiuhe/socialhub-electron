export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  const text = String(error || "").trim();
  return text || "操作失败，请稍后重试";
}
