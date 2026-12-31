/* 自动生成：lea/gen_whitelist.py。不要手改；脚本改动后重新生成＋重新编译服务。
 * 清单（DESIGN §5.2，待站长确认完整清单 §14 #5）：
 *   脚本白名单：空（退役脚本已移除，script.run 一律拒绝）。
 *   app.open 白名单（H16）：QFUserHelper.exe 一个（名＋SHA-256 双重判定）。
 * 任一文件重编／改动后必须重新生成＋重新编译服务，否则 hash 对不上、服务拒绝执行。
 * USH 重编后须同步重刷 windows/install-lea.ps1 的载荷哈希（--update-installer）。
 */
#ifndef QFRLEA_WHITELIST_H
#define QFRLEA_WHITELIST_H

#define W_USH_EXE_SHA256 "334abe542eda70a23f1c5ab05ca5a5f6c03250fec469a6e2d9347899f24f5d41"

#endif
