<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useRoute } from "vue-router";
import {
  CircleCheckFilled,
  Connection,
  Document,
  Key,
  Promotion,
  Setting
} from "@element-plus/icons-vue";
import { useAppStore } from "./stores/app";

const route = useRoute();
const store = useAppStore();

const pageTitle = computed(() => String(route.meta.title || ""));
const connectionTone = computed(() => {
  if (store.auth?.permissionDenied) {
    return "warning";
  }
  return store.auth?.authenticated ? "success" : "muted";
});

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

      <nav class="nav">
        <RouterLink to="/accounts" class="nav-item">
          <el-icon><Key /></el-icon>
          <span>账号授权</span>
        </RouterLink>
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

      <div class="sidebar-footer">
        <div class="sidebar-status" :class="connectionTone">
          <el-icon><Connection /></el-icon>
          <span>{{ store.connectedLabel }}</span>
        </div>
        <div class="sidebar-note">
          <el-icon><CircleCheckFilled /></el-icon>
          <span>JWT 与平台 Cookie 仅在主进程使用</span>
        </div>
      </div>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div>
          <p class="eyebrow">SOCIALHUB WORKER</p>
          <h1>{{ pageTitle }}</h1>
        </div>
        <div class="topbar-meta">
          <span class="connection-pill" :class="connectionTone">
            {{ store.auth?.authenticated ? "后台已连接" : "待登录" }}
          </span>
          <span class="server-url">{{ store.auth?.serverUrl || store.settings?.serverUrl }}</span>
        </div>
      </header>
      <div class="page-scroll">
        <RouterView v-if="store.ready" />
        <div v-else class="loading-state">
          <el-skeleton :rows="7" animated />
        </div>
      </div>
    </main>
  </div>
</template>
