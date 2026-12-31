# 服务端依赖和本地预检

在仓库根目录执行下面的命令。回归使用 Node 22 或 24 和 npm。首次安装需要访问 npm 源。默认无需启动正式服务或连接现网。

```sh
unset NODE_PATH
for service in ext friends loginshim register
do
  npm ci --prefix "server/$service" --ignore-scripts --no-fund --no-audit
done
npm run test:presence --prefix server/ext
node --no-global-search-paths server/friends/test-lock-bridge.js
```

四个服务各自锁定直接使用的 ws。单独打包时携带该目录的 package.json 和 package-lock.json，在干净的构建目录中安装依赖。已有服务器的 MeshCentral ws 路径保留为兼容选项。独立的朋友聊天服务继续按 server/friends/chat 下的锁文件安装。正式环境仍需配置真实上游、持久化数据、证书和签名材料。

## 检查范围

* 导入扩展服务时，隔离测试先使用临时数据、空测试账本和即时生成的测试签名材料。QFEXT_NO_LISTEN=1 禁用监听和后台定时作业。该选项本身不会替换数据路径，切勿拿生产目录跑测试。
* 本地 HTTP 与 WebSocket 测试使用回环地址和系统随机端口。验证登录、取节点共用 8 秒总时限，已校验的连接可以直接取数。上游无响应时保留客户端登录，返回未知或超时。服务明确拒绝时按实际身份错误处理。
* 使用相同会话并发查询只发出一次节点请求。观察者、会话和撤销状态必须匹配。离线测试不覆盖真实电脑、外网线路和部署配置。

扩展服务还可以独立运行 `node --no-global-search-paths server/ext/lea/test/test-d2-server-visibility.js`，覆盖同账号多登录、跨账号隔离、共享设备去重和上游中断。
