# 官网快照与文案 2026-12-31

分支 `candidate/website-snapshot-20261231`，从 `f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa` 拉出。
没有合并 main，没有部署，没有动东京现网，没有删现网文件，没有改 `license-core.js`，没有改下载包和 `release.json`。
正式验收仍是 **0/8**。

## 1. 现网快照入仓

跳过。本环境没有 `night-20261230/website-next/candidate/`。磁盘和已取到的 Git 对象里都没有这 74 件原件，也没有配套的现网 `SHA256SUMS`。

没有把 `candidate/integrate-20261230` 的 `website/live-snapshot-20261228/` 抄进 `website/live-snapshot-20261230/`。那份公开 `product.json` 的 SHA-256 碰巧与现网相同，是 `82e0127e99a431e853a195137bfd0f9f17037f2362a647e81ed5059f51cc809f`，但不能因此把 12-28 整树当成 12-30 的现网真源。

因此没有 `SHA256SUMS` 可复核。没有自造一份。

## 2. 16 件残留

清单在 `ops/website-residue-cleanup-20261231.md`。16 件都在，公开 URL 都是 HTTP 200。已下载页面的 `href` / `src` 命中都是 0。原始输出在 `ops/website-snapshot-20261231/residue-grep.txt`。没有删除。zip、py、bak 没有进仓库。

## 3. MB / MiB

公开下载页已经写着 `51.7 MiB` 和 `116.5 MiB`，字节数是 `54,260,943` 和 `122,133,944`。公开 `product.json` 的 `sizeText` 仍是 `MB`。按 1024 进制，`54260943` 字节是 51.7 MiB，`122133944` 字节是 116.5 MiB。

分支里只改了这两处单位，文件在 `website/unit-label-20261231/product.json`。这不是现网快照，也不是部署源。说明在同目录 `README.md`。

- 公开原文件 SHA-256：`82e0127e99a431e853a195137bfd0f9f17037f2362a647e81ed5059f51cc809f`
- 分支文件 SHA-256：`1270bcba2273f5a4c8d3cf096855d29883709feeaf229f306c329078afbcedbe`
- JSON 解析通过
- Android SHA-256 仍是 `6fe31de2109eeb166347108a70b5306df0a0a409a28e7cb52a381906cd31f651`
- Windows SHA-256 仍是 `e1a55075e50edcd8a3dda38fe409c15f0390527fe5a8989ea667907378cb1229`
- 字节数没改，版本仍是 2.4.4
- 下载页的 SHA-256、字节数、实际可下载版本、Apple「敬请期待」都没改
- 全站公开页和分支文件的 MB/MiB 原始输出在 `ops/website-snapshot-20261231/mb-mib-grep.txt`
- 密钥扫描命中 0

## 回滚

```
git checkout f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa
```

或对本提交 `git revert`。现网不需要回滚，因为没有部署。
