# 全端辅助累计候选与真实 CI 阻塞（2026-12-13）
基线 7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f。将 PR #4–#7 的 19 个互不重叠路径在独立候选复用；逐路径校验源共同祖先与集成基线的 blob 和 mode 一致，保留原集成10其他文件。原 PR 保留，不合并或关闭。
新增：tests/membership-comparison-pages.py 修复旧测试未跟随 Android 权益入口提取为 _showComparison / showQfBottomSheet 的问题；不改变合同文案，不移除只读要求，额外核对入口绑定、完整列表、真实共用抽屉及安全区域。
CI 依据：PR4 run 49095497395 已失败；PR5/6/7 的 web_server 同样失败。Windows 外部独立验收凭据缺失（不伪造、不绕过）；Apple PR4 编译/单测已运行但模拟器 launch 150 秒超时，仍需真实重跑定位；其他候选运行尚未全部完成。官网/版本/合同等单项通过不等于发布通过。
接续：老蒋/Muse 优先对累计候选执行真实验收；比较最新集成树后择取，不必逐个移植旧 PR。需运行 Python 会员对比、Node/Playwright、Flutter、Xcode 及官网离线矩阵；Windows 补真实独立证据。正式截图、真实双会话、未落地业务、所有站长原始要求全量对照仍未闭合。不改发版门禁，不合 main、不部署、不签名。
