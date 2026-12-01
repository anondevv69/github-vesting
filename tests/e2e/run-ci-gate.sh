#!/usr/bin/env bash
# §36 CI CHECKS GATE SUITE — settlement-time GitHub Checks policy
# against the fixture Checks API (grant repo testowner/testrepo):
#   A1. PR #54: no check runs at all        -> counts, ciStatus "none"
#   A2. PR #52: completed FAILURE run       -> does NOT count at
#       window expiry; ciStatus "fail" + failing names recorded
#   A3. PR #53: runs pending at expiry      -> settlement DEFERS
#       (record kept past expiry); flipped to success -> counts,
#       ciStatus "pass"
#   A4. seeded pending record, window opened 25h ago, runs still
#       pending                             -> settles without a CI
#       result, ciStatus "unknown-timeout"
#   B.  window=0 server: PR #52 redelivered -> rejected inline by
#       the CI gate in the webhook response
#
# Same local stack as run-swarm-window.sh (Hardhat 8545, fake Redis
# 6399, fixture GitHub 8977, server 3210), 20s review window.
set -u
cd "$(dirname "$0")/../.."

PASS=0
FAIL=0
ok()   { PASS=$((PASS+1)); echo "  PASS: $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check(){ if printf '%s' "$2" | grep -q -- "$3"; then ok "$1"; else bad "$1 — expected to find: $3"; echo "----- output -----"; printf '%s\n' "$2" | tail -30; echo "------------------"; fi }

echo "=== compile contracts ==="
npx hardhat compile --config hardhat.local.config.ts >/dev/null 2>&1 || { echo "compile failed"; exit 1; }

PIDS=()
kill_port() {
  local pids
  pids="$(ss -ltnp 2>/dev/null | grep ":$1 " | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u)"
  for p in $pids; do kill "$p" 2>/dev/null || true; done
}
cleanup() {
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done
  kill_port 8545; kill_port 6399; kill_port 3210; kill_port 8977
}
trap cleanup EXIT
# Pre-clean: a previous suite's orphaned children may still hold the
# shared ports (npx wrappers fork; killing the wrapper is not enough).
kill_port 8545; kill_port 6399; kill_port 3210; kill_port 8977
sleep 1

echo "=== start hardhat node ==="
npx hardhat node --config hardhat.local.config.ts --port 8545 >/tmp/pod36-ci-hardhat.log 2>&1 &
PIDS+=($!)
for i in $(seq 1 30); do curl -s http://127.0.0.1:8545 >/dev/null 2>&1 && break; sleep 1; done

echo "=== start fake redis ==="
node tests/e2e/fake-redis.js >/tmp/pod36-ci-redis.log 2>&1 &
PIDS+=($!)
sleep 1

echo "=== start github fixture ==="
node tests/e2e/github-fixture.js >/tmp/pod36-ci-fixture.log 2>&1 &
PIDS+=($!)
sleep 1

echo "=== deploy contracts + lock (10-push grant) ==="
npx hardhat run --config hardhat.local.config.ts --network localhost tests/e2e/deploy-swarm-window.ts >/tmp/pod36-ci-deploy.log 2>&1 \
  || { echo "deploy failed"; tail -20 /tmp/pod36-ci-deploy.log; exit 1; }
grep -q "state written" /tmp/pod36-ci-deploy.log && ok "contracts deployed + locked" || bad "deploy"

GIT_ESCROW_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['gitEscrow'])")"
SHIP_REWARDS_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['shipRewards'])")"
export GIT_ESCROW_ADDRESS SHIP_REWARDS_ADDRESS

if [ ! -f /tmp/e2e_github_app_key.pem ]; then
  openssl genrsa -out /tmp/e2e_github_app_key.pem 2048 2>/dev/null
fi
APP_KEY_ESCAPED="$(python3 -c "print(open('/tmp/e2e_github_app_key.pem').read().replace('\n','\\\\n'), end='')")"

export NODE_ENV=development \
  PORT=3210 \
  REDIS_URL=redis://127.0.0.1:6399 \
  BASE_RPC_URL="http://127.0.0.1:8545" \
  RPC_URL="http://127.0.0.1:8545" \
  GITHUB_WEBHOOK_SECRET=test-webhook-secret \
  GITHUB_API_BASE_URL=http://127.0.0.1:8977 \
  GITHUB_APP_ID=123456 \
  GITHUB_CLIENT_ID="test-client-id" \
  GITHUB_CLIENT_SECRET="test-client-secret" \
  SESSION_SECRET="test-session-secret" \
  SWARM_SETTLE_INTERVAL_MS=500 \
  GITHUB_APP_PRIVATE_KEY="$APP_KEY_ESCAPED" \
  ORACLE_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d \
  SHIP_REWARD_PER_MERGE=10000000000000000000 \
  SHIP_REVIEWER_REWARD_PER_MERGE=1000000000000000000

echo "=== seed legacy grant + reviewer wallets ==="
npx tsx tests/e2e/seed-swarm-window.ts >/tmp/pod36-ci-seed.log 2>&1 \
  || { echo "seed failed"; tail -20 /tmp/pod36-ci-seed.log; exit 1; }
grep -q "legacy grant saved" /tmp/pod36-ci-seed.log && ok "grant seeded" || bad "seed"

start_server() {
  SWARM_REVIEW_WINDOW_SECONDS=$1 npx tsx src/index.ts >/tmp/pod36-ci-server.log 2>&1 &
  SERVER_PID=$!
  PIDS+=($SERVER_PID)
  for i in $(seq 1 30); do curl -s http://127.0.0.1:3210/health >/dev/null 2>&1 && break; sleep 1; done
  curl -s http://127.0.0.1:3210/health >/dev/null || { echo "server did not start"; tail -30 /tmp/pod36-ci-server.log; exit 1; }
}

status() { curl -s "http://127.0.0.1:3210/api/vesting/lock/testowner/testrepo"; }
show()   { npx tsx tests/e2e/swarm-review.ts reviews testowner/testrepo "$1"; }
ptk()    { npx tsx tests/e2e/balances-swarm.ts "$1"; }

SHA52=$(printf '52%.0s' $(seq 1 20))
SHA53=$(printf '53%.0s' $(seq 1 20))
SHA54=$(printf '54%.0s' $(seq 1 20))
SHA58=$(printf '58%.0s' $(seq 1 20))

# Phase B runs FIRST: with three pushes counted in phase A, the
# daily cap would (correctly) reject any later redelivery before
# the CI gate ever sees it — the inline window-0 rejection must be
# exercised while the cap is untouched.
echo "=== B: window=0 server rejects red CI inline ==="
start_server 0
ok "server up (window 0)"
OUT=$(node tests/e2e/send-webhook.mjs swarm52)
check "PR52 rejected inline" "$OUT" '"accepted":false'
check "PR52 rejection names CI" "$OUT" 'CI checks failed'
B=$(ptk after-b)
check "PTK 0 after B" "$B" 'recipient PTK=0'
kill "$SERVER_PID" 2>/dev/null
kill_port 3210
for i in $(seq 1 15); do
  ss -ltn 2>/dev/null | grep -q ":3210 " || break
  sleep 1
done
sleep 1

echo "=== start server (20s window) ==="
start_server 20
ok "server up (20s window)"

echo "=== A1: no check runs -> counts at expiry, ciStatus none ==="
OUT=$(node tests/e2e/send-webhook.mjs swarm54)
check "PR54 window opens" "$OUT" '"pending":true'
sleep 30
S=$(status)
check "PR54 counted (1)" "$S" '"verifiedPushCount":1'
R=$(show "$SHA54")
check "PR54 ciStatus none" "$R" '"ciStatus":"none"'
B=$(ptk after-a1)
check "PTK 100 after A1" "$B" 'recipient PTK=100'

echo "=== A2: failing check run -> does NOT count at expiry ==="
OUT=$(node tests/e2e/send-webhook.mjs swarm52)
check "PR52 window opens" "$OUT" '"pending":true'
sleep 30
S=$(status)
check "PR52 not counted (still 1)" "$S" '"verifiedPushCount":1'
check "PR52 rejection carries CI status" "$S" '"status":"fail"'
R=$(show "$SHA52")
check "PR52 ciStatus fail" "$R" '"ciStatus":"fail"'
check "PR52 failing check named" "$R" 'unit-tests'
B=$(ptk after-a2)
check "PTK still 100 after A2" "$B" 'recipient PTK=100'

echo "=== A3: pending checks defer settlement past expiry, then count ==="
OUT=$(node tests/e2e/send-webhook.mjs swarm53)
check "PR53 window opens" "$OUT" '"pending":true'
sleep 30
R=$(show "$SHA53")
check "PR53 still pending after window expiry" "$R" '"state":"open"'
check "PR53 ciStatus pending" "$R" '"ciStatus":"pending"'
S=$(status)
check "PR53 not counted yet (still 1)" "$S" '"verifiedPushCount":1'
curl -s -X POST http://127.0.0.1:8977/__test/check-runs -H 'content-type: application/json' \
  -d "{\"repo\":\"testowner/testrepo\",\"sha\":\"$SHA53\",\"runs\":[{\"id\":3,\"name\":\"build\",\"status\":\"completed\",\"conclusion\":\"success\"}]}" >/dev/null
sleep 6
S=$(status)
check "PR53 counted after CI success (2)" "$S" '"verifiedPushCount":2'
R=$(show "$SHA53")
check "PR53 ciStatus pass" "$R" '"ciStatus":"pass"'
B=$(ptk after-a3)
check "PTK 200 after A3" "$B" 'recipient PTK=200'

echo "=== A4: checks pending past 24h -> settles unknown-timeout ==="
npx tsx tests/e2e/seed-ci-timeout.ts >/tmp/pod36-ci-timeout-seed.log 2>&1 \
  || { echo "timeout seed failed"; tail -20 /tmp/pod36-ci-timeout-seed.log; exit 1; }
sleep 8
S=$(status)
check "timeout push counted (3)" "$S" '"verifiedPushCount":3'
R=$(show "$SHA58")
check "timeout ciStatus unknown-timeout" "$R" '"ciStatus":"unknown-timeout"'
B=$(ptk after-a4)
check "PTK 300 after A4" "$B" 'recipient PTK=300'

echo ""
echo "CI-GATE FINAL: $PASS PASS / $FAIL FAIL"
[ "$FAIL" -eq 0 ]
