# 八门 Web 分发独立验收（2027-01-02，只查现有原件）

正式 3/8（一、二、七），八门 HOLD。桥 46 件自足包缺口已关（24a0623b）。
本件仅核 Web 已有发布档案的包摘要与既有证据索引；没有的标未证。
未合 main、未切生产、未删 MC，未碰用户电脑前台。Apple 排除。

## 结论

**Web 控制台无发布包实体、无包摘要登记——分发身份未证。**
Web 以仓内源码树 server/webapp（gate6-web-wiring 头 8727711c 下 212 件）
加服务端装配形式存在，从未组过带摘要的发布档案（tar/zip+manifest+
SHA256）。本地仅有 2026-12-17 的历史只读候选 ZIP（dot-feed retrieved，
非 3.0 发布档案，无摘要登记对应现行头），不计。

## 既有证据索引（有原件）

- 运行见证：candidate/gate6-web-wiring-20270102 头 8727711c——纯垫片
  登录铸 qfr_ext、directory 200 1 在线、远控真帧 864×540 seq1→3、
  登出旧 jar 401；测试 web-readonly 5/5、assembly/gateway 42 过 1 跳、
  control-session 16/16。本地 gate6-web-wiring-20270102/REPORT.md。
- 实图：web-devices-1440.png SHA 57e4a093…、web-remote-1440.png
  SHA 8f79b8bc…（gate6-web-wiring evidence/）。
- 分发官网核查：candidate/gate6-distribution-20270101 头 801d7a53——
  下载链/release.json 三方一致（2.4.4）、dl 迁移顺序、16 残留清单。
- 分发覆盖总表：docs/qa/GATE8-DISTRIBUTION-COVERAGE-20270102.md
  （f9ad3c28），Web 行原判「无包实体」本件复核维持。

## 未证清单

1. Web 发布包实体与摘要：未证（无档案）。
2. 包实体同次运行见证：未证（见证跑的是源码树隔离装配）。
3. 2.4.4 Web 共存/回滚隔离原件：未证。
4. Pro 视频通道隔离实拍：未证（wiring 报告自登记）。
5. 生产装配（web authority 配置/ingress/nginx）：未部署，未证。

补法（下一件建议）：以定版头组 Web 发布档案（webapp+装配清单+
逐件 SHA+包摘要），隔离以包实体同次见证登录/设备/远控帧，
再登记对应关系。不切生产。
