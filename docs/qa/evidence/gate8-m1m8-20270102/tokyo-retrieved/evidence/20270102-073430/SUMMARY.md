# gate8 isolated full-chain run 20270102-073430
- host: ip-172-26-1-245  server: 127.0.0.1:19443 (UDP/QUIC)  account: acct-1  device: dev-1
- mock agent: capture/input/clipboard are mock-only, file native (see agent capabilities log)

| step | result | detail |
|---|---|---|
| preflight-token | EXPIRED | expires_at=1798788926 now=1798875270 |
| reissue-token | PASS | new token file token-gate8-202701020734.txt (0600, stays on host) |
| list-devices | PASS | attempt=1 dev-1 online |
| connect-frames | PASS | frames=30 |
| input | PASS | see input-events.stdout for receipts (mock input) |
| file-put-get | PASS | 1MiB sha256 match 89ad1f32e57a9ef2a5af3f34df40f819124b377441f087ca8705fa3175d58791 |
| clipboard | PASS | set/get roundtrip match (mock clipboard) |
| reconnect | PASS | agent untouched, back online in 37675ms |

## zero-8443 (isolated processes only)
- ss pid-scoped samples: rows with :8443 = 0, rows with :19443 = 184
- controller strace dial counts: 8443 = 0, 19443 = 341
- production 8443 listener/connections exist machine-wide and are out of scope;
  criterion is isolated pids never dial it (ss sampler + strace above).
| zero-8443 | PASS | ss_8443=0 strace_8443=0 strace_19443=341 |
