<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  Connection,
  Delete,
  FolderOpened,
  InfoFilled,
  Lock,
  SwitchButton
} from "@element-plus/icons-vue";
import { APP_NAME, APP_VERSION, SERVER_OPTIONS } from "@shared/constants";
import type { DataDirectoryKey, PublishEngine } from "@shared/contracts";
import { useAppStore } from "../stores/app";
import { toErrorMessage } from "../utils/errors";

interface DirectoryItem {
  key: DataDirectoryKey;
  label: string;
  description: string;
}

const store = useAppStore();
const serverUrl = ref(store.settings?.serverUrl || "");
const engine = ref<PublishEngine>(store.settings?.publishEngine || "api");
const validateInterval = ref(store.settings?.accountValidateIntervalMinutes || 60);
const metricHour = ref(store.settings?.metricHour || 12);
const saving = ref(false);
const testing = ref(false);
const loginBusy = ref(false);
const switchingEngine = ref(false);

const directories: DirectoryItem[] = [
  { key: "data", label: "应用数据目录", description: "设置、日志、截图和安全存储的根目录" },
  { key: "settings", label: "设置文件", description: "settings.json 中的非敏感配置" },
  { key: "logs", label: "日志目录", description: "滚动日志，敏感字段已脱敏" },
  { key: "screenshots", label: "失败截图", description: "平台发布失败时自动保存" },
  {
    key: "secure",
    label: "安全存储目录",
    description: "存放 safeStorage 加密后的 Token 与平台 Cookie 缓存"
  },
  { key: "cache", label: "缓存目录", description: "浏览器缓存和临时文件" }
];

watch(
  () => store.settings,
  (value) => {
    if (!value) {
      return;
    }
    serverUrl.value = value.serverUrl;
    engine.value = value.publishEngine;
    validateInterval.value = value.accountValidateIntervalMinutes;
    metricHour.value = value.metricHour;
  }
);

async function saveSettings(): Promise<void> {
  if (!serverUrl.value.trim()) {
    ElMessage.warning("服务器地址不能为空");
    return;
  }
  saving.value = true;
  try {
    await store.updateSettings({
      serverUrl: serverUrl.value.trim(),
      publishEngine: engine.value,
      accountValidateIntervalMinutes: validateInterval.value,
      metricHour: metricHour.value
    });
    ElMessage.success("设置已保存，发布方式将在下一次任务执行时生效");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    saving.value = false;
  }
}

async function handleEngineChange(value: string | number | boolean): Promise<void> {
  const next = value === "dom" ? "dom" : "api";
  switchingEngine.value = true;
  try {
    await store.setPublishEngine(next);
    ElMessage.success(`发布方式已切换为${next === "dom" ? "DOM 点击发布" : "平台接口发布"}`);
  } catch (error) {
    engine.value = store.settings?.publishEngine || "api";
    ElMessage.error(toErrorMessage(error));
  } finally {
    switchingEngine.value = false;
  }
}

async function handleLogin(): Promise<void> {
  const target = serverUrl.value.trim();
  if (!target) {
    ElMessage.warning("请选择或输入服务器地址");
    return;
  }
  loginBusy.value = true;
  try {
    await store.login(target);
    ElMessage.success("后台登录成功");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    loginBusy.value = false;
  }
}

async function handleLogout(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      "退出后将清除本地加密 Token、SSO 浏览器会话和本机 Cookie 缓存；服务器账号与已上传 Cookie 不受影响。是否继续？",
      "退出后台登录",
      {
        type: "warning",
        confirmButtonText: "退出登录",
        cancelButtonText: "取消"
      }
    );
  } catch {
    return;
  }
  loginBusy.value = true;
  try {
    await store.logout();
    ElMessage.success("已退出后台登录");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  } finally {
    loginBusy.value = false;
  }
}

async function handleTestConnection(): Promise<void> {
  if (!serverUrl.value.trim()) {
    ElMessage.warning("请选择或输入服务器地址");
    return;
  }
  testing.value = true;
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
    testing.value = false;
  }
}

async function openDirectory(key: DataDirectoryKey): Promise<void> {
  try {
    await store.openDataDirectory(key);
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}

async function clearAuth(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      "将清除本地加密 Token、SSO 浏览器会话与本机 Cookie 缓存，下次使用需要重新登录后台。服务器账号与已上传 Cookie 不受影响。是否继续？",
      "清空后台登录",
      { type: "warning", confirmButtonText: "清空登录", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  try {
    await store.clearAuth();
    ElMessage.success("后台登录状态已清空");
  } catch (error) {
    ElMessage.error(toErrorMessage(error));
  }
}
</script>

<template>
  <div class="stack">
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">后台连接</h2>
          <p class="card-subtitle">
            修改服务器地址后需要重新打开浏览器登录；切换环境不会自动迁移平台 Cookie。
          </p>
        </div>
        <el-tag :type="store.auth?.authenticated ? 'success' : 'info'">
          {{ store.auth?.authenticated ? "已登录" : "未登录" }}
        </el-tag>
      </div>
      <div class="settings-row">
        <span class="field-label">服务器地址</span>
        <el-select
          v-model="serverUrl"
          class="server-input"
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
          :loading="loginBusy"
          :disabled="saving || testing || !serverUrl.trim()"
          @click="handleLogin"
        >
          <el-icon><Connection /></el-icon>
          打开浏览器登录
        </el-button>
        <el-button
          :loading="testing"
          :disabled="saving || loginBusy"
          @click="handleTestConnection"
        >
          <el-icon><Connection /></el-icon>
          测试连接
        </el-button>
        <el-button
          :disabled="
            saving ||
            loginBusy ||
            (!store.auth?.authenticated && !store.auth?.tokenAvailable)
          "
          @click="handleLogout"
        >
          <el-icon><SwitchButton /></el-icon>
          退出登录
        </el-button>
      </div>
      <div class="settings-note">
        <span class="mono">{{ store.auth?.serverUrl || store.settings?.serverUrl }}</span>
        <span>{{ store.auth?.message || store.connectedLabel }}</span>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">发布与调度</h2>
          <p class="card-subtitle">
            发布方式立即保存，但只在下一次任务执行时生效；执行中的任务不会切换引擎。
          </p>
        </div>
        <el-button type="primary" :loading="saving" @click="saveSettings">保存设置</el-button>
      </div>
      <div class="form-grid">
        <div class="form-item">
          <strong>发布方式</strong>
          <p>知乎与微博可选接口或 DOM；小红书始终使用可见浏览器 DOM。</p>
          <el-radio-group
            v-model="engine"
            :disabled="switchingEngine"
            @change="handleEngineChange"
          >
            <el-radio-button value="api">平台接口</el-radio-button>
            <el-radio-button value="dom">DOM 点击</el-radio-button>
          </el-radio-group>
        </div>
        <div class="form-item">
          <strong>账号有效性检测间隔</strong>
          <p>登录后按该间隔检测已推送至服务器的 Cookie，范围 5～1440 分钟。</p>
          <el-input-number v-model="validateInterval" :min="5" :max="1440" :step="15" />
        </div>
        <div class="form-item">
          <strong>每日阅读量采集时间</strong>
          <p>按 Asia/Shanghai 时区在每小时整点触发，默认 12:00。</p>
          <el-input-number v-model="metricHour" :min="0" :max="23" />
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">本地数据目录</h2>
          <p class="card-subtitle">
            数据根目录：<span class="mono">{{ store.settings?.dataDirectory }}</span>
          </p>
        </div>
      </div>
      <div class="settings-grid">
        <div v-for="item in directories" :key="item.key" class="settings-item">
          <strong>{{ item.label }}</strong>
          <p>{{ item.description }}</p>
          <el-button size="small" @click="openDirectory(item.key)">
            <el-icon><FolderOpened /></el-icon>
            打开目录
          </el-button>
        </div>
      </div>
    </section>

    <div class="settings-grid">
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">安全与登录</h2>
            <p class="card-subtitle">
              JWT 与平台 Cookie 均使用 Electron safeStorage 加密保存在本机，仅在主进程使用。
            </p>
          </div>
          <el-icon class="section-icon"><Lock /></el-icon>
        </div>
        <div class="security-panel">
          <p>
            清空操作会删除本地加密 Token、SSO 持久会话和本机 Cookie 缓存，但不会删除服务器账号和
            已经上传的平台 Cookie。
          </p>
          <el-button
            type="danger"
            plain
            :disabled="!store.auth?.tokenAvailable && !store.auth?.authenticated"
            @click="clearAuth"
          >
            <el-icon><Delete /></el-icon>
            清空后台登录
          </el-button>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">关于客户端</h2>
            <p class="card-subtitle">产品信息、版本和法律说明。</p>
          </div>
          <el-icon class="section-icon"><InfoFilled /></el-icon>
        </div>
        <div class="about-panel">
          <div class="about-row">
            <span>产品名称</span>
            <strong>{{ APP_NAME }}</strong>
          </div>
          <div class="about-row">
            <span>客户端版本</span>
            <strong>{{ APP_VERSION }}</strong>
          </div>
          <div class="about-row">
            <span>技术栈</span>
            <strong>Electron + Vue 3 + TypeScript</strong>
          </div>
          <p class="legal-text">
            本客户端仅供 Salger AI 内部运营使用。请勿在公共电脑保存平台登录状态；日志与错误信息不记录
            Token、Cookie 或 SSO ticket。隐私与数据保留策略以公司内部规范为准。
          </p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.settings-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.server-input {
  width: min(480px, 48vw);
}

.settings-note {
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
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.form-item {
  padding: 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface-soft);
}

.form-item strong {
  display: block;
  font-size: 13px;
}

.form-item p {
  margin: 5px 0 12px;
  color: var(--color-muted);
  font-size: 11px;
  line-height: 1.6;
}

.section-icon {
  color: var(--color-primary);
  font-size: 20px;
}

.security-panel p {
  margin: 0 0 14px;
  color: var(--color-muted);
  font-size: 12px;
  line-height: 1.7;
}

.about-panel {
  display: grid;
  gap: 9px;
}

.about-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--color-surface-soft);
  font-size: 12px;
}

.about-row span {
  color: var(--color-muted);
}

.legal-text {
  margin: 6px 0 0;
  color: var(--color-muted);
  font-size: 11px;
  line-height: 1.7;
}

@media (max-width: 980px) {
  .form-grid {
    grid-template-columns: 1fr;
  }

  .server-input {
    width: 100%;
  }
}
</style>
