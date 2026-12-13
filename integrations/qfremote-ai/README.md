# QFRemote AI 接入包

给可操作 AI 的接入材料：把 API 说明书与本包丢给 AI，AI 持密钥即可操作绑定设备（API 即权限，吊销即失权）。

- `connect-schema.json` 连接参数结构
- `openapi.yaml` 接口描述（密钥管理/设备状态）
- `mcp.json` MCP 服务器注册描述
- `sdk.js` 最小 Node SDK（无依赖）
- `examples/list-keys.js` 示例
- `tests/sdk.test.mjs` 测试：`node --test tests/`

发布渠道（MCP 注册表/OpenAI 插件目录/Claude 连接器/开发者页）待站长账号操作，未发布。
