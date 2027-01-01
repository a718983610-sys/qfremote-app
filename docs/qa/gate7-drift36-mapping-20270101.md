# 第七门正本36项逐号对应表（2027-01-01收口）

正式仍0/8、不自签，未合main、未部署，不重扫311。控机未用（内置/桥均未用）。无注入样本。

## 正本认定与差集批准记录
- 判据原件：提交9d8e2c88 `docs/qa/qfr-3-ordinary-release-eight.zh-Hans.md` 第7项「正本漂移36项…须取得36项正本清单」；判据本身未附36条逐项名单。
- 本表36项正本 = 回收提交42cfe482「Recover live ext modules referenced by drift files (36 files)」的36个文件，逐件与`drift36-list.txt`集合差集为空（36=36，交集36）。
- 差集核对（防认错另一套36）：5f16ff3f标题含「36 items」但实际只改20个文件，与42cfe482的36件交集0件、差集56件，两套不是同一清单；本表不采用5f16ff3f标题数。fce967ef为10件回收，亦非36正本。
- 批准记录：漂移回收经站长2026-12-31 09:42批准、回收提交f0a7fa3a已入main（父线记录）；42cfe482提交信息载明36件与东京/opt/qfremote-ext逐字节一致、密钥扫描干净。未找到独立的「36项批准清单」原件——如噜噜所指批准清单另有出处，须提供原件位置，本表以42cfe482提交本身为正本登记，不冒充已签认。
- friends.html不在36项内，未覆盖；批准切换前维持2.4.4。回滚：revert本表提交即可，现网未动。

## 四份原件
| 原件 | 字节 | SHA-256 |
|---|---:|---|
| drift36-list.txt | 1495 | 401c2e0846c61f161f2f68a14070e3db075e6da1446b162fdf6209d3a596583a |
| drift36-verify.txt | 4051 | 4ac7a775c73bab0f143f16a99e7a9fb6a0f4edbe51ed72ae3fdce01c9f23e670 |
| drift-check-main-verbose.txt | 31974 | 140d997c50a541fb3f59adafae4a40161217dd2ff30209b1de443f41e0f4d1cb |
| drift-check-raw.txt（旧脚本21/331误报，21件为仓库专用文件，不含36项） | 3231 | 60f0f32c59efe8ee016556c3fa3adcf7fe39c18337c9b330709b16a28ef265b2 |

## 逐号对应（认可基线42cfe482 / 现网值verify / 目标=仓库与现网一致 / 验证verbose同SHA / 回滚revert）
| 号 | 路径 | list行 | verify行/状态/现网SHA前缀 | verbose行/状态 | 在42cfe482 |
|---|---|---|---|---|---|
| G7-01 | `server/ext/account-selfservice-core.js` | L1 | L1 OK `ec4aff748875…` | L1 OK SHA一致=True | 是 |
| G7-02 | `server/ext/account-selfservice-page.js` | L2 | L2 OK `9f0ed4b2351e…` | L2 OK SHA一致=True | 是 |
| G7-03 | `server/ext/idr-core.js` | L3 | L3 OK `cadf04b2471e…` | L16 OK SHA一致=True | 是 |
| G7-04 | `server/ext/instant-review.js` | L4 | L4 OK `7b46ab0c77e2…` | L17 OK SHA一致=True | 是 |
| G7-05 | `server/ext/lea/forbidden-keys.js` | L5 | L5 OK `d311945c64c7…` | L19 OK SHA一致=True | 是 |
| G7-06 | `server/ext/lea/mfa-core.js` | L6 | L6 OK `44b5bec5d055…` | L23 OK SHA一致=True | 是 |
| G7-07 | `server/ext/permission-settings.js` | L7 | L7 OK `44944a0917b9…` | L37 OK SHA一致=True | 是 |
| G7-08 | `server/ext/points-welfare-settlement.js` | L8 | L8 OK `7cc2e849f5b4…` | L39 OK SHA一致=True | 是 |
| G7-09 | `server/ext/product-session-path.js` | L9 | L9 OK `23e29bcca0b7…` | L40 OK SHA一致=True | 是 |
| G7-10 | `server/ext/product-session/ai-guide.cjs` | L10 | L10 OK `2171ecb7ac97…` | L41 OK SHA一致=True | 是 |
| G7-11 | `server/ext/product-session/api-key-desk.cjs` | L11 | L11 OK `a95efe10c981…` | L42 OK SHA一致=True | 是 |
| G7-12 | `server/ext/product-session/authority-boundary.cjs` | L12 | L12 OK `59c45864f3f9…` | L43 OK SHA一致=True | 是 |
| G7-13 | `server/ext/product-session/fast-lane-gate.js` | L13 | L13 OK `c23f26801c04…` | L44 OK SHA一致=True | 是 |
| G7-14 | `server/ext/product-session/gateway.cjs` | L14 | L14 OK `a969243a418c…` | L45 OK SHA一致=True | 是 |
| G7-15 | `server/ext/product-session/host-control-consent.cjs` | L15 | L15 OK `d827912be34c…` | L46 OK SHA一致=True | 是 |
| G7-16 | `server/ext/product-session/license-snapshot.cjs` | L16 | L16 OK `62a6bf803fdf…` | L47 OK SHA一致=True | 是 |
| G7-17 | `server/ext/product-session/local-authority-store.cjs` | L17 | L17 OK `4c99c79d6bfe…` | L48 OK SHA一致=True | 是 |
| G7-18 | `server/ext/product-session/local-authority-wire.cjs` | L18 | L18 OK `c585e0c5904f…` | L49 OK SHA一致=True | 是 |
| G7-19 | `server/ext/product-session/local-authority.cjs` | L19 | L19 OK `fd430de77be0…` | L50 OK SHA一致=True | 是 |
| G7-20 | `server/ext/product-session/native-authority-assembly.cjs` | L20 | L20 OK `570adff6bc3c…` | L51 OK SHA一致=True | 是 |
| G7-21 | `server/ext/product-session/native-gateway.cjs` | L21 | L21 OK `d778b6eab2ee…` | L52 OK SHA一致=True | 是 |
| G7-22 | `server/ext/product-session/native-login-issuer.cjs` | L22 | L22 OK `cccadd4b75aa…` | L53 OK SHA一致=True | 是 |
| G7-23 | `server/ext/product-session/native-prod-assembly.cjs` | L23 | L23 OK `97013b56da94…` | L54 OK SHA一致=True | 是 |
| G7-24 | `server/ext/product-session/native-replay-guard.cjs` | L24 | L24 OK `fd75e1155159…` | L55 OK SHA一致=True | 是 |
| G7-25 | `server/ext/product-session/native-wire.cjs` | L25 | L25 OK `999d1327b843…` | L56 OK SHA一致=True | 是 |
| G7-26 | `server/ext/product-session/readonly-worker.cjs` | L26 | L26 OK `b63dafae5415…` | L57 OK SHA一致=True | 是 |
| G7-27 | `server/ext/product-session/session-admission.cjs` | L27 | L27 OK `fdd47d4bc227…` | L58 OK SHA一致=True | 是 |
| G7-28 | `server/ext/product-session/signed-authority-ports.cjs` | L28 | L28 OK `b35bb942e1f3…` | L59 OK SHA一致=True | 是 |
| G7-29 | `server/ext/product-session/view-continuity.cjs` | L29 | L29 OK `db99fe66d90b…` | L60 OK SHA一致=True | 是 |
| G7-30 | `server/ext/product-session/web-keepalive-policy.cjs` | L30 | L30 OK `cc8edcfafa51…` | L61 OK SHA一致=True | 是 |
| G7-31 | `server/ext/qf-diagnostics.js` | L31 | L31 OK `f9e4d0d35329…` | L66 OK SHA一致=True | 是 |
| G7-32 | `server/ext/quality-core.js` | L32 | L32 OK `acab139e0a4e…` | L68 OK SHA一致=True | 是 |
| G7-33 | `server/ext/recording-core.js` | L33 | L33 OK `a119861ba052…` | L69 OK SHA一致=True | 是 |
| G7-34 | `server/ext/relay-core.js` | L34 | L34 OK `7e9e56281654…` | L70 OK SHA一致=True | 是 |
| G7-35 | `server/ext/test-permission-settings.js` | L35 | L35 OK `91aa5c367e10…` | L75 OK SHA一致=True | 是 |
| G7-36 | `server/ext/transfer-core.js` | L36 | L36 OK `f753cddc9b10…` | L78 OK SHA一致=True | 是 |

## 结论
36/36在list、verify、verbose三件原件中逐号对应且SHA一致，verify全OK、缺失0；raw旧脚本不含36项（其21件差集为.gitignore+tests仓库专用文件，main脚本已豁免）。独立签认待噜噜，正式第七门仍HOLD。
