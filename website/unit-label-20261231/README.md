# 单位标注，不是现网快照

这个目录不是 `website/live-snapshot-20261230/`，也不是部署源。

父线本地的 `night-20261230/website-next/candidate/`（74 件，与东京 `/srv/qfremote-website/` 71/71 哈希一致）在这台环境里不存在。没有把 `candidate/integrate-20261230` 的 `website/live-snapshot-20261228/` 拿来冒充现网。

这里只有一份公开的 `https://qfremote.top/product.json`。相对公开文件，只改了两处 `sizeText`：

- `51.7 MB` → `51.7 MiB`
- `116.5 MB` → `116.5 MiB`

Android `54260943` 字节、Windows `122133944` 字节、两份 SHA-256、版本 `2.4.4`、下载地址都没有改。数值按 1024 进制是 51.7 MiB 和 116.5 MiB。下载页正文里的 SHA-256、字节数和「敬请期待」没有放进这个目录，也就没有改。

不要用这个文件覆盖东京现网。
