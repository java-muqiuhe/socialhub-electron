export const APP_NAME = "玑珐AI发布中心";
export const APP_VERSION = "1.5.0";

export const PLATFORMS = ["zhihu", "weibo", "xiaohongshu"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_META = {
  zhihu: {
    label: "知乎",
    apiValue: "ZHIHU",
    color: "#1772f6",
    loginUrl: "https://www.zhihu.com/signin?next=%2F",
    homeUrl: "https://www.zhihu.com/",
    cookieUrls: ["https://www.zhihu.com", "https://zhuanlan.zhihu.com"],
    cookieDomains: [".zhihu.com"],
    requiredCookies: ["z_c0", "_xsrf", "d_c0"],
    sessionCookie: "z_c0",
    preserveAllCookies: false
  },
  weibo: {
    label: "微博",
    apiValue: "WEIBO",
    color: "#e6162d",
    loginUrl:
      "https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&disp=popup&url=https%3A%2F%2Fweibo.com%2Fnewlogin%3Ftabtype%3Dweibo%26gid%3D102803%26openLoginLayer%3D0%26url%3Dhttps%3A%2F%2Fweibo.com%2F&from=weibopro",
    homeUrl: "https://weibo.com/",
    cookieUrls: [
      "https://weibo.com",
      "https://www.weibo.com",
      "https://passport.weibo.com"
    ],
    cookieDomains: [".weibo.com"],
    requiredCookies: ["XSRF-TOKEN", "SUB", "WBPSESS"],
    sessionCookie: "SUB",
    preserveAllCookies: false
  },
  xiaohongshu: {
    label: "小红书",
    apiValue: "XIAOHONGSHU",
    color: "#ff2442",
    loginUrl: "https://creator.xiaohongshu.com/login",
    homeUrl: "https://creator.xiaohongshu.com/new/home",
    cookieUrls: [
      "https://creator.xiaohongshu.com",
      "https://www.xiaohongshu.com",
      "https://www.xiaohongshu.com/explore"
    ],
    cookieDomains: [".xiaohongshu.com"],
    requiredCookies: ["web_session"],
    sessionCookie: "web_session",
    preserveAllCookies: true
  }
} satisfies Record<
  Platform,
  {
    label: string;
    apiValue: string;
    color: string;
    loginUrl: string;
    homeUrl: string;
    cookieUrls: string[];
    cookieDomains: string[];
    requiredCookies: string[];
    sessionCookie: string;
    preserveAllCookies: boolean;
  }
>;

export const SERVER_OPTIONS = [
  { label: "线上环境", value: "https://admin.salger.cn/jspwind" },
  { label: "测试环境", value: "http://test-admin.tmallalipayuc.com/jeecg-boot" },
  { label: "本地环境", value: "http://localhost:8080" }
] as const;

export const DEFAULT_SERVER = SERVER_OPTIONS[0].value;
export const PUBLISH_PERMISSION = "auto:publisher:execute";
export const PUBLISH_PERMISSION_MESSAGE =
  "当前账号缺少自动发布工具权限（auto:publisher:execute），请联系管理员在「角色管理」中分配后重试";

export const SSO_REDIRECTS = {
  production: "https://admin.salger.cn/dashboard/analysis",
  test: "http://test-admin.tmallalipayuc.com/jifa_aigc/aiwork/taoke",
  development: "http://localhost:3100/dashboard/analysis"
} as const;

export const PARTITIONS = {
  auth: "persist:socialhub-auth",
  preview: (sessionId: string) => `preview-${sessionId}`,
  account: (accountId: string) => `persist:publish-account-${accountId}`,
  publish: (itemId: string) => `publish-${itemId}`,
  metric: (accountId: string, runId: string) => `metric-${accountId}-${runId}`
} as const;

export const DEFAULT_SETTINGS = {
  serverUrl: DEFAULT_SERVER,
  publishEngine: "api",
  defaultSlots: 1,
  accountValidateIntervalMinutes: 60,
  metricHour: 12
} as const;

export const IPC = {
  auth: {
    status: "auth:status",
    login: "auth:login",
    testConnection: "auth:test-connection",
    logout: "auth:logout",
    changed: "auth:changed"
  },
  accounts: {
    list: "accounts:list",
    validate: "accounts:validate",
    uploadCachedCookies: "accounts:upload-cookies",
    accountSaved: "accounts:account-saved",
    validationChanged: "accounts:validation-changed",
    previewAccount: "accounts:preview:account",
    previewLogin: "accounts:preview:login",
    activatePreviewTab: "accounts:preview:activate",
    reorderPreviewTabs: "accounts:preview:reorder",
    reloadPreview: "accounts:preview:reload",
    closePreviewTab: "accounts:preview:close-tab",
    setPreviewBounds: "accounts:preview:bounds",
    getPreviewScroll: "accounts:preview:scroll-state",
    scrollPreview: "accounts:preview:scroll",
    setPreviewZoom: "accounts:preview:zoom",
    closePreview: "accounts:preview:close",
    previewChanged: "accounts:preview:changed"
  },
  publish: {
    listQueue: "publish:queue",
    runSelected: "publish:run-selected",
    runDue: "publish:run-due",
    setEngine: "publish:set-engine",
    progress: "publish:progress"
  },
  metrics: {
    collect: "metrics:collect",
    progress: "metrics:progress"
  },
  articles: {
    page: "articles:page",
    open: "articles:open"
  },
  settings: {
    get: "settings:get",
    update: "settings:update",
    openDataDirectory: "settings:open-data-directory",
    clearAuth: "settings:clear-auth"
  },
  logs: {
    event: "logs:event"
  }
} as const;
