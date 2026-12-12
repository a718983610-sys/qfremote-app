import { defineConfig } from '@playwright/test';
// QF_BROWSER_CHANNEL=chrome 用本机 Chrome；QF_BROWSER_EXECUTABLE 指定已装 Chromium 路径
// （CI/离线环境浏览器版本与 Playwright 包不一致时用，避免临时下载）。
const launchOptions = process.env.QF_BROWSER_EXECUTABLE ? { executablePath: process.env.QF_BROWSER_EXECUTABLE } : undefined;
export default defineConfig({ testMatch: '*.spec.mjs', use: { channel: process.env.QF_BROWSER_CHANNEL || undefined, launchOptions } });
