# 现网 16 件残留清理清单

日期：2026-12-31。只出清单。没有删除、没有移动、没有登录东京服务器。

证据范围：公开站点 `https://qfremote.top/` 上已下载的页面和这些页面直接引用的脚本。页面是 `/`、`/features/`、`/pricing/`、`/download/`、`/3.0/`、`/channels/`、`/help/`、`/changelog/`、`/sitemap.xml`、`/robots.txt`，以及 `product.json`、`/assets/site.js`、`/assets/home-b66e7eb47a.js`、`/assets/app.js`、`/assets/changelog-filter.js`。在这些正文里搜 16 个路径，`href` / `src` 和其余正文的命中都是 0。这不是服务器磁盘上的全文件 grep。没有索取 SSH。

16 个 URL 当前都返回 HTTP 200，所以文件还在网站根下，只是现行页面没有引用。

总回滚：现在什么都没删。以后若移出网站根，先把下表 SHA-256 的原字节存到网站根以外，再移走。要回滚，把同一 SHA-256 的字节放回原路径。不要从本仓库找回，这些残留没有进仓库。

| # | 路径 | 字节 | SHA-256 | 疑似用途 | 页面引用 | 建议 |
|---|---|---:|---|---|---|---|
| 1 | `/srv/qfremote-website/assets/app.js` | 151446 | `640d15516e3882a6a2861cecde41da6a0ce9ad549ba71e5c10364eae1de559bc` | 旧官网脚本。文件头写明从 `product.json` 渲染版本、下载、校验码。现行页用的是 `site.js` 和静态 HTML | 已下载页面的 href/src 命中 0 | 先确认没有外部书签再移出网站根。它现在仍可被直接打开 |
| 2 | `/srv/qfremote-website/dafeiyu-qq-change-20261123.zip` | 828184 | `0d9383a7f8883d8e76dfc72923ce7b43380005e394a14f641a0fc9a03589a5f3` | 压缩包内是两张图：`dafeiyu-avatar-final-20261123.jpg`、`dafeiyu-profile-background-final.jpg`。与官网无关 | 命中 0 | 移出网站根，留在线下档案 |
| 3 | `/srv/qfremote-website/pet-persona-patch-20261123.zip` | 13377 | `ad3d3ddc5394528015aa4738ee8c34df6127b3e99ffebb9e3a035f88bcc2a3fd` | 桌宠人设补丁。内有 `patch_persona.py`、新旧人设文本、README | 命中 0 | 移出网站根 |
| 4 | `/srv/qfremote-website/pet-persona-patch-q12-20261123.zip` | 28726 | `c4cea9ca989e3a2eb3a873b23ec49a5c8e509e0c92d541557bd280fa18c1af47` | 桌宠人设 Q12 补丁。内有 `patch_persona_q12.py`、`run_tests_q12.py` | 命中 0 | 移出网站根 |
| 5 | `/srv/qfremote-website/pet-persona-patch-v2-20261123.zip` | 23845 | `5cabfa35487b826587d1c4521a3b25a2154a94c9c85fa198c200d6b04a7d378e` | 桌宠人设 v2。内有 `patch_persona.py`、`TEST-REPORT.md` | 命中 0 | 移出网站根 |
| 6 | `/srv/qfremote-website/pet-persona-patch-v3-20261123.zip` | 15438 | `8079fad791b949be381d2de11b7297d3f75ee25c531d4cbc5584dbbd4aafdcf8` | 桌宠人设 v3。内有 `patch_persona.py` 与新旧人设文本 | 命中 0 | 移出网站根 |
| 7 | `/srv/qfremote-website/product.json.bak-241-20261105` | 13089 | `9b70ecb15639d5d1c629668a31fcd0500c481d0ab966a12a8c73c16b4529d4e1` | `product.json` 备份，版本 2.4.0。Android 54260947 字节，Windows 121181096 字节 | 命中 0 | 移出网站根。若要留版本史，留在线下，不要继续公开 |
| 8 | `/srv/qfremote-website/product.json.bak-242-20261107` | 13693 | `858f4bfad28b32df68fc62f96162280efb574b78687d69fde7a4f8e50f7ee703` | 备份，版本 2.4.1。Android 54260943 字节，Windows 122100326 字节 | 命中 0 | 同上 |
| 9 | `/srv/qfremote-website/product.json.bak-243-20261107` | 14206 | `51bbe588294190b6bc2da4ba911b86bfc84b22a6ca178191e4d68b19c7baa532` | 备份，版本 2.4.2。Android 54260947 字节，Windows 122099479 字节 | 命中 0 | 同上 |
| 10 | `/srv/qfremote-website/product.json.bak-244-20261109` | 14866 | `5740886ade944ebac86abab8aa9c0d2bc50c8adbba5d69e2918f72d276767f4e` | 备份，版本 2.4.3。Android 54260943 字节，Windows 122104321 字节 | 命中 0 | 同上 |
| 11 | `/srv/qfremote-website/qq-persona-patch-q12-20261123.zip` | 25193 | `3dda8ff3f3b17920ffc2d8fd030600a0c334eb505c6b8678431d6a09c5ff1d9c` | QQ 人设 Q12 补丁。内有 `patch_persona_qq_q12.py`、`run_tests_qq_q12.py` | 命中 0 | 移出网站根 |
| 12 | `/srv/qfremote-website/qq-persona-patch-v3-20261125.zip` | 25314 | `1291a319fa41aee8b4da3b125832c3c302f213bd9ffe2289857b739975b0a5f8` | QQ / 桌宠人设 v3 包。内有 `apply_persona_v3.py` | 命中 0 | 移出网站根 |
| 13 | `/srv/qfremote-website/qq-persona-patch-v4-20261126.zip` | 29315 | `5dc8abf1d05ac6df83e919f4cfeb8d9da5c6cb37b2cd457d43d0bf6d72179bf6` | 人设 v4。内有 `apply_persona_v4.py` 与新旧文本 | 命中 0 | 移出网站根 |
| 14 | `/srv/qfremote-website/qq-persona-patch-v41-20261126.zip` | 31312 | `42266ac50feeb509a5e1e76979ad6e24f211de4eb19af2a8f53189e775f67c2a` | 人设 v4.1。内有 `apply_persona_v41.py`。`verify_v41.py` 也指向这份补丁 | 命中 0 | 移出网站根 |
| 15 | `/srv/qfremote-website/read_pet_memory.py` | 394 | `51e454d71e67ffee52b11c9ff12e74abd39e63f502cd3721b107e0b9bbe59aad` | 只读本地 `D:\.dsh\dsh-pet\memory.json` 的脚本，搜两处中文。与官网无关 | 命中 0 | 移出网站根 |
| 16 | `/srv/qfremote-website/verify_v41.py` | 909 | `96592f456c8e967a32f4d954fad947856c543b399433498adad96e027ea7674e` | 只读核对桌宠与 QQ 人设 SHA-256 的脚本。依赖本机路径 `D:\ASUS\Downloads\qq-persona-patch-v41-20261126` | 命中 0 | 移出网站根 |

每件的页面引用证据都是同一条：在上面列出的公开页面和脚本里搜索该文件名，输出为空。原始输出在 `ops/website-snapshot-20261231/residue-grep.txt`。
