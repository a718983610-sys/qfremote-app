# Windows payload｜两类清单的职责
Windows 项目当前的内部 file-manifest.txt 继续由原工具生成/自检，不改变用途。它可以发现制作清单之后发生的损坏；若在制作时漏放一件，再生成清单，内部自检本来就发现不了。补充的 check_approved_payload.py 是**独立的、只读、离线**比对器。它不建包，不签字，不访问 GitHub，不执行受检目录中的任何文件。Linux/POSIX（支持 O_NOFOLLOW、dir_fd），Python 3.9+、带完整对象的本地 Git SHA-1 仓库。

## 准备与信任边界
1. 有权且独立的受理方在候选制作之外，给出同版预期文件的完整物料清单及验收记录。所有相对路径（含内部 file-manifest.txt 若该文件应随包）、每件字节数和 SHA-256 都写在**外置**物料清单内；不从本次受检目录生成这份清单。没有真实独立的已验收原件，状态是缺证，不是 PASS。
2. 收件者须先从**不同于候选及其制作者的可信渠道**核验验收方、授权及记录（按既有签署/登记流程），取得固定 40 位 commit 和验收记录原字节的 SHA-256。命令参数中的固定值不得来自候选同包附送的值。本工具没有身份认证功能，不能给自签或自行填写的 JSON 建立信任。
3. 验收记录和物料清单必须是不同的普通文件，在待验目录、候选 Git 工作树及其元数据以外；不能是符号或硬链接。对可变目录不能据此作跨时刻保证。正式核验用冻结的只读目录/快照，校验最终归档另绑大小、SHA 与构建出处。
4. manifest 的 schema 是 qfr.payload-files.v1，字段严格为 schema、commit、tree、files。files 为非空数组，每项只有 path（规范 NFC、Windows 合法、相对 POSIX 路径）、bytes（非负整数）、sha256（小写 64 位）。大/小写别名、未列空目录和输入重复一律拒绝。按当前包合同仅支持普通文件，不跟随链接、设备或特殊文件。
5. receipt 的 schema 是 qfr.payload-review.v1，字段严格为 schema、repository、decision、review_id、commit、tree、manifest_sha256。repository 固定为 a718983610-sys/qfremote-app；decision=ACCEPTED_BOM；review_id 是该审核自身的非秘密编号。commit/tree 必须与本地冻结 Git 对象完全一致；tree 一样但 commit 不一样也拒绝。manifest_sha256 约束外置物料清单的**原字节**，更改空白也要重新认证。不得用样例审批生产，本仓不附生产审批。
6. 在上述独立来源真实可核时执行，不自动生成或下载任何输入：

    python3 windows/tools/check_approved_payload.py --repo /path/to/frozen-repo --commit <independently-pinned-commit> --payload /path/to/read-only-windows-payload --receipt /trusted/review.json --receipt-sha256 <independently-pinned-receipt-sha256> --manifest /trusted/materials.json

退出 0／MATCH_PINNED_BOM **只**表示内容与给定清单完全匹配。退出 1／REJECT 表示证据/结构/字节不符或读取失败；参数用法错误退出 2。配套正反例命令：python3 windows/tools/test_check_approved_payload.py。测试只临时生成文本和空 Git 树；不测试真实 QFRemote 产品、真实验签、上线或高权限服务，不表明历史/实际包验收。旧 gen_file_manifest.py 的检查仍独立保留，不能用任一检查替代打包画像、签名、真机安装及放行门。
