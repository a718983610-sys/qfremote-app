import {defineConfig} from '@playwright/test';
export default defineConfig({
 testMatch:'matrix.spec.mjs',workers:1,timeout:45000,outputDir:process.env.QF_CONNECT_RESULTS||'test-results',
 use:{headless:true,launchOptions:{executablePath:process.env.QF_BROWSER_EXECUTABLE||'/usr/bin/chromium',args:['--no-sandbox']}},
 reporter:'line',
});
