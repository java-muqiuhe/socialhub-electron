<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Connection, Loading, Refresh, UserFilled } from "@element-plus/icons-vue";
import { PLATFORMS, PLATFORM_META, type Platform } from "@shared/constants";
import type { ServerAccount } from "@shared/contracts";
import PlatformLogo from "../components/PlatformLogo.vue";
import PreviewCanvas from "../components/PreviewCanvas.vue";
import PreviewScrollbar from "../components/PreviewScrollbar.vue";
import { useAppStore } from "../stores/app";
import { toErrorMessage } from "../utils/errors";

const store = useAppStore();
const route = useRoute();
const router = useRouter();
const routeError = ref("");
const working = ref(false);

const routePlatform = computed<Platform | undefined>(() =>
  parsePlatform(route.query.platform)
);
const routeAccountId = computed(() => String(route.query.account || ""));
const routeNewAccount = computed(
  () => route.query.new === "1" && Boolean(routePlatform.value)
);
const activeTab = computed(() => store.activePreviewTab);
const hasTabs = computed(() => store.preview.tabs.length > 0);
const activePlatform = computed(
  () => activeTab.value?.platform || routePlatform.value
);
const pendingOpen = computed(
  () =>
    Boolean(routePlatform.value) &&
    (Boolean(routeAccountId.value) || routeNewAccount.value) &&
    !activeTab.value
);
const browserReady = computed(
  () =>
    Boolean(activeTab.value?.sessionId) &&
    !store.previewLoading &&
    !routeError.value &&
    activeTab.value?.phase !== "error"
);
const stateMessage = computed(
  () =>
    activeTab.value?.message ||
    store.preview.tabs.find((tab) => tab.tabId === store.preview.activeTabId)
      ?.message ||
    "正在读取账号页面…"
);
const previewNotice = computed(() => {
  const tab = activeTab.value;
  if (
    !tab?.message ||
    (tab.phase !== "login_required" && tab.phase !== "syncing")
  ) {
    return "";
  }
  return tab.message;
});

function parsePlatform(value: unknown): Platform | undefined {
  const text = String(value || "");
  return PLATFORMS.includes(text as Platform) ? (text as Platform) : undefined;
}

function findAccount(accountId: string): ServerAccount | undefined {
  return store.accounts.find((item) => item.id === accountId);
}

async function syncRoutePreview(): Promise<void> {
  if (!store.ready || !store.authenticated) {
    return;
  }
  if (working.value) {
    return;
  }

  const platform = routePlatform.value;
  const accountId = routeAccountId.value;
  const newAccount = routeNewAccount.value;
  const routeTabId = String(route.query.tab || "");

  if (!platform && !accountId && !newAccount) {
    routeError.value = "";
    if (
      routeTabId &&
      routeTabId !== store.preview.activeTabId &&
      store.preview.tabs.some((tab) => tab.tabId === routeTabId)
    ) {
      try {
        await store.activatePreviewTab({ tabId: routeTabId });
      } catch (error) {
        routeError.value = toErrorMessage(error);
      }
    }
    return;
  }

  if (!platform) {
    routeError.value = "平台参数无效，请从左侧重新选择账号";
    return;
  }

  const existing = newAccount
    ? store.preview.tabs.find(
        (tab) =>
          tab.platform === platform && tab.mode === "login" && !tab.accountId
      )
    : store.preview.tabs.find((tab) => tab.accountId === accountId);
  if (existing) {
    try {
      if (store.preview.activeTabId !== existing.tabId) {
        await store.activatePreviewTab({ tabId: existing.tabId });
      }
      await router.replace({
        path: "/accounts",
        query: { tab: existing.tabId }
      });
    } catch (error) {
      routeError.value = toErrorMessage(error);
    }
    return;
  }

  routeError.value = "";
  working.value = true;
  try {
    if (newAccount) {
      await store.previewLogin({ platform });
    } else if (accountId) {
      let account = findAccount(accountId);
      if (!account) {
        await store.refreshAccounts().catch(() => undefined);
        account = findAccount(accountId);
      }
      if (!account) {
        throw new Error("账号不存在或已被删除，请刷新左侧账号列表");
      }
      await store.previewAccount({ account });
    }
    const activeTabId = store.preview.activeTabId;
    if (activeTabId) {
      await router.replace({
        path: "/accounts",
        query: { tab: activeTabId }
      });
    }
  } catch (error) {
    routeError.value = toErrorMessage(error);
  } finally {
    working.value = false;
  }
}

async function retryPreview(): Promise<void> {
  routeError.value = "";
  if (
    routePlatform.value &&
    (routeAccountId.value || routeNewAccount.value)
  ) {
    await syncRoutePreview();
    return;
  }
  if (!activeTab.value?.tabId) {
    await syncRoutePreview();
    return;
  }
  working.value = true;
  try {
    await store.reloadPreview({ tabId: activeTab.value.tabId });
  } catch (error) {
    routeError.value = toErrorMessage(error);
  } finally {
    working.value = false;
  }
}

watch(
  [
    () => route.query.platform,
    () => route.query.account,
    () => route.query.new,
    () => route.query.tab,
    () => store.ready,
    () => store.authenticated,
    () => store.accountsLoaded,
    () => store.preview.tabs.length
  ],
  () => {
    void syncRoutePreview();
  },
  { immediate: true }
);
</script>

<template>
  <div class="account-page">
    <section v-if="!store.authenticated" class="account-welcome card">
      <div class="welcome-icon">
        <el-icon><Connection /></el-icon>
      </div>
      <h2>先连接管理后台</h2>
      <p>账号列表与登录态检测来自服务器，平台页面使用本机加密 Cookie；请先在设置页完成连接。</p>
      <RouterLink class="welcome-action" to="/settings">前往设置连接后台</RouterLink>
    </section>

    <section v-else-if="routeError" class="account-state card">
      <div class="state-icon state-icon-warning">!</div>
      <h2>账号页面未打开</h2>
      <p>{{ routeError }}</p>
      <el-button type="primary" @click="retryPreview">重新尝试</el-button>
    </section>

    <section
      v-else-if="(store.previewLoading || working || pendingOpen) && !activeTab"
      class="account-state card"
    >
      <div class="state-loader">
        <el-icon class="is-loading"><Loading /></el-icon>
      </div>
      <h2>正在打开账号页面</h2>
      <p>{{ stateMessage }}</p>
    </section>

    <section v-else-if="!hasTabs" class="account-welcome card">
      <div class="welcome-logos">
        <PlatformLogo
          v-for="platform in PLATFORMS"
          :key="platform"
          :platform="platform"
          :size="26"
        />
      </div>
      <div class="welcome-icon">
        <el-icon><UserFilled /></el-icon>
      </div>
      <h2>从左侧打开一个账号</h2>
      <p>
        点击账号会在顶部新增标签页；已打开的账号会保留，可在标签之间直接切换。
        点击每个平台旁的 + 可新增账号。
      </p>
    </section>

    <section v-else-if="activeTab?.phase === 'error'" class="account-state card">
      <div class="state-icon state-icon-warning">!</div>
      <h2>平台页面加载失败</h2>
      <p>{{ activeTab.message || "当前标签页加载失败，请重新尝试。" }}</p>
      <el-button type="primary" :loading="working" @click="retryPreview">
        重新加载
      </el-button>
    </section>

    <section v-else class="preview-shell">
      <template v-if="browserReady">
        <div v-if="previewNotice" class="preview-notice">
          {{ previewNotice }}
        </div>
        <div class="preview-body">
          <PreviewCanvas />
        </div>
        <PreviewScrollbar
          :tab-id="activeTab?.tabId"
          :hidden="store.previewHidden"
        />
      </template>
      <div v-else class="state-loader-panel">
        <div class="state-loader">
          <el-icon class="is-loading"><Loading /></el-icon>
        </div>
        <h2>正在打开账号页面</h2>
        <p>{{ stateMessage }}</p>
        <el-button :loading="working" @click="retryPreview">
          <el-icon><Refresh /></el-icon>
          重新加载
        </el-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.account-page {
  height: 100%;
  min-height: 0;
}

.account-welcome,
.account-state {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 9px;
  height: 100%;
  min-height: 420px;
  padding: 40px;
  text-align: center;
}

.account-welcome h2,
.account-state h2 {
  margin: 4px 0 0;
  font-size: 20px;
}

.account-welcome p,
.account-state p {
  max-width: 590px;
  margin: 0;
  color: var(--color-muted);
  font-size: 12px;
  line-height: 1.75;
}

.welcome-icon,
.state-loader {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 16px;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-size: 22px;
}

.state-loader .el-icon {
  font-size: 22px;
}

.welcome-logos {
  display: flex;
  gap: 8px;
  margin-bottom: 4px;
}

.welcome-action {
  margin-top: 8px;
  padding: 9px 14px;
  border-radius: 10px;
  background: var(--color-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
}

.welcome-action:hover {
  filter: brightness(1.04);
}

.state-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  font-size: 19px;
  font-weight: 800;
}

.state-icon-warning {
  background: #fff5e7;
  color: var(--color-warning);
}

.preview-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  border: 1px solid rgba(227, 232, 242, 0.92);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}

.preview-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background:
    radial-gradient(circle at 50% 18%, rgba(65, 117, 246, 0.08), transparent 34%),
    #f8faff;
}

.preview-notice {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid #f1e2c7;
  background: #fff9ee;
  color: #875d1d;
  font-size: 12px;
  line-height: 1.5;
}

.preview-notice::before {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--color-warning);
  content: "";
}

.state-loader-panel {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 9px;
  height: 100%;
  padding: 34px;
  text-align: center;
}

.state-loader-panel h2 {
  margin: 0;
  font-size: 16px;
}

.state-loader-panel p {
  max-width: 560px;
  margin: 0;
  color: var(--color-muted);
  font-size: 12px;
  line-height: 1.7;
}
</style>
