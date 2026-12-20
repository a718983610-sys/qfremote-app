# Windows 安装包只读画像核查

登记号：QFR-300-CODEX-WINPKG-CHECK-20261212-001。

本目录是独立验收工具，不参与产品启动、构建、签名、部署或发布。Python
实现仅使用标准库；完整包内检查另外需要可信的 `7zz` 或 `7z`。不依赖
makensis、pefile、Node.js，也不以构建机的 makensis 版本代替产物证据。

## 使用

在仓库根目录执行（Python 3.9 或更新版本）：

```sh
python tools/win-package-check/check_win_package.py /path/to/candidate.exe
python tools/win-package-check/check_win_package.py /path/to/candidate.exe --json
python tools/win-package-check/check_win_package.py /path/to/candidate.exe --json --out new-report.json
python tools/win-package-check/check_win_package.py /path/to/candidate.exe --seven-zip /trusted/path/to/7zz
```

Windows 同样可使用 `py -3` 和可信的 `7z.exe` 绝对路径。工具不自动下载或
安装依赖。优先在 PATH 查找 `7zz`，其次 `7z`；`--seven-zip` 可显式指定。
本次已实际测试外部工具 7-Zip 25.01 Linux x64。其他版本须能输出 UTF-8
`l -slt` 的 `Type`、`SubType`、`Method`、`Solid`、`Block` 等技术属性，
并支持精确成员的 `x -so -spd -ssc`。信息不足时不会默认通过。

`--out` 使用与标准输出相同的格式和同一份结果。默认是人类可读文本；
`--json` 切换为 JSON。输出文件必须不存在，既有文件、硬链接、符号链接
均拒绝覆盖，包括候选包自身。输出父目录须已存在。参数错误退出 2。

| 总结论 | 退出码 | 合成规则 |
| --- | ---: | --- |
| PASS | 0 | 所有实际检查项都是 PASS |
| FAIL | 1 | 至少一项 FAIL，即使另有 NOT_VERIFIED |
| NOT_VERIFIED | 2 | 没有 FAIL，但至少一项无法核实 |

不存在文件／非安装包会明确报告 FAIL 并非零退出。缺少 7-Zip、未知技术
属性、超时、读取不完整、资源限制等均给出原因并标 NOT_VERIFIED；已经
查明的 x86、BCJ2 等错误仍保留 FAIL 优先级，不会被缺工具或其他未知覆盖。
命令行用法错误与输出路径拒绝属于运行错误（非零），不能当作画像通过。

## 定版基准与检查 ID

| ID | 检查 | 写死的画像／判定依据 |
| --- | --- | --- |
| P01 | 文件存在及身份、核查前后不变 | 普通可读文件；记录实际 bytes、SHA-256；核查后复核文件身份、size、mtime、SHA-256 |
| P02 | 每层安装器 PE 架构 | 验 DOS/PE、COFF、可选头、节区边界；Machine=0x8664、PE32+=0x020b，非 DLL |
| P03 | NSIS amd64-unicode 产物特征 | PE overlay 中有边界合理的 NSIS firstheader（DEADBEEF + NullsoftInst）；7-Zip Type=Nsis、SubType 明确为 NSIS Unicode；每层均为 AMD64 PE32+ |
| P04 | 全部暴露 DLL／插件、nsis7z | 枚举每层 NSIS 中全部 DLL（不仅按名字找 nsis7z）；逐件记录路径、bytes、SHA-256、PE 架构；每个 DLL 须 AMD64 PE32+ 且带 DLL 标志；至少有一个 nsis7z.dll，每个实例必须恰为 543232 B |
| P05 | app.7z、压缩画像、完整性 | 整个被核查安装链恰有一个 app.7z；7z 格式；Solid=-；非空文件 Block 不共享；档案级及每个非空成员均为精确 BCJ + LZMA2；字典实际值恰为 2^20=1048576 B；另做 7-Zip t |
| P06 | 汇总 | 从所有检查计算；任何 FAIL 优先；无 FAIL 但有未知则 NOT_VERIFIED；只在全 PASS 时退出 0 |

`P02.layer0`、`P03.layer0.inner` 等是同一检查在各安装层的实例。
`P04.*.dllN`、`P05.*.chainN` 分别对应逐插件、逐压缩链。JSON 中每项都有
`id/name/expected/observed/status/evidence`，顶层提供 `overall/exit_code/counts`、
`plugins`、`payloads`、输入路径及画像表。`summary` 是 P06 汇总的同构证据，
由前述检查计算，不作为额外的自我通过检查。人类文本来自同一份数据。

32 位安装器、任何 x86 插件、固实、BCJ2、错误压缩方法以及大于 1 MiB
的字典均会 FAIL。基准是实际字典恰等于 1 MiB，因此更小字典也不能冒充
此定版画像。注意 7-Zip 对非常小的输入可能缩小实际编码字典；构建参数
写了 1m 并不自动等于产物是 1m，应以产物技术属性为准。

BCJ 采用完整 token 判定，`BCJ2` 不会因包含字符串 `BCJ` 而通过。
字典 `LZMA2:20` 解释为 2^20；`LZMA2:1m` 等显式单位也可解析。
未知 codec／缺字典／缺块编号都是 NOT_VERIFIED，不做宽松猜测。

## 两段式安装器与只读边界

仓库 `windows/installer-outer.nsi` 的外层不含 app.7z，而是嵌入
`$PLUGINSDIR/QFRSetupAdmin.exe`；内层才持有 app.7z 和解压插件。本工具
支持直接内层及该两段式形式，递归检查所有名为 QFRSetupAdmin.exe 的
内层，即使外层有一个貌似正确的 app.7z 也不会跳过内层。最多核查
3 层，达到深度限制会标 NOT_VERIFIED。其他封装形式未实现自动猜测。

处理流程：

1. 原候选只以 rb 打开并计算指纹；在 `TemporaryDirectory` 中取得稳定副本。
2. 只执行用户可信的 7-Zip `l`、`x -so`、`t`；命令参数列表不经过 shell。
3. `x -so` 只把指定成员流写到工具生成的临时文件名。压缩包提供的路径
   永不作为磁盘落点；禁用成员通配符，拒绝目录穿越、绝对路径、链接和
   Windows 大小写重名等不明确清单。任何候选 exe／DLL 都不会运行或加载。
4. 包含超时与大小上限。默认每次 7-Zip 调用 120 秒（`--timeout`，最大
   3600），候选临时副本上限与累计成员流上限分别为 1 GiB
   （`--max-extracted-bytes`）；列表和诊断各限 8 MiB。达到限制会说明原因，
   不会跳过后给 PASS。资源不够时调整显式参数后重新核查。
5. 正常结束、检查失败和异常返回均清理临时目录；报告只写用户明确给定
   的新路径。操作系统强制终止或断电不能保证应用清理逻辑得到运行。

## 证据范围与限制

- P03 是“产物特征与 amd64-unicode 一致”的核查，不证明历史编译命令、
  编译器来源或构建机的版本。未知／缺失 Unicode subtype 为 NOT_VERIFIED；
  不用单独的 UTF-16 字符串或文件扩展名证明目标。
- 插件的静态目标画像按“Unicode NSIS 安装链 + AMD64 DLL”关联检查。
  PE Machine 不能独立证明每个插件的 NSIS Unicode ABI 行为，字节数也
  不能证明唯一构建身份。本工具如实给出实际 SHA-256，供批准的实物指纹
  对照；任务书未提供插件哈希，所以没有把另外一个未经本包确认的哈希
  偷换成新的强制画像。运行兼容性保留给人工真机验收。
- 仅核查 7-Zip 的 NSIS handler 暴露的完整 DLL 表，不解析 NSIS 字节码来
  证明运行时是否另行下载／生成／选择其他插件。特殊、加密、非标准封装
  或不支持的 reader 能力可能只能 NOT_VERIFIED；不读取口令来解密。
- PASS 表示上述可见静态画像全部符合，不等于 Authenticode 验签通过、
  版本／发布清单一致、运行安全或安装成功。**现代 7-Zip t 成功不能证明
  老 nsis7z.dll 真正能解**；还必须按 CHECKLIST 完成真机、跨账号 UAC、回滚。
- 本包没有 2.3.0／2.3.1 安装包实物，没有对历史或正式 QFRemote 安装器
  做端到端 PASS 验证。历史“与装通的 2.3.0 一致”只引用仓内画像记录。

## 候选输入与提交的对应关系

`check_qfcore_source_inputs.py --revision <完整提交号>` 仅在仓库根目录的
HEAD 与该提交一致、三个候选输入没有未提交变更（也不是未跟踪或被忽略的
文件）时才带提交号出具证据。传错提交或无法核实会明确阻塞；不传
`--revision` 只做未署版本的本地盘点。即便三个输入通过预检，仍不代表
安装器存在、真实安装成功或可以发布。

## 自测

一条命令运行全部测试（临时样本会自动清理，不提交二进制）：

```sh
python -m unittest discover -s tools/win-package-check/tests -v
```

如果 7-Zip 不在 PATH，可让真实 codec 测试使用显式可信路径：

```sh
QFR_TEST_7Z=/trusted/path/to/7zz python -m unittest discover -s tools/win-package-check/tests -v
```

PowerShell 对应先设 `$env:QFR_TEST_7Z='C:\trusted\7z.exe'`，再运行同一
unittest 命令。缺少真实 7-Zip 时，其 codec 集成测试会明确显示
`skipped (NOT_VERIFIED: ...)`，不能将此解释为这些项目已经实测。

测试分三层：

- **合成 NSIS reader 契约测试**：临时生成 PE 头、543232 B 插件、NSIS
  firstheader 和压缩链元数据，内存测试 double 模拟外部 reader 的成员
  清单／流。正确画像总 PASS；x86、固实、BCJ2、字典、混合成员、嵌套内层、
  缺证据、重复路径等覆盖失败与未知。这个 fixture 故意不是可运行／真实
  NSIS 安装包，生产 CLI 没有 fixture 开关。此层不宣称真实包可被解开。
- **真实 7-Zip codec 测试**：7-Zip 在临时目录生成普通 app.7z 测试数据，
  用真实 l/t/流式解包验证 BCJ+LZMA2+1m、固实、BCJ2、大字典等判定。
  只生成测试档案，不构建安装包、不调用 makensis、不执行测试成员。
- **CLI／文件边界测试**：文件不存在、非安装包、缺工具、JSON/--out 同构、
  拒绝覆盖源文件／硬链接／符号链接、临时目录清理和原始字节不变。

报告保留实际自测输出；真实 Windows 安装器解包、旧插件运行兼容性和
人工三项验收仍需父线带实物补测，不能把合成测试的 PASS 转写为实物 PASS。
