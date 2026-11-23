<script setup lang="ts">
import { computed } from "vue";
import { PLATFORM_META, type Platform } from "@shared/constants";
import zhihuLogo from "../assets/platforms/zhihu.png";
import weiboLogo from "../assets/platforms/weibo.png";
import xiaohongshuLogo from "../assets/platforms/xiaohongshu.png";

const props = withDefaults(
  defineProps<{
    platform: Platform;
    size?: number;
  }>(),
  { size: 18 }
);

const logoMap: Record<Platform, string> = {
  zhihu: zhihuLogo,
  weibo: weiboLogo,
  xiaohongshu: xiaohongshuLogo
};

const label = computed(() => PLATFORM_META[props.platform].label);
</script>

<template>
  <img
    class="platform-logo"
    :src="logoMap[platform]"
    :alt="`${label} Logo`"
    :style="{ width: `${size}px`, height: `${size}px` }"
  />
</template>

<style scoped>
.platform-logo {
  display: block;
  flex: 0 0 auto;
  border-radius: 5px;
  object-fit: contain;
}
</style>
