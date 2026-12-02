#!/usr/bin/env bash
# §39 SETTLER CLAIM-CONFLICT DEFERRAL SUITE — Gregory's adopted fix
# for the §33 production bug (2026-11-27, pod-money-test): two small
# pushes inside the 30-minute cooldown BOTH passed the verifier and
# the swarm, the settler resolved them out of order, and the second
# push's atomic claim conflict was treated as a TERMINAL rejection
# (its pending record had already been deleted) — it counted only
# after a manual webhook redelivery.
#
# Same local stack as run-swarm-window.sh (fake redis + Hardhat +
# fixture GitHub + server, 20s window, 500ms settler). Proves:
#   A. the §33 scenario end to end: two SMALL pushes (10 lines, no
#      cooldown bypass) ~2s apart both open windows; the first
#      counts at expiry; the second's settlement claim conflicts —
#      and instead of a terminal rejection it is DEFERRED (pending
#      record kept, claimDeferred stamped, NOTHING logged), then
#      counts once the cooldown clears (the suite ages the counted
#      log tail with adjust-log-ts.ts — the claim judges the
#      cooldown against those timestamps), with NO redelivery.
#   B. the horizon: a push deferred past 24h from window open
#      finalises as the recorded claim-conflict rejection (seeded
#      record, live cooldown) — never deferred forever.
#   C. composition with the §36 CI gate: a push whose CI is pending
#      stays pending on CI; when CI flips to pass while a fresh
#      count sits inside the cooldown, the SAME push then defers on
#      the claim; when the cooldown clears it counts, ciStatus
#      "pass" stamped — the two deferrals compose on one record.
# No external calls, no real keys.
set -u
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
LOG="$ROOT/tests/e2e/settler-defer-output.log"
: > "$LOG"
exec > >(tee -a "$LOG") 2>&1

FAILURES=0
check() { # name, haystack, needle
  if printf '%s' "$2" | grep -qF "$3"; then
    echo "PASS: $1"
  else
    echo "FAIL: $1 (missing: $3)"
    FAILURES=$((FAILURES + 1))
  fi
}
check_absent() { # name, haystack, needle-that-must-not-appear
  if printf '%s' "$2" | grep -qF "$3"; then
    echo "FAIL: $1 (unexpectedly present: $3)"
    FAILURES=$((FAILURES + 1))
  else
    echo "PASS: $1"
  fi
}

PIDS=()
kill_port() {
  local pids
  pids="$(ss -ltnp 2>/dev/null | grep ":$1 " | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u)"
  for p in $pids; do kill "$p" 2>/dev/null || true; done
}
cleanup() {
  for pid in "${PIDS[@]:-}"; do [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null || true; done
  kill_port 8545; kill_port 6399; kill_port 3210; kill_port 8977
}
trap cleanup EXIT
kill_port 8545; kill_port 6399; kill_port 3210; kill_port 8977
sleep 1

if [ ! -f /tmp/e2e_github_app_key.pem ]; then
  openssl genrsa -out /tmp/e2e_github_app_key.pem 2048 2>/dev/null
fi
APP_KEY_ESCAPED="$(python3 -c "print(open('/tmp/e2e_github_app_key.pem').read().replace('\n','\\\\n'), end='')")"
export ORACLE_PRIVATE_KEY="0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"

export PORT=3210 HOST=127.0.0.1 NODE_ENV=development
export GITHUB_APP_ID=123456
export GITHUB_APP_PRIVATE_KEY="$APP_KEY_ESCAPED"
export GITHUB_WEBHOOK_SECRET="test-webhook-secret"
export GITHUB_CLIENT_ID="test-client-id"
export GITHUB_CLIENT_SECRET="test-client-secret"
export REDIS_URL="redis://127.0.0.1:6399"
export SESSION_SECRET="test-session-secret"
export BASE_RPC_URL="http://127.0.0.1:8545"
export FRONTEND_URL="http://localhost:5173"
export SERVER_URL="http://127.0.0.1:3210"
export GITHUB_API_BASE_URL="http://127.0.0.1:8977"
export SWARM_REVIEW_WINDOW_SECONDS=20
export SWARM_SETTLE_INTERVAL_MS=500

API="http://127.0.0.1:3210"
REPO="testowner/testrepo"
SHA60="$(python3 -c 'print("60"*20)')"
SHA61="$(python3 -c 'print("61"*20)')"
SHA63="$(python3 -c 'print("63"*20)')"
SHA64="$(python3 -c 'print("64"*20)')"

wait_http() {
  for i in $(seq 1 "$2"); do
    if curl -s -o /dev/null "$1"; then return 0; fi
    sleep 1
  done
  echo "TIMEOUT waiting for $1"; return 1
}
wait_rpc() {
  for i in $(seq 1 30); do
    if curl -s -X POST -H 'content-type: application/json' \
      --data '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' \
      http://127.0.0.1:8545 | grep -q "0x2105"; then return 0; fi
    sleep 1
  done
  echo "TIMEOUT waiting for hardhat node"; return 1
}
status() { curl -s "$API/api/vesting/status?repo=$REPO"; }
push_path() { # sha-prefix -> counted countPath or "none"/"missing"
  python3 - "$1" <<'EOF'
import json, sys, urllib.request
data = json.load(urllib.request.urlopen("http://127.0.0.1:3210/api/vesting/status?repo=testowner/testrepo"))
for e in data.get("recentPushes", []):
    if isinstance(e, dict) and str(e.get("sha", "")).startswith(sys.argv[1]):
        print((e.get("swarm") or {}).get("countPath") or "none")
        sys.exit(0)
print("missing")
EOF
}
wait_push_path() { # sha-prefix, expected-path, tries
  local prefix="$1" want="$2" tries="${3:-60}"
  for i in $(seq 1 "$tries"); do
    if [ "$(push_path "$prefix")" = "$want" ]; then return 0; fi
    sleep 1
  done
  echo "TIMEOUT waiting for push $prefix countPath=$want (got: $(push_path "$prefix"))"
  return 1
}
log_entries() { # sha-prefix -> "total accepted rejected" counts in the push log
  python3 - "$1" <<'EOF'
import json, sys, urllib.request
data = json.load(urllib.request.urlopen("http://127.0.0.1:3210/api/vesting/status?repo=testowner/testrepo"))
total = acc = rej = 0
for e in data.get("recentPushes", []):
    if isinstance(e, dict) and str(e.get("sha", "")).startswith(sys.argv[1]):
        total += 1
        if e.get("accepted") is False: rej += 1
        else: acc += 1
print(f"{total} {acc} {rej}")
EOF
}
wait_count() { # expected verifiedPushCount, tries
  local want="$1" tries="${2:-40}"
  for i in $(seq 1 "$tries"); do
    N="$(status | python3 -c "import json,sys;print(json.load(sys.stdin)['progress']['verifiedPushCount'])" 2>/dev/null)"
    if [ "$N" = "$want" ]; then return 0; fi
    sleep 1
  done
  echo "TIMEOUT waiting for verifiedPushCount=$want (got: $N)"
  return 1
}

echo "=== 1. fake redis ==="
node tests/e2e/fake-redis.js &
PIDS+=($!)
sleep 1

echo "=== 2. hardhat node (chainId 8453) ==="
npx hardhat node --config hardhat.local.config.ts --port 8545 &
PIDS+=($!)
wait_rpc || exit 1
echo "node up"

echo "=== 3. deploy + lock + fund ==="
npx hardhat run --config hardhat.local.config.ts --network localhost tests/e2e/deploy-swarm-window.ts || exit 1
GIT_ESCROW_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['gitEscrow'])")"
SHIP_REWARDS_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['shipRewards'])")"
export GIT_ESCROW_ADDRESS SHIP_REWARDS_ADDRESS
export SHIP_REWARD_PER_MERGE="10000000000000000000" # 10 RWD

echo "=== 4. fixture GitHub API ==="
node tests/e2e/github-fixture.js &
PIDS+=($!)
sleep 1

echo "=== 5. vesting server (20s window, 500ms settler) ==="
npx tsx src/index.ts &
PIDS+=($!)
wait_http "$API/health" 30 || exit 1
echo "server up"

echo "=== 6. seed LEGACY grant (no swarm config) + linked wallets ==="
npx tsx tests/e2e/seed-swarm-window.ts || exit 1

echo "=== A1. two small pushes ~2s apart: both open windows ==="
WH="$(timeout 180 node tests/e2e/send-webhook.mjs swarm60)"; echo "$WH"
check "push #60 pending (window open)" "$WH" '"pending":true'
sleep 2
WH="$(timeout 180 node tests/e2e/send-webhook.mjs swarm61)"; echo "$WH"
check "push #61 pending (window open)" "$WH" '"pending":true'

echo "=== A2. #60 counts at expiry via verifier fallback ==="
if wait_push_path 606060 verifier-fallback 60; then
  echo "PASS: #60 settled via fallback"
else
  echo "FAIL: #60 never settled via fallback"; FAILURES=$((FAILURES + 1))
fi
BAL="$(npx tsx tests/e2e/balances-swarm.ts after-60)"; echo "$BAL"
check "first milestone released (100 PTK)" "$BAL" 'recipient PTK=100'

echo "=== A3. #61's claim conflicts -> DEFERRED, not rejected ==="
sleep 12
ST="$(status)"; echo "$ST"
check "count still 1 while #61 defers" "$ST" '"verifiedPushCount":1'
E61="$(log_entries 616161)"; echo "log entries for #61: $E61"
check "#61 has NO log entry yet (deferral logs nothing)" "$E61" '0 0 0'
OUT="$(npx tsx tests/e2e/swarm-review.ts reviews "$REPO" "$SHA61")"; echo "$OUT"
check "#61 window still open (record kept)" "$OUT" '"state":"open"'
check "#61 carries the claimDeferred stamp" "$OUT" '"claimDeferred"'
check "#61 deferral names the cooldown" "$OUT" '"conflict":"cooldown"'
BAL="$(npx tsx tests/e2e/balances-swarm.ts during-defer61)"; echo "$BAL"
check "nothing extra released while deferred" "$BAL" 'recipient PTK=100'

echo "=== B. horizon: a 25h-deferred push finalises as the recorded rejection ==="
npx tsx tests/e2e/seed-settler-defer.ts || exit 1
sleep 6
ST="$(status)"; echo "$ST"
check "horizon rejection is recorded with the §33 reason" "$ST" 'Cooldown window claimed by a concurrent push (atomic claim at swarm settlement)'
E63="$(log_entries 636363)"; echo "log entries for #63: $E63"
check "#63 recorded exactly once, as a rejection" "$E63" '1 0 1'
OUT="$(npx tsx tests/e2e/swarm-review.ts reviews "$REPO" "$SHA63")"; echo "$OUT"
check "#63 pending record is gone after the horizon" "$OUT" '"state":"none"'
check "count still 1 after the horizon rejection" "$ST" '"verifiedPushCount":1'

echo "=== A4. cooldown clears -> #61 counts with NO redelivery ==="
npx tsx tests/e2e/adjust-log-ts.ts "$REPO" 31 || exit 1
if wait_push_path 616161 verifier-fallback 60; then
  echo "PASS: #61 settled via fallback after deferral"
else
  echo "FAIL: #61 never counted after deferral"; FAILURES=$((FAILURES + 1))
fi
wait_count 2 10 || FAILURES=$((FAILURES + 1))
E61="$(log_entries 616161)"; echo "log entries for #61: $E61"
check "#61 recorded exactly once, as counted" "$E61" '1 1 0'
BAL="$(npx tsx tests/e2e/balances-swarm.ts after-61)"; echo "$BAL"
check "second milestone released (200 PTK)" "$BAL" 'recipient PTK=200'

echo "=== C1. composition: #64 parks on pending CI first ==="
# Age the counted tail first: delivered seconds after #61 counted,
# a 10-line push would (correctly) die on the verifier's own
# cooldown pre-check before ever opening a window — the deferral
# under test lives at SETTLEMENT, past the verifier.
npx tsx tests/e2e/adjust-log-ts.ts "$REPO" 31 || exit 1
curl -s -X POST http://127.0.0.1:8977/__test/check-runs -H 'content-type: application/json' \
  -d "{\"repo\":\"$REPO\",\"sha\":\"$SHA64\",\"runs\":[{\"id\":9,\"name\":\"build\",\"status\":\"in_progress\",\"conclusion\":null}]}" >/dev/null
WH="$(timeout 180 node tests/e2e/send-webhook.mjs swarm64)"; echo "$WH"
check "push #64 pending (window open)" "$WH" '"pending":true'
sleep 30
ST="$(status)"
check "count still 2 while #64 waits on CI" "$ST" '"verifiedPushCount":2'
OUT="$(npx tsx tests/e2e/swarm-review.ts reviews "$REPO" "$SHA64")"; echo "$OUT"
check "#64 carries ciStatus pending" "$OUT" '"ciStatus":"pending"'

echo "=== C2. CI passes inside the cooldown -> the same push defers on the claim ==="
# Restore the counted tail to ~now BEFORE flipping CI, so the
# claim #64 meets at its next settlement is a live cooldown.
npx tsx tests/e2e/adjust-log-ts.ts "$REPO" -31 || exit 1
curl -s -X POST http://127.0.0.1:8977/__test/check-runs -H 'content-type: application/json' \
  -d "{\"repo\":\"$REPO\",\"sha\":\"$SHA64\",\"runs\":[{\"id\":9,\"name\":\"build\",\"status\":\"completed\",\"conclusion\":\"success\"}]}" >/dev/null
sleep 8
OUT="$(npx tsx tests/e2e/swarm-review.ts reviews "$REPO" "$SHA64")"; echo "$OUT"
check "#64 now carries the claimDeferred stamp" "$OUT" '"claimDeferred"'
ST="$(status)"
check "count still 2 while #64 defers on the claim" "$ST" '"verifiedPushCount":2'
E64="$(log_entries 646464)"; echo "log entries for #64: $E64"
check "#64 has NO log entry yet (deferral logs nothing)" "$E64" '0 0 0'

echo "=== C3. cooldown clears -> #64 counts, ciStatus pass stamped ==="
npx tsx tests/e2e/adjust-log-ts.ts "$REPO" 31 || exit 1
if wait_push_path 646464 verifier-fallback 60; then
  echo "PASS: #64 settled via fallback after both deferrals"
else
  echo "FAIL: #64 never counted"; FAILURES=$((FAILURES + 1))
fi
wait_count 3 10 || FAILURES=$((FAILURES + 1))
E64="$(log_entries 646464)"; echo "log entries for #64: $E64"
check "#64 recorded exactly once, as counted" "$E64" '1 1 0'
ST="$(status)"
check "#64 counted entry carries the CI pass stamp" "$ST" '"ci":{"status":"pass"'
BAL="$(npx tsx tests/e2e/balances-swarm.ts after-64)"; echo "$BAL"
check "third milestone released (300 PTK)" "$BAL" 'recipient PTK=300'

echo "=== SETTLER DEFERRAL DRIVER DONE — failures: $FAILURES ==="
[ "$FAILURES" -eq 0 ] || exit 1
