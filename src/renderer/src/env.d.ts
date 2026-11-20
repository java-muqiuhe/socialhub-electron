/// <reference types="vite/client" />

import type { SocialHubApi } from "../../shared/contracts";

declare global {
  interface Window {
    socialhub: SocialHubApi;
  }
}

export {};
