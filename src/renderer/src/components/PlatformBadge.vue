<script setup lang="ts">
import { computed } from "vue";
import { PLATFORM_META, type Platform } from "@shared/constants";

const props = defineProps<{ platform: Platform }>();
const meta = computed(() => PLATFORM_META[props.platform]);
</script>

<template>
  <span class="platform-badge" :style="{ color: meta.color, background: `${meta.color}12` }">
    <span class="dot" :style="{ background: meta.color }" />
    {{ meta.label }}
  </span>
</template>

<style scoped>
.platform-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
</style>
