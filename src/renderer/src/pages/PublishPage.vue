<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { DataLine, Promotion, Refresh, VideoPlay } from "@element-plus/icons-vue";
import type { PublishQueueItem } from "@shared/contracts";
import { formatCountdown, formatPlanTime, isDue, parsePlanTime } from "@shared/schedule";
import LogPanel from "../components/LogPanel.vue";
import PlatformBadge from "../components/PlatformBadge.vue";
import { useAppStore } from "../stores/app";
import { toErrorMessage } from "../utils/errors";

const store = useAppStore();
const now = ref(new Date());
const selectedRows = ref<PublishQueueItem[]>([]);
const working = ref(false);
let ticker: number | undefined;

const busy = computed(() => store.busy || working.value);
const dueCount = computed(
  () => store.queue.filter((item) => isDue(item.planPublishAt, now.value)).length
);
const upcomingCount = computed(() => store.queue.length - dueCount.value);
const engineLabel = computed(() =>
  store.settings?.publishEngine === "dom" ? "DOM 点击发布" : "平台接口发布"
);
const executionLogs = computed(() =>
  store.logs.filter((item) => item.scope === "publish" || item.scope === "metrics")
);

function planTime(item: PublishQueueItem): string {
  return formatPlanTime(item.planPublishAt);
}

function countdown(item: PublishQueueItem): string {
  return formatCountdown(parsePlanTime(item.planPublishAt), now.value);
}

function publishType(item: PublishQueueItem): string {
  const noteType = String(item.note.noteType || item.noteType || "").toLowerCase();
  if (noteType) {
    const labels: Record<string, string> = {
      article: "文章",
      answer: "回答",
      video: "视频",
      image: "图文",
      weibo: "微博动态",
      note: "小红书图文"
    };
    if (labels[noteType]) {
      return labels[noteType];
    }
  }
  if (item.platform === "weibo") {
    return "微博动态";
  }
  if (item.platform === "xiaohongshu") {
    return "小红书图文";
  }
  return item.questionId ? "知乎回答" : "知乎文章";
}

function statusLabel(item: PublishQueueItem): string {
  return isDue(item.planPublishAt, now.value) ? "可执行" : "等待到期";
}

function titleOf(item: PublishQueueItem): string {
  return item.note.title || item.taskTitle || item.note.id || item.id;
}

function handleSelection(rows: PublishQueueItem[]): void {
  selectedRows.value = rows;
}

async function refreshQueue(silent = false): Promise<void> {
  if (!store.authenticated) {
    if (!silent) {
      ElMessage.warning("请先登录后台");
    }
    return;
  }
  working.value = true;
  try {
    await store.refreshQueue();
    if (!silent) {
      ElMessage.success(`队列已刷新，共 ${store.queue.length} 条任务`);
    }
  } catch (error) {
    if (!silent) {
      ElMessage.error(toErrorMessage(error));
    }
  } finally {
    working.value = false;
  }
}

function reportSummary(summary: {
  total: number;
  successCount: number;
  failedCount: number;
}): void {
  if (!summary.total) {
    ElMessage.info("当前没有可执行的发布任务");
    return;
  }
  const message = `执行完成：成功 ${summary.successCount}/${summary.total}，失败 ${summary.failedCount}`;
  if (summary.failedCount) {
    ElMessage.warning(message);
  } else {
    ElMessage.success(message);
  }
}

async function runSelected(): Promise<void> {
  if (!selectedRows.value.length) {
    ElMessage.warning("请先选择要执行的发布任务");
    return;
  }
  const earlyItems = selectedRows.value.filter((item) => !isDue(item.planPublishAt));
  let allowEarly = false;
  if (earlyItems.length) {
    try {
      await ElMessageBox.confirm(
        `所选任务中有 ${earlyItems.length} 条尚未到期，是否确认提前发布？提前发布后不可撤销。`,
        "提前发布确认",
        { type: "warning", confirmButtonText: "提前发布", cancelButtonText: "取消" }
      );
      allowEarly = true;
    } catch {
      return;
    }
  }
  working.value = true;
  try {
    const summary = await store.runSelected(
      selectedRows.value.map((item) => item.id),
      allowEarly
    );
    reportSummary(summary);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function runDue(): Promise<void> {
  if (!dueCount.value) {
    ElMessage.info("当前没有到期任务");
    return;
  }
  working.value = true;
  try {
    const summary = await store.runDue();
    reportSummary(summary);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

async function collectMetrics(): Promise<void> {
  working.value = true;
  try {
    const summary = await store.collectMetrics(true);
    const message = `阅读量采集完成：账号成功 ${summary.successCount}/${summary.accountTotal}，处理 ${summary.itemCount} 篇文章`;
    if (summary.failedCount) {
      ElMessage.warning(message);
    } else {
      ElMessage.success(message);
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    working.value = false;
  }
}

onMounted(() => {
  ticker = window.setInterval(() => {
    now.value = new Date();
  }, 1_000);
  void refreshQueue(true);
});

onBeforeUnmount(() => {
  if (ticker) {
    window.clearInterval(ticker);
  }
});
</script>

<template>
  <div class="stack">
    <section class="card soft engine-card">
      <div>
        <h2 class="card-title">当前发布方式：{{ engineLabel }}</h2>
        <p class="card-subtitle">
          {{
            store.settings?.publishEngine === "dom"
              ? "通过浏览器页面点击完成发布，适合需要页面交互的内容。"
              : "通过平台接口完成发布，知乎与微博生效。"
          }}
          小红书固定使用可见浏览器 DOM 发布；设置在下一次任务执行时生效。
        </p>
      </div>
      <div class="actions">
        <el-tag type="primary" effect="plain">{{ engineLabel }}</el-tag>
        <RouterLink class="engine-link" to="/settings">调整发布方式</RouterLink>
      </div>
    </section>

    <div class="page-grid">
      <div class="stack">
        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">待发布队列</h2>
              <p class="card-subtitle">
                提前发布需要二次确认；同一任务执行期间会加锁，禁止重复提交。
              </p>
            </div>
            <div class="actions">
              <el-button :disabled="busy || !store.authenticated" @click="refreshQueue(false)">
                <el-icon><Refresh /></el-icon>
                刷新队列
              </el-button>
              <el-button :disabled="busy || !store.authenticated" @click="collectMetrics">
                <el-icon><DataLine /></el-icon>
                获取阅读量
              </el-button>
              <el-button
                type="primary"
                :disabled="busy || !store.authenticated || !selectedRows.length"
                @click="runSelected"
              >
                <el-icon><Promotion /></el-icon>
                执行选中
              </el-button>
              <el-button
                type="success"
                :disabled="busy || !store.authenticated || !dueCount"
                @click="runDue"
              >
                <el-icon><VideoPlay /></el-icon>
                执行全部到期
              </el-button>
            </div>
          </div>

          <div class="status-grid queue-stats">
            <div class="metric">
              <span>队列总数</span>
              <strong>{{ store.queue.length }}</strong>
            </div>
            <div class="metric">
              <span>可执行</span>
              <strong>{{ dueCount }}</strong>
            </div>
            <div class="metric">
              <span>等待到期</span>
              <strong>{{ upcomingCount }}</strong>
            </div>
            <div class="metric">
              <span>已选中</span>
              <strong>{{ selectedRows.length }}</strong>
            </div>
          </div>

          <el-table
            :data="store.queue"
            row-key="id"
            size="small"
            class="queue-table"
            @selection-change="handleSelection"
          >
            <el-table-column type="selection" width="44" />
            <el-table-column label="平台" width="100">
              <template #default="{ row }">
                <PlatformBadge :platform="row.platform" />
              </template>
            </el-table-column>
            <el-table-column label="账号" min-width="130">
              <template #default="{ row }">
                {{ row.accountNickname || row.accountId }}
              </template>
            </el-table-column>
            <el-table-column label="标题" min-width="260" show-overflow-tooltip>
              <template #default="{ row }">{{ titleOf(row) }}</template>
            </el-table-column>
            <el-table-column label="发布类型" width="110">
              <template #default="{ row }">{{ publishType(row) }}</template>
            </el-table-column>
            <el-table-column label="计划时间" width="170">
              <template #default="{ row }">
                <span class="mono">{{ planTime(row) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="倒计时" width="120">
              <template #default="{ row }">
                <span
                  class="countdown"
                  :class="{ due: isDue(row.planPublishAt, now) }"
                >
                  {{ countdown(row) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="100">
              <template #default="{ row }">
                <el-tag
                  :type="isDue(row.planPublishAt, now) ? 'success' : 'info'"
                  size="small"
                >
                  {{ statusLabel(row) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="载荷" width="112">
              <template #default="{ row }">
                <el-tag :type="row.materialsReady ? 'success' : 'warning'" size="small" effect="plain">
                  {{ row.materialsReady ? "已获取" : "执行时获取" }}
                </el-tag>
              </template>
            </el-table-column>
            <template #empty>
              <div class="empty-hint">
                {{ store.authenticated ? "暂无待发布任务" : "请先登录后台并刷新队列" }}
              </div>
            </template>
          </el-table>
        </section>
      </div>

      <LogPanel
        :logs="executionLogs"
        title="执行日志"
        subtitle="发布与阅读量采集摘要，[阅读量] 前缀为采集日志"
        :limit="120"
      />
    </div>
  </div>
</template>

<style scoped>
.engine-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
}

.engine-card .card-subtitle {
  max-width: 780px;
}

.engine-link {
  color: var(--color-primary);
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
}

.engine-link:hover {
  text-decoration: underline;
}

.queue-stats {
  margin-bottom: 16px;
}

.countdown {
  color: var(--color-muted);
  font-family: "Cascadia Code", Consolas, monospace;
  font-size: 11px;
}

.countdown.due {
  color: var(--color-success);
  font-weight: 600;
}

@media (max-width: 1100px) {
  .engine-card {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
