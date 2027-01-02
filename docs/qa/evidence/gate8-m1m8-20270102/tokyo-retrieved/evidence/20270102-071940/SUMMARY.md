# gate8 isolated full-chain run 20270102-071940
- host: ip-172-26-1-245  server: 127.0.0.1:19443 (UDP/QUIC)  account: acct-1  device: dev-1
- mock agent: capture/input/clipboard are mock-only, file native (see agent capabilities log)

| step | result | detail |
|---|---|---|
| preflight-token | EXPIRED | expires_at=1798788926 now=1798874380 |
| reissue-token | PASS | new token file token-gate8-202701020719.txt (0600, stays on host) |
| list-devices | PASS | attempt=1 dev-1 online |
| connect-frames | PASS | frames=30 |
| input | FAIL | rc=2 |
| file-put-get | FAIL | put_rc=1 get_rc=1 put_sha=4c896b398ed9218cb43bdb3bb1981eb885f5879b2b7828f7d02b621629b37152 get_sha=none |
| clipboard | FAIL | set_rc=1 get_rc=1 (mock clipboard) |
