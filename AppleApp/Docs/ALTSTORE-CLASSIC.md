# AltStore Classic：首次安装、七天续签与失效恢复

适用对象是父线及持有设备的站长本人。C3 只准备未签名的设备版 IPA、安装说明与验证规程；不是 App Store、TestFlight 或官网分发，也不是可公开订阅的下载源。不能用模拟器 .app 或历史候选替代本轮 IPA。

1. **先核对实物。** 父线交付指定 IPA 和独立登记的 SHA-256、字节数、版本及构建号；逐字节校验一致再传至本人设备的“文件”。最低系统与设备族以本次 IPA 实测元数据为准。不符即停。
2. **准备 AltServer。** 在自己的 Mac 或 Windows 电脑依 AltStore Classic 官方对应平台指引安装并启动 AltServer。用数据线连接已解锁的设备，核对连接的是本机，在电脑和设备上按系统提示确认信任。如计划无线刷新，先完成同步设置，并确保两端网络互通。
3. **安装 AltStore Classic。** 从 AltServer 菜单选 Install AltStore 和该设备。在本人设备及电脑上完成平台要求的验证；若系统提示，按本机设置完成开发者信任和开发者模式，再打开 AltStore Classic。认证界面不截图，不把认证资料发给其他人。
4. **导入。** 在 My Apps 点“＋”，从“文件”选已核对的 IPA；保持 AltServer 可达，等待本地签名、安装结束。核对列表内应用、剩余天数；从设备主屏幕冷启动。安装成功与首次启动分别登记，不能据此认定登录、远控或发布已验。
5. **到期前续签。** 免费开发签名按七天管理；以设备实际显示的剩余期限为准，不依赖后台自动刷新。到期前打开 AltServer，连接设备，在 My Apps 逐项刷新或选择 Refresh All，同时检查 AltStore Classic 自身和目标 App；核查刷新后的期限，并重新打开目标 App。
6. **已过期。** 若 Classic 仍可用，恢复与 AltServer 的连接后刷新目标 App；若 Classic 本身也打不开，先经 AltServer 恢复安装 Classic，再刷新或重新导入父线校验过的同一候选。不要为排障先卸载或清数据；有覆盖或丢失本地数据风险就停，由本人决定。保留失败和恢复两条记录。
7. **计时与失败。** 签名有效期不是会员有效期；签名过期不暂停、重置或补偿会员计时，权益按既有合同核对。遇到设备未识别、信任失败、服务不可达、系统不兼容、签名额度受限、导入或首次启动失败时，记失败步骤、时间、版本及脱敏错误原文；不绕过平台限制，不把排障建议记作复测通过。

逐步验收使用同目录 ALTSTORE-DEVICE-PROTOCOL.md；本次真机识别、签名、安装、启动及七天续签全部 NOT_RUN。

官方参考：[macOS 安装](https://faq.altstore.io/altstore-classic/how-to-install-altstore-macos) · [Windows 安装](https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows) · [AltStore Classic 使用和七天有效期](https://faq.altstore.io/altstore-classic/your-altstore)。以设备实际可见状态和正式平台提示为准。
