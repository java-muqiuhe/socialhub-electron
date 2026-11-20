<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  Connection,
  Refresh,
  SwitchButton,
  Upload,
  User
} from "@element-plus/icons-vue";
import {
  PLATFORMS,
  PLATFORM_META,
  SERVER_OPTIONS,
  type Platform
} from "@shared/constants";
import type {
  CollectorPlatformState,
  CollectorPlatformStatus,
  ServerAccount
} from "@shared/contracts";
import CollectorCanvas from "../components/CollectorCanvas.vue";
import LogPanel from "../components/LogPanel.vue";
import PlatformBadge from "../components/PlatformBadge.vue";
import { useAppStore } from "../stores/app";
import { toErrorMessage } from "../utils/errors";

type TagType = "success" | "warning" | "danger" | "info";

interface CollectorRow {
  key: string;
  slot: number;
  source: string;
  nickname: string;
  platform: Platform;
  status: CollectorPlatformStatus;
  message: string;
}

const store = useAppStore();
const serverUrl = ref(store.settings?.serverUrl || SERVER_OPTIONS[0].value);
const slotCount = ref(store.settings?.defaultSlots || 1);
const selectedAccounts = ref<ServerAccount[]>([]);
const working = ref(false);
const uploading = ref(false);

const busy = computed(() => store.busy || working.value);
const activeSlot = computed(() => {
  const slots = store.collector.slots;
  return slots.find((item) => item.slot === store.collector.activeSlot) || slots[0];
});
const readyCount = computed(
  () =>
    store.collector.slots.reduce(
      (total, slot) => total + slot.platforms.filter((item) => item.ready).length,
      0
    )
);
const uploadedCount = computed(
  () =>
    store.collector.slots.reduce(
      (total, slot) =>
        total + slot.platforms.filter((item) => item.status === "uploaded").length,
      0
    )
);
const collectorRows = computed<CollectorRow[]>(() =>
  store.collector.slots.flatMap((slot) =>
    slot.platforms.map((state) => ({
      key: `${slot.slot}-${state.platform}`,
      slot: slot.slot,
      source: slot.label,
      nickname: state.nickname || "—",
      platform: state.platform,
      status: state.status,
      message: state.message || "—"
    }))
  )
);
const reloginAccount = computed(() => {
  if (selectedAccounts.value.length !== 1) {
    return null;
  }
  const account = selectedAccounts.value[0];
  return store.validations[account.id]?.valid === false ? account : null;
});

function platformState(platform: Platform): CollectorPlatformState | undefined {
  return activeSlot.value?.platforms.find((item) => item.platform === platform);
}

function platformStatusLabel(platform: Platform): string {
  const state = platformState(platform);
  return state ? statusLabel(state.status) : "未打开";
}

function platformStatusType(platform: Platform): TagType {
  const state = platformState(platform);
  return state ? statusType(state.status) : "info";
}

function statusLabel(status: CollectorPlatformStatus): string {
  const labels: Record<CollectorPlatformStatus, string> = {
    waiting: "等待登录",
    partial: "部分就绪",
    ready: "可上传",
    uploading: "上传中",
    uploaded: "已上传",
    session_destroyed: "会话已销毁",
    closed: "已关闭"
  };
  return labels[status];
}

function statusType(status: CollectorPlatformStatus): TagType {
  if (status === "ready" || status === "uploaded") {
    return "success";
  }
  if (status === "partial" || status === "uploading") {
    return "warning";
  }
  if (status === "session_destroyed") {
    return "danger";
  }
  return "info";
}

function accountStatusLabel(account: ServerAccount): string {
  const validation = store.validations[account.id];
  if (!validation) {
    return "未检测";
  }
  return validation.valid ? "有效" : "失效";
}

function accountStatusType(account: ServerAccount): TagType {
  const validation = store.validations[account.id];
  if (!validation) {
    return "info";
  }
  return validation.valid ? "success" : "danger";
}

function accountMessage(account: ServerAccount): string {
  return store.validations[account.id]?.message || "尚未检测服务器 Cookie 有效性";
}

function handleAccountSelection(rows: ServerAccount[]): void {
  selectedAccounts.value = rows;
}

async function handleLogin(): Promise<void> {
  const target = serverUrl.value.trim();
  if (!target) {
    ElMessage.warning("请选择或输入服务器地址");
    return;
  }
  try {
    await store.login(target);
    ElMessage.success("后台登录成功");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

async function handleTestConnection(): Promise<void> {
  if (!serverUrl.value.trim()) {
    ElMessage.warning("请选择或输入服务器地址");
    return;
  }
  working.value = true;
  try {
    const result = await store.testConnection(serverUrl.value.trim());
    if (result.reachable && result.tokenValid) {
      ElMessage.success(result.message);
    } else if (result.reachable) {
      ElMessage.warning(result.message);
    } else {
      ElMessage.error(result.message);
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleLogout(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      "退出后将清除本地加密 Token 和 SSO 浏览器会话，平台账号不受影响。是否继续？",
      "退出登录",
      { type: "warning", confirmButtonText: "退出登录", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  working.value = true;
  try {
    await store.logout();
    ElMessage.success("已退出后台登录");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleOpenCollector(): Promise<void> {
  if (store.collector.open) {
    try {
      await ElMessageBox.confirm(
        "当前授权窗口将被关闭并使用新的窗口数量重新打开，未上传的登录状态会丢失。是否继续？",
        "重新打开授权窗口",
        { type: "warning", confirmButtonText: "重新打开", cancelButtonText: "取消" }
      );
    } catch {
      return;
    }
  }
  working.value = true;
  try {
    await store.openCollector({ slots: slotCount.value });
    await store.inspectCollector(false);
    ElMessage.success(`已打开 ${slotCount.value} 个账号授权窗口`);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handlePlatformLogin(platform: Platform): Promise<void> {
  working.value = true;
  try {
    await store.openPlatformLogin(platform);
    ElMessage.success(`已打开${PLATFORM_META[platform].label}登录页，请在授权区域完成登录`);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleCloseCollector(): Promise<void> {
  working.value = true;
  try {
    await store.closeCollector();
    ElMessage.success("已关闭账号授权浏览器");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleRefreshStatus(): Promise<void> {
  working.value = true;
  try {
    await store.inspectCollector(true);
    ElMessage.success("Cookie 状态已刷新");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleUpload(): Promise<void> {
  uploading.value = true;
  working.value = true;
  try {
    const summary = await store.uploadCookies();
    if (summary.failedCount) {
      ElMessage.warning(summary.message);
    } else if (summary.successCount) {
      ElMessage.success(summary.message);
    } else {
      ElMessage.info(summary.message);
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    uploading.value = false;
    working.value = false;
  }
}

async function handleValidate(): Promise<void> {
  working.value = true;
  try {
    const ids = selectedAccounts.value.map((item) => item.id);
    const results = await store.validateAccounts(ids.length ? ids : undefined);
    const invalid = results.filter((item) => !item.valid).length;
    if (invalid) {
      ElMessage.warning(`检测完成：${results.length} 个账号中 ${invalid} 个 Cookie 已失效`);
    } else {
      ElMessage.success(`检测完成：${results.length} 个账号 Cookie 均有效`);
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleRefreshAccounts(): Promise<void> {
  working.value = true;
  try {
    await store.refreshAccounts();
    ElMessage.success(`已刷新服务器账号，共 ${store.accounts.length} 个`);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function handleRelogin(): Promise<void> {
  const account = reloginAccount.value;
  if (!account) {
    ElMessage.warning("请选择一个已检测为失效的服务器账号");
    return;
  }
  try {
    await ElMessageBox.confirm(
      `将打开${PLATFORM_META[account.platform].label}登录页，重新授权账号“${account.nickname}”并覆盖服务器 Cookie。是否继续？`,
      "重新登录",
      { type: "warning", confirmButtonText: "重新登录", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  working.value = true;
  try {
    await store.openPlatformLogin(account.platform, account);
    ElMessage.success("已打开重新授权登录页，请完成登录后上传 Cookie");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

function reloginRow(account: ServerAccount): void {
  selectedAccounts.value = [account];
  void handleRelogin();
}

async function selectSlot(slot: number): Promise<void> {
  const target = store.collector.slots.find((item) => item.slot === slot);
  const platform =
    target?.platforms.find((item) => item.platform === store.collector.activePlatform)
      ?.platform || target?.platforms[0]?.platform;
  if (!platform) {
    return;
  }
  try {
    await store.switchCollector({ slot, platform });
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

async function selectPlatform(platform: Platform): Promise<void> {
  const slot = activeSlot.value?.slot;
  if (!slot) {
    return;
  }
  try {
    await store.switchCollector({ slot, platform });
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

async function focusCollectorRow(row: CollectorRow): Promise<void> {
  try {
    await store.switchCollector({ slot: row.slot, platform: row.platform });
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}
</script>

<template>
  <div class="stack">
    <section class="card connection-card">
      <div class="card-header">
        <div>
          <h2 class="card-title">后台连接</h2>
          <p class="card-subtitle">登录凭证由主进程使用 safeStorage 加密保存，不进入页面。</p>
        </div>
        <el-tag :type="store.auth?.authenticated ? 'success' : 'info'" effect="light">
          {{ store.auth?.authenticated ? "已登录" : "未登录" }}
        </el-tag>
      </div>
      <div class="field-row">
        <span class="field-label">服务器</span>
        <el-select
          v-model="serverUrl"
          class="server-select"
          filterable
          allow-create
          default-first-option
          placeholder="选择或输入服务器地址"
        >
          <el-option
            v-for="option in SERVER_OPTIONS"
            :key="option.value"
            :label="`${option.label} · ${option.value}`"
            :value="option.value"
          />
        </el-select>
        <el-button
          type="primary"
          :loading="store.busy"
          :disabled="busy || !serverUrl.trim()"
          @click="handleLogin"
        >
          <el-icon><Connection /></el-icon>
          打开浏览器登录
        </el-button>
        <el-button :disabled="busy" @click="handleTestConnection">测试连接</el-button>
        <el-button
          :disabled="busy || (!store.auth?.authenticated && !store.auth?.tokenAvailable)"
          @click="handleLogout"
        >
          <el-icon><SwitchButton /></el-icon>
          退出登录
        </el-button>
      </div>
      <div class="connection-meta">
        <span class="mono">{{ store.auth?.serverUrl || store.settings?.serverUrl }}</span>
        <span>{{ store.auth?.message || store.connectedLabel }}</span>
        <span v-if="store.auth?.permissionDenied" class="permission-hint">
          当前账号缺少自动发布工具权限，Token 仍保持有效。
        </span>
      </div>
    </section>

    <div class="page-grid">
      <div class="stack">
        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">账号授权窗口</h2>
              <p class="card-subtitle">
                每个窗口使用独立的内存 Session，支持 1～5 个账号并行登录。
              </p>
            </div>
            <div class="actions">
              <span class="field-label">窗口数量</span>
              <el-input-number v-model="slotCount" :min="1" :max="5" size="small" />
              <el-button
                type="primary"
                :loading="busy"
                :disabled="busy || !store.authenticated"
                @click="handleOpenCollector"
              >
                <el-icon><User /></el-icon>
                添加账号
              </el-button>
              <el-button
                :disabled="busy || !store.collector.open"
                @click="handleCloseCollector"
              >
                关闭浏览器
              </el-button>
            </div>
          </div>

          <div class="collector-stage" :class="{ empty: !store.collector.open }">
            <template v-if="store.collector.open">
              <div class="collector-overlay">
                <el-button
                  v-for="slot in store.collector.slots"
                  :key="slot.slot"
                  size="small"
                  :type="activeSlot?.slot === slot.slot ? 'primary' : 'default'"
                  @click="selectSlot(slot.slot)"
                >
                  {{ slot.label }}
                </el-button>
                <span class="overlay-divider" />
                <el-button
                  v-for="state in activeSlot?.platforms || []"
                  :key="state.platform"
                  size="small"
                  :type="store.collector.activePlatform === state.platform ? 'primary' : 'default'"
                  @click="selectPlatform(state.platform)"
                >
                  {{ state.label }}
                </el-button>
              </div>
              <CollectorCanvas />
            </template>
            <div v-else>
              <strong>尚未打开授权窗口</strong>
              <span>选择窗口数量后点击“添加账号”，或直接授权指定平台。</span>
            </div>
          </div>

          <div class="collector-stats">
            <div class="metric">
              <span>授权窗口</span>
              <strong>{{ store.collector.slots.length }}</strong>
            </div>
            <div class="metric">
              <span>可上传平台</span>
              <strong>{{ readyCount }}</strong>
            </div>
            <div class="metric">
              <span>本轮已上传</span>
              <strong>{{ uploadedCount }}</strong>
            </div>
            <div class="metric">
              <span>服务器账号</span>
              <strong>{{ store.accounts.length }}</strong>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">平台授权</h2>
              <p class="card-subtitle">
                支持单独打开知乎、微博、小红书登录页；小红书必须读取昵称和 UID 才可上传。
              </p>
            </div>
          </div>
          <div class="platform-grid">
            <div v-for="platform in PLATFORMS" :key="platform" class="platform-card">
              <div class="platform-card-header">
                <PlatformBadge :platform="platform" />
                <el-tag :type="platformStatusType(platform)" size="small">
                  {{ platformStatusLabel(platform) }}
                </el-tag>
              </div>
              <p>{{ PLATFORM_META[platform].loginUrl }}</p>
              <el-button
                size="small"
                :disabled="busy || !store.authenticated"
                @click="handlePlatformLogin(platform)"
              >
                授权 / 添加账号
              </el-button>
            </div>
          </div>
          <div class="actions action-row">
            <el-button
              type="primary"
              :disabled="busy || !store.collector.open"
              :loading="uploading"
              @click="handleUpload"
            >
              <el-icon><Upload /></el-icon>
              上传 Cookie
            </el-button>
            <el-button :disabled="busy || !store.authenticated" @click="handleValidate">
              检测有效性
            </el-button>
            <el-button
              :disabled="busy || !store.collector.open"
              @click="handleRefreshStatus"
            >
              <el-icon><Refresh /></el-icon>
              刷新状态
            </el-button>
            <el-button :disabled="busy || !store.authenticated" @click="handleRefreshAccounts">
              刷新账号
            </el-button>
            <el-button :disabled="busy || !reloginAccount" @click="handleRelogin">
              重新登录
            </el-button>
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Cookie 状态</h2>
              <p class="card-subtitle">
                后台每 2 秒只读检测一次；刷新状态会跳转平台首页补齐缺失 Cookie。
              </p>
            </div>
          </div>
          <el-table :data="collectorRows" row-key="key" size="small">
            <el-table-column prop="source" label="来源" width="100" />
            <el-table-column prop="nickname" label="账号" min-width="130" />
            <el-table-column label="平台" width="100">
              <template #default="{ row }">
                <PlatformBadge :platform="row.platform" />
              </template>
            </el-table-column>
            <el-table-column label="状态" width="110">
              <template #default="{ row }">
                <el-tag :type="statusType(row.status)" size="small">
                  {{ statusLabel(row.status) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="message" label="说明" min-width="240" show-overflow-tooltip />
            <el-table-column label="操作" width="82" fixed="right">
              <template #default="{ row }">
                <el-button link type="primary" @click="focusCollectorRow(row)">查看</el-button>
              </template>
            </el-table-column>
            <template #empty>
              <div class="empty-hint">暂无采集状态，请打开账号授权窗口</div>
            </template>
          </el-table>
        </section>

        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">服务器账号</h2>
              <p class="card-subtitle">
                选择账号后可单独检测有效性；只有失效账号允许重新登录并覆盖服务器 Cookie。
              </p>
            </div>
            <el-tag type="info" effect="plain">{{ store.accounts.length }} 个账号</el-tag>
          </div>
          <el-table
            :data="store.accounts"
            row-key="id"
            size="small"
            @selection-change="handleAccountSelection"
          >
            <el-table-column type="selection" width="44" />
            <el-table-column label="平台" width="100">
              <template #default="{ row }">
                <PlatformBadge :platform="row.platform" />
              </template>
            </el-table-column>
            <el-table-column prop="nickname" label="账号" min-width="150" />
            <el-table-column prop="uid" label="UID" min-width="120">
              <template #default="{ row }">{{ row.uid || "—" }}</template>
            </el-table-column>
            <el-table-column label="状态" width="96">
              <template #default="{ row }">
                <el-tag :type="accountStatusType(row)" size="small">
                  {{ accountStatusLabel(row) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="说明" min-width="260" show-overflow-tooltip>
              <template #default="{ row }">{{ accountMessage(row) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="96" fixed="right">
              <template #default="{ row }">
                <el-button
                  link
                  type="primary"
                  :disabled="store.validations[row.id]?.valid !== false || busy"
                  @click="reloginRow(row)"
                >
                  重新登录
                </el-button>
              </template>
            </el-table-column>
            <template #empty>
              <div class="empty-hint">
                {{ store.authenticated ? "服务器暂无授权账号" : "请先登录后台" }}
              </div>
            </template>
          </el-table>
        </section>
      </div>

      <LogPanel
        :logs="store.logs"
        title="操作日志"
        subtitle="采集、上传和登录摘要；完整日志写入本地文件"
      />
    </div>
  </div>
</template>

<style scoped>
.server-select {
  width: min(480px, 48vw);
}

.connection-meta {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding: 11px 13px;
  border-radius: 12px;
  background: var(--color-surface-soft);
  color: var(--color-muted);
  font-size: 11px;
  line-height: 1.6;
}

.permission-hint {
  color: var(--color-warning);
}

.collector-stage.empty {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 6px;
  text-align: center;
}

.collector-stage.empty strong {
  font-size: 15px;
}

.collector-stage.empty span {
  color: var(--color-muted);
  font-size: 12px;
}

.overlay-divider {
  width: 1px;
  height: 20px;
  background: var(--color-border);
  margin: 0 2px;
}

.collector-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-top: 14px;
}

.collector-stats .metric {
  background: var(--color-surface-soft);
}

.action-row {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--color-border);
}

@media (max-width: 980px) {
  .collector-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .server-select {
    width: 100%;
  }
}
</style>
