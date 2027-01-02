# gate8 isolated full-chain run 20270102-072747
- host: ip-172-26-1-245  server: 127.0.0.1:19443 (UDP/QUIC)  account: acct-1  device: dev-1
- mock agent: capture/input/clipboard are mock-only, file native (see agent capabilities log)

| step | result | detail |
|---|---|---|
| preflight-token | EXPIRED | expires_at=1798788926 now=1798874867 |
| reissue-token | PASS | new token file token-gate8-202701020727.txt (0600, stays on host) |
| list-devices | PASS | attempt=1 dev-1 online |
| connect-frames | FAIL | rc=1 frames=0/30 (mock capture, diff-rle) |
| input | FAIL | rc=1 |
| file-put-get | FAIL | put_rc=1 get_rc=1 put_sha=911078a3cddec4ec5aef35ab05a6485347428487baec078ca22ef3ffa1f5ec80 get_sha=none |
| clipboard | FAIL | set_rc=1 get_rc=1 (mock clipboard) |
| reconnect | PASS | agent untouched, back online in 523ms |

## zero-8443 (isolated processes only)
- ss pid-scoped samples: rows with :8443 = 0, rows with :19443 = 58
- controller strace dial counts: 8443 = 0, 19443 = 112
- production 8443 listener/connections exist machine-wide and are out of scope;
  criterion is isolated pids never dial it (ss sampler + strace above).
| zero-8443 | PASS | ss_8443=0 strace_8443=0 strace_19443=112 |
