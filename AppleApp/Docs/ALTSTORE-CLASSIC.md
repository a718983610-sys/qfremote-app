# Apple P0 · AltStore Classic 使用指引（后续实施）

本包没有 IPA、没有签名或安装，也未登录 Apple 账户。以下是附件 00/01 的分发流程说明，不是已验收的设备操作。

1. 父线另行完成 release 候选验证，才由 macOS/Xcode 产出可侧载的 IPA，并核对登记版本和 SHA-256。模拟器 build 的 .app 不是可装在 iPhone 上的 IPA。
2. 在个人电脑按 AltStore Classic 的官方流程安装 AltServer，连接并信任自己的 iPhone/iPad，按设备提示完成 AltStore 安装。在自己的设备上完成 Apple Account 授权和平台信任操作；不向仓库、ChatGPT 或本指引提交密码、证书或验证码。
3. 在 AltStore Classic 导入父线交付并校验过的 IPA。免费开发签名按项目口径为 7 天；在到期前保持可连接 AltServer，按 AltStore 的刷新提示更新。设备限制、签名失败等如实登记，不绕过平台限制。
4. 签名到期导致 App 暂时打不开，不等于会员到期；会员计时依合同，不因签名到期擅自暂停、重置或补偿。恢复打开后由后续版本重新核对服务端的账号和权益状态。
5. 注册、购买和支付走官网；App 不接 StoreKit、不保存支付信息。后续网页回跳不得携带密码、完整密钥或长令牌；由 App 换取/核对服务端状态。P0 无网页业务跳转和支付。

分发方案为免费签名＋AltStore Classic，不使用 App Store/TestFlight；现在不做真实签名、证书、账号、真机安装或对外发布。三端先发、Apple 随后按独立门验收。
