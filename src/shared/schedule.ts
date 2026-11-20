const DATETIME_FORMAT = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;

export function parsePlanTime(value?: string | null): Date | null {
  const text = String(value || "").trim().replace("T", " ");
  const match = DATETIME_FORMAT.exec(text);
  if (!match) {
    return null;
  }
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  );
  return Number.isFinite(date.getTime()) ? date : null;
}

export function formatPlanTime(value?: string | null): string {
  const date = parsePlanTime(value);
  if (!date) {
    return String(value || "").trim() || "—";
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatCountdown(planAt?: Date | null, now = new Date()): string {
  if (!planAt) {
    return "可发布";
  }
  const seconds = Math.floor((planAt.getTime() - now.getTime()) / 1000);
  if (seconds <= 0) {
    return "可发布";
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remaining = seconds % 60;
  if (days > 0) {
    return `${days}天${pad(hours)}:${pad(minutes)}:${pad(remaining)}`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(remaining)}`;
}

export function isDue(planPublishAt?: string | null, now = new Date()): boolean {
  const planAt = parsePlanTime(planPublishAt);
  return !planAt || planAt.getTime() <= now.getTime();
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
