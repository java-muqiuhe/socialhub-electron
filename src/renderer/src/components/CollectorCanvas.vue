<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useAppStore } from "../stores/app";

const store = useAppStore();
const host = ref<HTMLElement | null>(null);
let resizeObserver: ResizeObserver | null = null;
let ticker: number | undefined;
let lastBounds = "";

function syncBounds() {
  const element = host.value;
  if (!element) {
    return;
  }
  const rect = element.getBoundingClientRect();
  const width = Math.max(0, Math.floor(rect.width));
  const height = Math.max(0, Math.floor(rect.height));
  const payload = `${Math.round(rect.left)}:${Math.round(rect.top)}:${width}:${height}`;
  if (payload === lastBounds) {
    return;
  }
  lastBounds = payload;
  void store.setCollectorBounds({
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width,
    height
  });
}

function clearBounds() {
  lastBounds = "";
  void store.setCollectorBounds({ x: 0, y: 0, width: 0, height: 0 });
}

onMounted(() => {
  syncBounds();
  if (host.value) {
    resizeObserver = new ResizeObserver(syncBounds);
    resizeObserver.observe(host.value);
  }
  window.addEventListener("resize", syncBounds);
  window.addEventListener("scroll", syncBounds, true);
  ticker = window.setInterval(syncBounds, 600);
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  window.removeEventListener("resize", syncBounds);
  window.removeEventListener("scroll", syncBounds, true);
  if (ticker) {
    window.clearInterval(ticker);
  }
  clearBounds();
});

watch(
  () => store.collector.activeSlot + ":" + store.collector.activePlatform,
  () => {
    window.setTimeout(syncBounds, 40);
  }
);
</script>

<template>
  <div ref="host" class="collector-canvas" />
</template>
