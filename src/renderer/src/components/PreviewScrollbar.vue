<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ArrowLeft, ArrowRight, Minus, Plus } from "@element-plus/icons-vue";
import type { AccountPreviewScrollState } from "@shared/contracts";
import { useAppStore } from "../stores/app";

const props = defineProps<{
  tabId?: string;
  hidden?: boolean;
}>();

const store = useAppStore();
const state = ref<AccountPreviewScrollState>({
  scrollLeft: 0,
  scrollWidth: 0,
  clientWidth: 0,
  zoomFactor: 1,
  zoomMode: "fit"
});
const track = ref<HTMLElement | null>(null);
const trackWidth = ref(0);
const dragging = ref(false);
const zoomBusy = ref(false);
let resizeObserver: ResizeObserver | null = null;
let refreshTimer: number | undefined;
let refreshToken = 0;
let activePointerId: number | undefined;
let dragOffset = 0;
let pendingScroll: number | undefined;
let scrollRequestInFlight = false;

const maxScroll = computed(() =>
  Math.max(0, state.value.scrollWidth - state.value.clientWidth)
);
const hasOverflow = computed(() => maxScroll.value > 2);
const progress = computed(() =>
  maxScroll.value ? state.value.scrollLeft / maxScroll.value : 0
);
const atStart = computed(() => !hasOverflow.value || state.value.scrollLeft <= 2);
const atEnd = computed(
  () => !hasOverflow.value || state.value.scrollLeft >= maxScroll.value - 2
);
const zoomPercent = computed(() => Math.round(state.value.zoomFactor * 100));
const atMinZoom = computed(() => state.value.zoomFactor <= 0.6);
const atMaxZoom = computed(() => state.value.zoomFactor >= 1.4);
const thumbWidth = computed(() => {
  if (!hasOverflow.value) {
    return trackWidth.value;
  }
  const width = trackWidth.value * (state.value.clientWidth / state.value.scrollWidth);
  return Math.min(trackWidth.value, Math.max(44, width));
});
const thumbTransform = computed(() => {
  if (!hasOverflow.value) {
    return "translateX(0)";
  }
  const distance = Math.max(0, trackWidth.value - thumbWidth.value);
  return `translateX(${distance * progress.value}px)`;
});
function normalize(input: AccountPreviewScrollState): AccountPreviewScrollState {
  const clientWidth = Math.max(1, Math.round(Number(input.clientWidth) || 0));
  const scrollWidth = Math.max(
    clientWidth,
    Math.round(Number(input.scrollWidth) || 0)
  );
  const maximum = Math.max(0, scrollWidth - clientWidth);
  return {
    clientWidth,
    scrollWidth,
    scrollLeft: Math.min(
      maximum,
      Math.max(0, Math.round(Number(input.scrollLeft) || 0))
    ),
    zoomFactor: Math.min(
      1.4,
      Math.max(0.6, Number(input.zoomFactor) || 1)
    ),
    zoomMode: input.zoomMode === "manual" ? "manual" : "fit"
  };
}

async function refresh(): Promise<void> {
  if (!props.tabId || props.hidden || dragging.value || zoomBusy.value) {
    return;
  }
  const token = ++refreshToken;
  const tabId = props.tabId;
  const next = await store.getPreviewScroll(tabId).catch(() => null);
  if (
    !next ||
    token !== refreshToken ||
    tabId !== props.tabId ||
    props.hidden ||
    dragging.value ||
    zoomBusy.value
  ) {
    return;
  }
  state.value = normalize(next);
}

function flushScroll(): void {
  if (
    scrollRequestInFlight ||
    pendingScroll === undefined ||
    !props.tabId
  ) {
    return;
  }
  const tabId = props.tabId;
  const scrollLeft = pendingScroll;
  pendingScroll = undefined;
  scrollRequestInFlight = true;
  void store
    .scrollPreview({ tabId, scrollLeft })
    .then((next) => {
      if (tabId === props.tabId && !dragging.value) {
        state.value = normalize(next);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      scrollRequestInFlight = false;
      flushScroll();
    });
}

function requestScroll(scrollLeft: number): void {
  const next = Math.min(maxScroll.value, Math.max(0, Math.round(scrollLeft)));
  state.value = { ...state.value, scrollLeft: next };
  pendingScroll = next;
  flushScroll();
}

function scrollPage(direction: -1 | 1): void {
  const distance = Math.max(240, state.value.clientWidth * 0.8);
  requestScroll(state.value.scrollLeft + distance * direction);
}

async function applyZoom(
  mode: "fit" | "manual",
  zoomFactor?: number
): Promise<void> {
  if (!props.tabId || zoomBusy.value) {
    return;
  }
  zoomBusy.value = true;
  try {
    const next = await store.setPreviewZoom({
      tabId: props.tabId,
      mode,
      ...(mode === "manual" && zoomFactor !== undefined ? { zoomFactor } : {})
    });
    state.value = normalize(next);
  } catch {
  } finally {
    zoomBusy.value = false;
  }
}

function adjustZoom(direction: -1 | 1): void {
  const current = state.value.zoomFactor * 10;
  const nextUnit =
    direction > 0
      ? Math.floor(current + 0.0001) + 1
      : Math.ceil(current - 0.0001) - 1;
  const zoomFactor = Math.min(
    1.4,
    Math.max(0.6, Math.round(nextUnit) / 10)
  );
  if (zoomFactor !== state.value.zoomFactor) {
    void applyZoom("manual", zoomFactor);
  }
}

function fitWidth(): void {
  void applyZoom("fit");
}

function trackPoint(event: PointerEvent): { left: number; width: number } | null {
  if (!track.value) {
    return null;
  }
  const rect = track.value.getBoundingClientRect();
  return { left: event.clientX - rect.left, width: rect.width };
}

function setFromTrackPoint(pointerLeft: number, width: number): void {
  const travel = Math.max(1, width - thumbWidth.value);
  const ratio = Math.min(1, Math.max(0, (pointerLeft - dragOffset) / travel));
  requestScroll(ratio * maxScroll.value);
}

function startDrag(event: PointerEvent): void {
  if (!hasOverflow.value || !track.value) {
    return;
  }
  const point = trackPoint(event);
  if (!point) {
    return;
  }
  const thumbStart = (point.width - thumbWidth.value) * progress.value;
  const insideThumb =
    point.left >= thumbStart && point.left <= thumbStart + thumbWidth.value;
  dragOffset = insideThumb
    ? point.left - thumbStart
    : Math.min(thumbWidth.value / 2, point.left);
  dragging.value = true;
  activePointerId = event.pointerId;
  track.value.focus({ preventScroll: true });
  track.value.setPointerCapture(event.pointerId);
  setFromTrackPoint(point.left, point.width);
  event.preventDefault();
}

function moveDrag(event: PointerEvent): void {
  if (!dragging.value || event.pointerId !== activePointerId) {
    return;
  }
  const point = trackPoint(event);
  if (!point) {
    return;
  }
  setFromTrackPoint(point.left, point.width);
  event.preventDefault();
}

function finishDrag(event: PointerEvent): void {
  if (event.pointerId !== activePointerId) {
    return;
  }
  if (track.value?.hasPointerCapture(event.pointerId)) {
    track.value.releasePointerCapture(event.pointerId);
  }
  dragging.value = false;
  activePointerId = undefined;
  window.setTimeout(() => void refresh(), 180);
}

function wheelScroll(event: WheelEvent): void {
  if (!hasOverflow.value) {
    return;
  }
  const delta =
    Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY;
  requestScroll(state.value.scrollLeft + delta);
}

function keyScroll(event: KeyboardEvent): void {
  if (!hasOverflow.value) {
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    scrollPage(-1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    scrollPage(1);
  } else if (event.key === "Home") {
    event.preventDefault();
    requestScroll(0);
  } else if (event.key === "End") {
    event.preventDefault();
    requestScroll(maxScroll.value);
  }
}

function startRefreshLoop(): void {
  if (refreshTimer) {
    window.clearInterval(refreshTimer);
    refreshTimer = undefined;
  }
  refreshToken += 1;
  if (!props.tabId || props.hidden) {
    state.value = normalize({
      scrollLeft: 0,
      scrollWidth: 0,
      clientWidth: 0,
      zoomFactor: 1,
      zoomMode: "fit"
    });
    return;
  }
  void refresh();
  refreshTimer = window.setInterval(() => void refresh(), 900);
}

watch(
  [() => props.tabId, () => props.hidden],
  () => {
    dragging.value = false;
    activePointerId = undefined;
    pendingScroll = undefined;
    startRefreshLoop();
  },
  { immediate: true }
);

watch(
  track,
  (element) => {
    resizeObserver?.disconnect();
    if (!element) {
      trackWidth.value = 0;
      return;
    }
    if (!resizeObserver) {
      resizeObserver = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width || 0;
        trackWidth.value = Math.max(0, Math.round(width));
      });
    }
    resizeObserver.observe(element);
    trackWidth.value = Math.max(0, Math.round(element.getBoundingClientRect().width));
  },
  { flush: "post" }
);

onBeforeUnmount(() => {
  if (refreshTimer) {
    window.clearInterval(refreshTimer);
  }
  resizeObserver?.disconnect();
});
</script>

<template>
  <div class="preview-scrollbar" :class="{ 'no-overflow': !hasOverflow }">
    <template v-if="hasOverflow">
      <button
        class="preview-scroll-step"
        type="button"
        :disabled="atStart"
        title="向左查看"
        aria-label="向左查看页面"
        @click="scrollPage(-1)"
      >
        <el-icon><ArrowLeft /></el-icon>
      </button>
      <div
        ref="track"
        class="preview-scroll-track"
        :class="{ dragging }"
        role="scrollbar"
        aria-label="平台页面横向滚动"
        aria-orientation="horizontal"
        :aria-valuemin="0"
        :aria-valuemax="maxScroll"
        :aria-valuenow="state.scrollLeft"
        tabindex="0"
        title="拖动查看页面右侧内容"
        @pointerdown="startDrag"
        @pointermove="moveDrag"
        @pointerup="finishDrag"
        @pointercancel="finishDrag"
        @wheel.prevent="wheelScroll"
        @keydown="keyScroll"
      >
        <span
          class="preview-scroll-thumb"
          :style="{
            width: `${thumbWidth}px`,
            transform: thumbTransform
          }"
        />
      </div>
      <button
        class="preview-scroll-step"
        type="button"
        :disabled="atEnd"
        title="向右查看"
        aria-label="向右查看页面"
        @click="scrollPage(1)"
      >
        <el-icon><ArrowRight /></el-icon>
      </button>
    </template>
    <span v-else-if="state.zoomMode === 'fit'" class="preview-fit-hint">
      已按窗口宽度显示
    </span>
    <span v-if="!hasOverflow" class="preview-scroll-spacer" />
    <div class="preview-zoom-controls" aria-label="页面缩放">
      <button
        class="preview-zoom-step"
        type="button"
        :disabled="zoomBusy || atMinZoom"
        title="缩小页面"
        aria-label="缩小页面"
        @click="adjustZoom(-1)"
      >
        <el-icon><Minus /></el-icon>
      </button>
      <span class="preview-zoom-value" :class="{ busy: zoomBusy }">
        {{ zoomPercent }}%
      </span>
      <button
        class="preview-zoom-step"
        type="button"
        :disabled="zoomBusy || atMaxZoom"
        title="放大页面"
        aria-label="放大页面"
        @click="adjustZoom(1)"
      >
        <el-icon><Plus /></el-icon>
      </button>
      <button
        class="preview-fit-button"
        type="button"
        :class="{ active: state.zoomMode === 'fit' }"
        :disabled="zoomBusy"
        title="按窗口宽度完整显示页面"
        aria-label="按窗口宽度完整显示页面"
        @click="fitWidth"
      >
        适宽
      </button>
    </div>
  </div>
</template>

<style scoped>
.preview-scrollbar {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  flex: 0 0 34px;
  padding: 0 10px;
  border-top: 1px solid rgba(225, 231, 242, 0.92);
  background: linear-gradient(180deg, #fcfdff, #f5f8fd);
  color: #7f8ba0;
  user-select: none;
}

.preview-scroll-step {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: 0 0 auto;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #68758b;
  cursor: pointer;
}

.preview-scroll-step:hover:not(:disabled) {
  color: var(--color-primary);
  background: var(--color-primary-soft);
}

.preview-scroll-step:disabled {
  color: #bec7d5;
  cursor: default;
}

.preview-scroll-step .el-icon {
  font-size: 12px;
}

.preview-scroll-track {
  position: relative;
  flex: 1;
  height: 12px;
  min-width: 40px;
  border-radius: 999px;
  background: #e8edf6;
  cursor: pointer;
  touch-action: none;
}

.preview-scroll-track:hover,
.preview-scroll-track.dragging {
  background: #e2e9f4;
}

.preview-scroll-track:focus-visible {
  outline: 2px solid rgba(47, 109, 246, 0.38);
  outline-offset: 2px;
}

.preview-scroll-thumb {
  position: absolute;
  top: 2px;
  left: 0;
  height: 8px;
  border-radius: 999px;
  background: #b8c4d6;
  transition: background 0.15s ease;
}

.preview-scroll-track:hover .preview-scroll-thumb,
.preview-scroll-track.dragging .preview-scroll-thumb {
  background: #8d9db4;
}

.preview-fit-hint {
  flex: 0 0 auto;
  padding-left: 4px;
  color: #93a0b3;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}

.preview-scroll-spacer {
  flex: 1;
  min-width: 0;
}

.preview-zoom-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
}

.preview-zoom-step {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #68758b;
  cursor: pointer;
}

.preview-zoom-step:hover:not(:disabled) {
  color: var(--color-primary);
  background: var(--color-primary-soft);
}

.preview-zoom-step:disabled {
  color: #c3ccda;
  cursor: default;
}

.preview-zoom-step .el-icon {
  font-size: 12px;
}

.preview-zoom-value {
  min-width: 38px;
  color: #69768c;
  font-size: 11px;
  line-height: 1;
  text-align: center;
  transition: opacity 0.16s ease;
}

.preview-zoom-value.busy {
  opacity: 0.48;
}

.preview-fit-button {
  height: 22px;
  margin-left: 4px;
  padding: 0 8px;
  border: 1px solid rgba(214, 222, 235, 0.92);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.86);
  color: #6e7b90;
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.preview-fit-button:hover:not(:disabled) {
  border-color: rgba(167, 190, 235, 0.94);
  color: var(--color-primary);
}

.preview-fit-button.active {
  border-color: rgba(181, 205, 250, 0.92);
  background: var(--color-primary-soft);
  color: var(--color-primary);
}

.preview-fit-button:disabled {
  opacity: 0.5;
  cursor: default;
}

.preview-zoom-step:focus-visible,
.preview-fit-button:focus-visible {
  outline: 2px solid rgba(47, 109, 246, 0.38);
  outline-offset: 1px;
}
</style>
