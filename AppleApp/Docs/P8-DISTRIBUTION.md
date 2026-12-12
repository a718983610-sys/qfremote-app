# P8｜无签名 IPA 与官网回填
Mac CI 用 iPhoneOS SDK 归档并从未签名的 xcarchive 组装 Payload ZIP .ipa，不调用签名 export，不注入证书、provision、Apple 账户或 secret。结构核对要求单一顶层 App、可定位可执行文件与 Info.plist、iPhoneOS 平台、两个设备家族、原始版本/构建号/系统下限以及 IPA 实际字节与 SHA-256。结构一致不等于 AltStore 识别或真机可装，均写 NOT_RUN。

P46 原输入原样保留在 Distribution/P46-input。真实 CI 设备包存在时运行两个实测命令，生成新的候选 HTML 与 JSON，不覆写旧原件、不部署。发布文字、安装相容性、数据保留与历史缺核验，继续保留未提供字段；下载依然禁用。三端先发，Apple 另验。

|专区块|当前数据责任|
|---|---|
|apple-version|真实未签名 IPA 的 CFBundleShortVersionString|
|apple-changelog|未提供已审核发布日期/更新记录，不编造|
|apple-size|实际 IPA 文件字节；P46 展示取舍入|
|apple-sha|实际 IPA SHA-256|
|apple-requirements|IPA 的 MinimumOSVersion；不采用 Swift 版本|
|apple-devices|设计 iPhone/iPad 与实际 UIDeviceFamily 双查|
|apple-install|P46 定稿步骤，真实安装兼容性未核验|
|apple-renew|P46 定稿与 P0 续签指引，真实续签未测|
|apple-troubleshooting|P46 原固定正文，实际数据保留未证|
|apple-history|无已发布历史，继续留位|
|apple-security|P46 原固定正文，保留下载 disabled；不改变授权|
