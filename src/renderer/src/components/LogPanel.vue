<script setup lang="ts">
import { computed } from "vue";
import type { LogEvent } from "@shared/contracts";

const props = withDefaults(defineProps<{
  logs: LogEvent[];
  title?: string;
  subtitle?: string;
  limit?: number;
  embedded?: boolean;
  hideHeader?: boolean;
}>(), {
  limit: 80,
  embedded: false,
  hideHeader: false
});

const rows = computed(() => props.logs.slice(-props.limit).reverse());

function timeText(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString("zh-CN", { hour12: false })
    : "";
}
</script>

<template>
  <section class="log-panel" :class="{ card: !embedded, embedded }">
    <div v-if="!hideHeader" class="card-header">
      <div>
        <h2 class="card-title">{{ title || "操作日志" }}</h2>
        <p class="card-subtitle">{{ subtitle || "仅展示运营可理解的摘要，完整日志写入本地文件" }}</p>
      </div>
    </div>
    <div v-if="rows.length" class="log-list">
      <div v-for="item in rows" :key="item.id" class="log-item" :class="item.level">
        <span class="log-dot" />
        <div>
          <span class="log-time">{{ timeText(item.occurredAt) }} · {{ item.scope }}</span>
          <span>{{ item.message }}</span>
        </div>
      </div>
    </div>
    <div v-else class="empty-hint">暂无日志</div>
  </section>
</template>
