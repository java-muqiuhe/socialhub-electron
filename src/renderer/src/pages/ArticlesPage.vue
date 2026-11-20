<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { Refresh, Search } from "@element-plus/icons-vue";
import { PLATFORMS, PLATFORM_META, type Platform } from "@shared/constants";
import type { PublishedArticle } from "@shared/contracts";
import PlatformBadge from "../components/PlatformBadge.vue";
import { useAppStore } from "../stores/app";
import { toErrorMessage } from "../utils/errors";

const store = useAppStore();
const platformFilter = ref<Platform | "">("");
const keyword = ref("");
const pageNo = ref(1);
const loading = ref(false);
const pageSize = 20;

const totalPages = computed(() =>
  Math.max(1, Math.ceil(store.articles.total / pageSize))
);

function readCountText(value?: number): string {
  if (value === null || value === undefined) {
    return "—";
  }
  return Number(value).toLocaleString("zh-CN");
}

function urlText(article: PublishedArticle): string {
  return article.contentUrl || "—";
}

async function fetchPage(options: { resetPage?: boolean; silent?: boolean } = {}): Promise<void> {
  if (!store.authenticated) {
    if (!options.silent) {
      ElMessage.warning("请先登录后台");
    }
    return;
  }
  if (loading.value) {
    return;
  }
  if (options.resetPage) {
    pageNo.value = 1;
  }
  loading.value = true;
  try {
    await store.fetchArticles({
      pageNo: pageNo.value,
      pageSize,
      platform: platformFilter.value || undefined,
      keyword: keyword.value.trim() || undefined
    });
    const pages = Math.max(1, Math.ceil(store.articles.total / pageSize));
    if (pageNo.value > pages) {
      pageNo.value = pages;
      await store.fetchArticles({
        pageNo: pageNo.value,
        pageSize,
        platform: platformFilter.value || undefined,
        keyword: keyword.value.trim() || undefined
      });
    }
    if (!options.silent) {
      ElMessage.success(`查询完成，共 ${store.articles.total} 篇文章`);
    }
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    loading.value = false;
  }
}

function handleQuery(): void {
  void fetchPage({ resetPage: true });
}

function handleReset(): void {
  platformFilter.value = "";
  keyword.value = "";
  void fetchPage({ resetPage: true });
}

function handleRefresh(): void {
  void fetchPage();
}

function handlePageChange(page: number): void {
  pageNo.value = page;
  void fetchPage();
}

async function openArticle(article: PublishedArticle): Promise<void> {
  if (!article.contentUrl) {
    ElMessage.warning("该文章没有可打开的地址");
    return;
  }
  try {
    await store.openArticle(article.contentUrl);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

function handleRowDblClick(row: PublishedArticle): void {
  void openArticle(row);
}

onMounted(() => {
  void fetchPage({ silent: true });
});

watch(
  () => store.auth?.authenticated,
  (authenticated, previous) => {
    if (authenticated && !previous) {
      void fetchPage({ silent: true });
    }
  }
);
</script>

<template>
  <div class="stack">
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">文章筛选</h2>
          <p class="card-subtitle">
            平台与标题关键字在查询时提交，登录失效不会清空当前筛选条件。
          </p>
        </div>
        <el-tag type="info" effect="plain">每页 {{ pageSize }} 条</el-tag>
      </div>
      <div class="filter-row">
        <span class="field-label">平台</span>
        <el-select v-model="platformFilter" class="platform-select" placeholder="全部平台">
          <el-option label="全部平台" value="" />
          <el-option
            v-for="platform in PLATFORMS"
            :key="platform"
            :label="PLATFORM_META[platform].label"
            :value="platform"
          />
        </el-select>
        <span class="field-label">标题</span>
        <el-input
          v-model="keyword"
          class="keyword-input"
          clearable
          placeholder="输入标题关键字"
          @keyup.enter="handleQuery"
        />
        <el-button
          type="primary"
          :loading="loading"
          :disabled="!store.authenticated"
          @click="handleQuery"
        >
          <el-icon><Search /></el-icon>
          查询
        </el-button>
        <el-button :disabled="loading" @click="handleReset">重置</el-button>
        <el-button :disabled="loading || !store.authenticated" @click="handleRefresh">
          <el-icon><Refresh /></el-icon>
          刷新
        </el-button>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">已发布文章</h2>
          <p class="card-subtitle">
            双击行或点击“打开文章”调用系统默认浏览器；无地址的记录禁止打开。
          </p>
        </div>
        <el-tag type="success" effect="plain">共 {{ store.articles.total }} 篇</el-tag>
      </div>

      <el-table
        v-loading="loading"
        :data="store.articles.records"
        row-key="id"
        size="small"
        @row-dblclick="handleRowDblClick"
      >
        <el-table-column prop="id" label="文章 ID" width="130">
          <template #default="{ row }">
            <span class="mono">{{ row.id }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="title" label="标题" min-width="300" show-overflow-tooltip />
        <el-table-column label="平台" width="100">
          <template #default="{ row }">
            <PlatformBadge :platform="row.platform" />
          </template>
        </el-table-column>
        <el-table-column label="文章地址" min-width="260" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="url-text" :class="{ muted: !row.contentUrl }" :title="urlText(row)">
              {{ urlText(row) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="阅读量" width="100" align="right">
          <template #default="{ row }">
            <span class="read-count">{{ readCountText(row.readCount) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="发布时间" width="170">
          <template #default="{ row }">
            <span class="mono">{{ row.actualPublishAt || "—" }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="104" fixed="right">
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              :disabled="!row.contentUrl"
              @click="openArticle(row)"
            >
              打开文章
            </el-button>
          </template>
        </el-table-column>
        <template #empty>
          <div class="empty-hint">
            {{ store.authenticated ? "没有符合条件的已发布文章" : "请先登录后台后查询" }}
          </div>
        </template>
      </el-table>

      <div class="pager">
        <span>共 {{ store.articles.total }} 条 · 第 {{ pageNo }} / {{ totalPages }} 页</span>
        <el-pagination
          background
          layout="prev, pager, next"
          :total="store.articles.total"
          :page-size="pageSize"
          :current-page="pageNo"
          :disabled="loading || !store.authenticated"
          @current-change="handlePageChange"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.filter-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.platform-select {
  width: 160px;
}

.keyword-input {
  width: min(340px, 48vw);
}

.url-text {
  display: block;
  overflow: hidden;
  color: var(--color-primary);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.url-text.muted {
  color: var(--color-muted);
}

.read-count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

@media (max-width: 980px) {
  .keyword-input {
    width: 100%;
  }
}
</style>
