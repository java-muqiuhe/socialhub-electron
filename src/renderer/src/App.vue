<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import {
  Plus,
  CircleCheckFilled,
  Close,
  Connection,
  Document,
  Key,
  Loading,
  Promotion,
  Setting,
  Tickets,
  UploadFilled
} from "@element-plus/icons-vue";
import { PLATFORMS, PLATFORM_META, type Platform } from "@shared/constants";
import type { AccountPreviewTab, ServerAccount } from "@shared/contracts";
import LogPanel from "./components/LogPanel.vue";
import PlatformLogo from "./components/PlatformLogo.vue";
import { useAppStore } from "./stores/app";
import { toErrorMessage } from "./utils/errors";

const route = useRoute();
const router = useRouter();
const store = useAppStore();
const logsOpen = ref(false);
const seenLogId = ref<string>();
const tabStripRef = ref<HTMLElement>();
const draggingTabId = ref<string>();
const dropTab = ref<{ tabId: string; placement: "before" | "after" }>();
const reorderBusy = ref(false);
const uploadingCookies = ref(false);

const pageTitle = computed(() => String(route.meta.title || ""));
const isAccountPage = computed(() => route.name === "accounts");
const activePreviewTab = computed(() => store.activePreviewTab);
const routePlatform = computed<Platform | undefined>(() => {
  const value = String(route.query.platform || "");
  return PLATFORMS.includes(value as Platform) ? (value as Platform) : undefined;
});
const activePlatform = computed<Platform | undefined>(() => {
  return activePreviewTab.value?.platform || routePlatform.value;
});
const activeAccountId = computed(
  () => activePreviewTab.value?.accountId || String(route.query.account || "")
);
const isNewAccount = computed(
  () =>
    activePreviewTab.value
      ? activePreviewTab.value.mode === "login" &&
        !activePreviewTab.value.accountId
      : route.name === "accounts" &&
        route.query.new === "1" &&
        Boolean(activePlatform.value)
);
const accountsByPlatform = computed<Record<Platform, ServerAccount[]>>(() => {
  const groups: Record<Platform, ServerAccount[]> = {
    zhihu: [],
    weibo: [],
    xiaohongshu: []
  };
  for (const account of store.accounts) {
    groups[account.platform].push(account);
  }
  return groups;
});
const connectionTone = computed(() => {
  if (store.auth?.permissionDenied) {
    return "warning";
  }
  return store.auth?.authenticated ? "success" : "muted";
});
const unseenIssues = computed(() => {
  const start = seenLogId.value
    ? store.logs.findIndex((item) => item.id === seenLogId.value) + 1
    : 0;
  return store.logs
    .slice(Math.max(start, 0))
    .filter((item) => item.level === "warning" || item.level === "error").length;
});
const unseenLabel = computed(() => (unseenIssues.value > 9 ? "9+" : String(unseenIssues.value)));

function markLogsSeen(): void {
  seenLogId.value = store.logs[store.logs.length - 1]?.id;
}

function openLogs(): void {
  markLogsSeen();
  logsOpen.value = true;
}

watch(
  () => store.publishRunning,
  (running) => {
    if (running) {
      openLogs();
    }
  }
);

function startNewAccount(platform: Platform): void {
  if (!store.authenticated) {
    return;
  }
  void router.push({
    path: "/accounts",
    query: { platform, new: "1" }
  });
}

function tabTitle(tab: AccountPreviewTab): string {
  const platformLabel = tab.platform ? PLATFORM_META[tab.platform].label : "平台";
  if (tab.mode === "login") {
    if (tab.accountId) {
      return `重新登录 · ${tab.nickname || tab.uid || platformLabel}`;
    }
    return `新增${platformLabel}账号`;
  }
  return tab.nickname || tab.uid || platformLabel;
}

function tabStateClass(tab: AccountPreviewTab): string {
  if (tab.phase === "error") {
    return "danger";
  }
  if (tab.phase === "login_required") {
    return "warning";
  }
  if (tab.phase === "loading" || tab.phase === "syncing") {
    return "loading";
  }
  return tab.phase === "ready" ? "success" : "muted";
}

function tabStateTitle(tab: AccountPreviewTab): string {
  if (tab.phase === "error") {
    return tab.message || "页面加载失败";
  }
  if (tab.phase === "login_required") {
    return tab.message || "需要登录";
  }
  if (tab.phase === "loading" || tab.phase === "syncing") {
    return tab.message || "页面加载中";
  }
  return tab.message || (tab.phase === "ready" ? "页面已打开" : "等待打开");
}

async function selectTab(tab: AccountPreviewTab): Promise<void> {
  try {
    await store.activatePreviewTab({ tabId: tab.tabId });
    if (route.name === "accounts") {
      await router.replace({
        path: "/accounts",
        query: { tab: tab.tabId }
      });
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

async function closeTab(tab: AccountPreviewTab): Promise<void> {
  try {
    await store.closePreviewTab({ tabId: tab.tabId });
    if (route.name === "accounts") {
      await router.replace({
        path: "/accounts",
        query: store.preview.activeTabId
          ? { tab: store.preview.activeTabId }
          : {}
      });
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

async function uploadLocalCookies(): Promise<void> {
  if (!store.authenticated || uploadingCookies.value) {
    return;
  }
  uploadingCookies.value = true;
  try {
    const summary = await store.uploadCachedCookies();
    if (summary.successCount > 0) {
      await store.refreshAccounts().catch(() => undefined);
    }
    if (summary.total === 0 || summary.failedCount > 0) {
      ElMessage.warning(summary.message);
    } else {
      ElMessage.success(summary.message);
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    uploadingCookies.value = false;
  }
}

function clearTabDrag(): void {
  draggingTabId.value = undefined;
  dropTab.value = undefined;
}

function onTabDragStart(event: DragEvent, tab: AccountPreviewTab): void {
  if (store.preview.tabs.length < 2) {
    event.preventDefault();
    return;
  }
  draggingTabId.value = tab.tabId;
  dropTab.value = undefined;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", tab.tabId);
  }
}

function onTabDragOver(event: DragEvent, tab: AccountPreviewTab): void {
  if (!draggingTabId.value || draggingTabId.value === tab.tabId) {
    dropTab.value = undefined;
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "move";
  }
  const target = event.currentTarget as HTMLElement;
  const rect = target.getBoundingClientRect();
  dropTab.value = {
    tabId: tab.tabId,
    placement: event.clientX < rect.left + rect.width / 2 ? "before" : "after"
  };
  autoScrollTabStrip(event.clientX);
}

function onTabDrop(event: DragEvent, tab: AccountPreviewTab): void {
  event.preventDefault();
  const sourceId =
    draggingTabId.value || event.dataTransfer?.getData("text/plain") || "";
  const requestedDrop = dropTab.value;
  clearTabDrag();
  if (!sourceId || sourceId === tab.tabId || reorderBusy.value) {
    return;
  }
  const target = event.currentTarget as HTMLElement;
  const rect = target.getBoundingClientRect();
  const placement =
    requestedDrop?.tabId === tab.tabId
      ? requestedDrop.placement
      : event.clientX < rect.left + rect.width / 2
        ? "before"
        : "after";
  const nextOrder = store.preview.tabs.map((item) => item.tabId);
  const sourceIndex = nextOrder.indexOf(sourceId);
  if (sourceIndex < 0) {
    return;
  }
  nextOrder.splice(sourceIndex, 1);
  const targetIndex = nextOrder.indexOf(tab.tabId);
  if (targetIndex < 0) {
    return;
  }
  nextOrder.splice(targetIndex + (placement === "after" ? 1 : 0), 0, sourceId);
  if (nextOrder.every((tabId, index) => tabId === store.preview.tabs[index]?.tabId)) {
    return;
  }
  reorderBusy.value = true;
  void store
    .reorderPreviewTabs({ tabIds: nextOrder })
    .catch((error) => ElMessage.error(toErrorMessage(error)))
    .finally(() => {
      reorderBusy.value = false;
    });
}

function onTabStripDragOver(event: DragEvent): void {
  if (!draggingTabId.value || store.preview.tabs.length < 2) {
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "move";
  }
  const lastTab = store.preview.tabs[store.preview.tabs.length - 1];
  dropTab.value =
    lastTab && lastTab.tabId !== draggingTabId.value
      ? { tabId: lastTab.tabId, placement: "after" }
      : undefined;
  autoScrollTabStrip(event.clientX);
}

function onTabStripDrop(event: DragEvent): void {
  const lastTab = store.preview.tabs[store.preview.tabs.length - 1];
  if (lastTab) {
    onTabDrop(event, lastTab);
  }
}

function autoScrollTabStrip(clientX: number): void {
  const strip = tabStripRef.value;
  if (!strip) {
    return;
  }
  const rect = strip.getBoundingClientRect();
  const edge = 36;
  if (clientX < rect.left + edge) {
    strip.scrollLeft -= Math.max(6, (rect.left + edge - clientX) / 3);
  } else if (clientX > rect.right - edge) {
    strip.scrollLeft += Math.max(6, (clientX - rect.right + edge) / 3);
  }
}

function accountStateClass(account: ServerAccount): string {
  const validation = store.validations[account.id];
  if (!validation) {
    return "unchecked";
  }
  return validation.valid ? "valid" : "invalid";
}

function accountStateTitle(account: ServerAccount): string {
  const validation = store.validations[account.id];
  if (!validation) {
    return "登录状态尚未检测";
  }
  return validation.valid ? validation.message || "Cookie 有效" : validation.message || "Cookie 已失效";
}

watch(
  () => store.logs.length,
  () => {
    if (logsOpen.value) {
      markLogsSeen();
    }
  }
);

watch(logsOpen, (open) => {
  store.setPreviewHidden(open);
});

watch(
  [
    () => store.preview.activeTabId,
    () => route.name,
    () => route.query.tab,
    () => route.query.platform,
    () => route.query.account,
    () => route.query.new
  ],
  ([tabId, routeName]) => {
    if (
      routeName !== "accounts" ||
      !tabId ||
      route.query.platform ||
      route.query.account ||
      route.query.new === "1" ||
      String(route.query.tab || "") === tabId
    ) {
      return;
    }
    void router.replace({
      path: "/accounts",
      query: { tab: tabId }
    });
  }
);

onMounted(() => {
  void store.bootstrap();
});
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">玑</div>
        <div>
          <strong>玑珐AI发布中心</strong>
          <span>Electron 1.5.0</span>
        </div>
      </div>

      <div class="nav-scroll">
        <nav class="nav">
          <RouterLink to="/accounts" class="nav-item">
            <el-icon><Key /></el-icon>
            <span>账号授权</span>
          </RouterLink>

          <div v-if="route.name === 'accounts'" class="platform-menu">
            <section
              v-for="platform in PLATFORMS"
              :key="platform"
              class="platform-menu-group"
            >
              <div class="platform-menu-head">
                <div class="platform-menu-name">
                  <PlatformLogo :platform="platform" :size="17" />
                  <span>{{ PLATFORM_META[platform].label }}</span>
                </div>
                <button
                  class="platform-add"
                  :class="{ active: isNewAccount && activePlatform === platform }"
                  type="button"
                  :disabled="!store.authenticated"
                  :title="
                    store.authenticated
                      ? `新增${PLATFORM_META[platform].label}账号`
                      : '请先在设置中连接后台'
                  "
                  @click="startNewAccount(platform)"
                >
                  <el-icon><Plus /></el-icon>
                </button>
              </div>

              <div class="platform-accounts">
                <RouterLink
                  v-for="account in accountsByPlatform[platform]"
                  :key="account.id"
                  :to="{ path: '/accounts', query: { platform, account: account.id } }"
                  class="account-item"
                  :class="{ active: activeAccountId === account.id }"
                >
                  <span
                    class="account-dot"
                    :class="accountStateClass(account)"
                    :title="accountStateTitle(account)"
                  />
                  <span class="account-name" :title="account.nickname">
                    {{ account.nickname || account.uid || "未命名账号" }}
                  </span>
                </RouterLink>

                <RouterLink
                  v-if="isNewAccount && activePlatform === platform"
                  :to="{ path: '/accounts', query: { platform, new: '1' } }"
                  class="account-item new-account active"
                >
                  <span class="account-dot creating" />
                  <span class="account-name">新增{{ PLATFORM_META[platform].label }}账号</span>
                </RouterLink>

                <p
                  v-if="
                    !accountsByPlatform[platform].length &&
                    !(isNewAccount && activePlatform === platform)
                  "
                  class="platform-empty"
                >
                  {{ !store.authenticated ? "登录后台后显示" : "暂无账号" }}
                </p>
              </div>
            </section>
          </div>

          <RouterLink to="/publish" class="nav-item">
            <el-icon><Promotion /></el-icon>
            <span>执行发布</span>
          </RouterLink>
          <RouterLink to="/articles" class="nav-item">
            <el-icon><Document /></el-icon>
            <span>已发布文章</span>
          </RouterLink>
          <RouterLink to="/settings" class="nav-item">
            <el-icon><Setting /></el-icon>
            <span>设置</span>
          </RouterLink>
        </nav>
      </div>

      <div class="sidebar-footer">
        <button
          class="cookie-upload-trigger"
          type="button"
          :disabled="!store.authenticated || uploadingCookies"
          :title="
            store.authenticated
              ? '将本机加密缓存中的平台 Cookie 推送到服务器'
              : '请先在设置中连接后台'
          "
          @click="uploadLocalCookies"
        >
          <el-icon v-if="uploadingCookies" class="is-loading"><Loading /></el-icon>
          <el-icon v-else><UploadFilled /></el-icon>
          <span>{{ uploadingCookies ? "正在上传 Cookie…" : "上传本地 Cookie" }}</span>
        </button>
        <div class="sidebar-status" :class="connectionTone">
          <el-icon><Connection /></el-icon>
          <span>{{ store.connectedLabel }}</span>
        </div>
        <div class="sidebar-note">
          <el-icon><CircleCheckFilled /></el-icon>
          <span>平台 Cookie 本机加密保存，仅按需推送后台</span>
        </div>
      </div>
    </aside>

    <main class="main-area">
      <header v-if="isAccountPage" class="account-tabbar">
        <div
          ref="tabStripRef"
          class="account-tab-strip"
          role="tablist"
          aria-label="账号标签页"
          @dragover.self="onTabStripDragOver"
          @drop.self="onTabStripDrop"
        >
          <div
            v-for="tab in store.preview.tabs"
            :key="tab.tabId"
            class="account-tab-item"
            :class="{
              active: store.preview.activeTabId === tab.tabId,
              dragging: draggingTabId === tab.tabId,
              'drop-before':
                dropTab?.tabId === tab.tabId && dropTab.placement === 'before',
              'drop-after':
                dropTab?.tabId === tab.tabId && dropTab.placement === 'after'
            }"
            :draggable="store.preview.tabs.length > 1"
            @dragstart="onTabDragStart($event, tab)"
            @dragover="onTabDragOver($event, tab)"
            @drop="onTabDrop($event, tab)"
            @dragend="clearTabDrag"
          >
            <button
              class="account-tab-main"
              type="button"
              role="tab"
              :aria-selected="store.preview.activeTabId === tab.tabId"
              :title="`${tabStateTitle(tab)}；拖动可调整顺序`"
              @click="selectTab(tab)"
            >
              <PlatformLogo
                v-if="tab.platform"
                :platform="tab.platform"
                :size="16"
              />
              <span class="account-tab-title">{{ tabTitle(tab) }}</span>
              <span
                class="account-tab-state"
                :class="tabStateClass(tab)"
                :title="tabStateTitle(tab)"
              />
            </button>
            <button
              class="account-tab-close"
              type="button"
              :title="`关闭${tabTitle(tab)}`"
              @click.stop="closeTab(tab)"
            >
              <el-icon><Close /></el-icon>
            </button>
          </div>
          <span v-if="!store.preview.tabs.length" class="account-tab-placeholder">
            账号授权
          </span>
        </div>
        <div class="account-tabbar-actions">
          <button
            class="log-trigger"
            type="button"
            aria-haspopup="dialog"
            :aria-expanded="logsOpen"
            :title="unseenIssues ? '有新的警告或错误，点击查看操作日志' : '查看操作日志'"
            @click="openLogs"
          >
            <el-icon><Tickets /></el-icon>
            <span>操作日志</span>
            <span v-if="unseenIssues" class="log-trigger-badge">{{ unseenLabel }}</span>
          </button>
        </div>
      </header>

      <header v-else class="topbar">
        <div>
          <p class="eyebrow">SOCIALHUB WORKER</p>
          <h1>{{ pageTitle }}</h1>
        </div>
        <div class="topbar-meta">
          <button
            class="log-trigger"
            type="button"
            aria-haspopup="dialog"
            :aria-expanded="logsOpen"
            :title="unseenIssues ? '有新的警告或错误，点击查看操作日志' : '查看操作日志'"
            @click="openLogs"
          >
            <el-icon><Tickets /></el-icon>
            <span>操作日志</span>
            <span v-if="unseenIssues" class="log-trigger-badge">{{ unseenLabel }}</span>
          </button>
          <span class="connection-pill" :class="connectionTone">
            {{ store.auth?.authenticated ? "后台已连接" : "待登录" }}
          </span>
          <span class="server-url">{{ store.auth?.serverUrl || store.settings?.serverUrl }}</span>
        </div>
      </header>
      <div class="page-scroll" :class="{ 'page-scroll-account': isAccountPage }">
        <RouterView v-if="store.ready" />
        <div v-else class="loading-state">
          <el-skeleton :rows="7" animated />
        </div>
      </div>
    </main>

    <el-drawer
      v-model="logsOpen"
      title="操作日志"
      class="log-drawer"
      header-class="log-drawer-header"
      body-class="log-drawer-body"
      size="min(440px, 92vw)"
      append-to-body
    >
      <template #header>
        <div class="log-drawer-heading">
          <h2>操作日志</h2>
          <p>发布、采集、上传和登录摘要；完整日志写入本地文件</p>
        </div>
      </template>
      <LogPanel :logs="store.logs" embedded hide-header />
    </el-drawer>
  </div>
</template>
