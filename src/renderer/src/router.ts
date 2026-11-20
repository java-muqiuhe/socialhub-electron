import { createRouter, createWebHashHistory } from "vue-router";
import AccountsPage from "./pages/AccountsPage.vue";
import PublishPage from "./pages/PublishPage.vue";
import ArticlesPage from "./pages/ArticlesPage.vue";
import SettingsPage from "./pages/SettingsPage.vue";

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", redirect: "/accounts" },
    { path: "/accounts", name: "accounts", component: AccountsPage, meta: { title: "账号授权" } },
    { path: "/publish", name: "publish", component: PublishPage, meta: { title: "执行发布" } },
    { path: "/articles", name: "articles", component: ArticlesPage, meta: { title: "已发布文章" } },
    { path: "/settings", name: "settings", component: SettingsPage, meta: { title: "设置" } }
  ]
});

export default router;
