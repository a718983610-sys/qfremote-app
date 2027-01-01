# 第三门非模拟宿主见证（2027-01-01）

- 正式仍 0/8，不自签。未合 main、未部署生产。控机未用（内置/桥均未用，仅本机 Xvfb 回环隔离桌面）。无注入样本（injection-samples/ 空）。
- 分支 candidate/gate3-hostwitness-20270101 = gate3-stranger 4d14eb15 合并 gate3-hostreceipt 66ec93e4（同基 e3e4d310，合并无冲突）+ 本见证脚本。
- 站长批准：2027-01-01 14:34 CST 批准检出构建运行两分支合并同包。

## 非模拟真注入
脚本 server/assistbridge/tests/gate3-host-witness.cjs：Xvfb :98 1280x800 真桌面 + xev 事件窗；host-sender 的 injectInput 用 xdotool（XTest）真注入，encoded 读回来自 X 服务器实测（getmouselocation 指针查询 + xev KeyPress/ButtonPress 捕获），非模拟编码器。会话密钥每跑随机、仅内存。

结果（evidence/witness-run.txt，WITNESS PASS，exit 0）：
- 鼠标 click (320,200)：注入前指针 (10,10)，注入后宿主实测 x:320 y:200；xev ButtonPress button 1 synthetic NO；回执 encoded {mouse,click,320,200,button1} 验签 EXECUTED acked。
- 键盘 a：xev KeyPress keycode 38 keysym a synthetic NO；回执 encoded {key,38,a} EXECUTED acked。补上此前键盘无独立宿主效果证据缺口。
- 滚轮 button4：xev ButtonPress button 4；回执 EXECUTED acked。
- 回归 gate3-host-receipt-chain 5/5 过。

## 残余（如实）
- 宿主为 Linux Xvfb 隔离桌面，非 Windows 真机；stock MeshAgent/LEA 仍未装 host-sender 发送端，生产组装 enabled:false 无主密钥供给未动。
- 远控全链（LEA connect/frame）证据在 gate3-stranger 分支同包内，未在本轮重跑。
