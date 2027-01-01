#!/bin/sh
# QFSysHelper 交叉编译（Linux → Windows x64）：
#   1) 生成 whitelist.h（脚本类 hash）；
#   2) 编译服务本体 QFSysHelper.exe；
#   3) 生成 whitelist.json（含 exe hash，随包下发）。
# 依赖：x86_64-w64-mingw32-gcc（apt install gcc-mingw-w64-x86-64）。
set -e
cd "$(dirname "$0")"
# B2 核定可复现构建：固定时间戳/路径映射/无 build-id，同源码同工具链
# 重编哈希必须一致（B2 清单钉的就是这个哈希，漂移即 CI 红）。
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1767225600}"
export ZERO_AR_DATE=1
QFR_REPRO_CFLAGS="-ffile-prefix-map=$PWD=. -Wdate-time"
QFR_REPRO_LDFLAGS="-Wl,--no-insert-timestamp -Wl,--build-id=none"
python3 gen_whitelist.py --header-only
# -Werror：R-C3 回归门（void 函数 return 1 须编译失败）；只加已验证的两处构建命令，不全仓铺开。
x86_64-w64-mingw32-gcc -O2 $QFR_REPRO_CFLAGS $QFR_REPRO_LDFLAGS -Wall -Werror -o QFSysHelper.exe QFSysHelper.c protocol.c -lbcrypt -ladvapi32
python3 gen_whitelist.py --json-only
ls -l QFSysHelper.exe whitelist.h whitelist.json
