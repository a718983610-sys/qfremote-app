# gate8 isolated full-chain run 20270102-072909
- host: ip-172-26-1-245  server: 127.0.0.1:19443 (UDP/QUIC)  account: acct-1  device: dev-1
- mock agent: capture/input/clipboard are mock-only, file native (see agent capabilities log)

| step | result | detail |
|---|---|---|
| preflight-token | EXPIRED | expires_at=1798788926 now=1798874949 |
| reissue-token | PASS | new token file token-gate8-202701020729.txt (0600, stays on host) |
| list-devices | PASS | attempt=1 dev-1 online |
| connect-frames | PASS | frames=30 |
| input | FAIL | rc=1 |
| file-put-get | PASS | 1MiB sha256 match 46aa6d06c89e2a54a23f5ec40228c795a52caf279e219e5980acd0f9454c3957 |
| clipboard | PASS | set/get roundtrip match (mock clipboard) |
| reconnect | FAIL | reconnected_ms=timeout agent_pid=1565250 |

## zero-8443 (isolated processes only)
- ss pid-scoped samples: rows with :8443 = 0, rows with :19443 = 291
- controller strace dial counts: 8443 = 0, 19443 = 304
- production 8443 listener/connections exist machine-wide and are out of scope;
  criterion is isolated pids never dial it (ss sampler + strace above).
| zero-8443 | PASS | ss_8443=0 strace_8443=0 strace_19443=304 |
