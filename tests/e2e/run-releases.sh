#!/usr/bin/env bash
# §36 RELEASE COUNTING SUITE — drives the full release pipeline
# against a releases-mode grant (testowner/relrepo):
#   1. branch push to a releases-mode repo  -> ignored
#   2. tag push to a pushes-mode repo       -> ignored
#   3. non-semver tag                       -> rejected, not logged as counted
#   4. semver tag off the production branch -> rejected + logged
#   5. v1.0.0 + 2 PASS reviews              -> counts via swarm (+100 PTK)
#   6. v1.1.0, no reviews                   -> counts at window expiry (fallback)
#   7. v1.2.0, no reviews                   -> counts at expiry (diff vs v1.1.0)
# Status surfaces must show countMode "releases" and the release
# event identity on the push log.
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
npx hardhat node --config hardhat.local.config.ts --port 8545 >/tmp/pod36-releases-hardhat.log 2>&1 &
PIDS+=($!)
for i in $(seq 1 30); do curl -s http://127.0.0.1:8545 >/dev/null 2>&1 && break; sleep 1; done

echo "=== start fake redis ==="
node tests/e2e/fake-redis.js >/tmp/pod36-releases-redis.log 2>&1 &
PIDS+=($!)
sleep 1

echo "=== start github fixture ==="
node tests/e2e/github-fixture.js >/tmp/pod36-releases-fixture.log 2>&1 &
PIDS+=($!)
sleep 1

echo "=== deploy contracts + lock (testowner/relrepo) ==="
npx hardhat run --config hardhat.local.config.ts --network localhost tests/e2e/deploy-releases.ts >/tmp/pod36-releases-deploy.log 2>&1 \
  || { echo "deploy failed"; tail -20 /tmp/pod36-releases-deploy.log; exit 1; }
grep -q "state written" /tmp/pod36-releases-deploy.log && ok "contracts deployed + locked" || bad "deploy"

GIT_ESCROW_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state-releases.json'))['gitEscrow'])")"
SHIP_REWARDS_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state-releases.json'))['shipRewards'])")"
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
  SWARM_REVIEW_WINDOW_SECONDS=20 \
  SHIP_REWARD_PER_MERGE=10000000000000000000 \
  SHIP_REVIEWER_REWARD_PER_MERGE=1000000000000000000

echo "=== seed releases-mode grant ==="
npx tsx tests/e2e/seed-releases.ts >/tmp/pod36-releases-seed.log 2>&1 \
  || { echo "seed failed"; tail -20 /tmp/pod36-releases-seed.log; exit 1; }
grep -q "releases-mode grant saved" /tmp/pod36-releases-seed.log && ok "grant seeded (countMode releases)" || bad "seed"

echo "=== start server ==="
npx tsx src/index.ts >/tmp/pod36-releases-server.log 2>&1 &
PIDS+=($!)
for i in $(seq 1 30); do curl -s http://127.0.0.1:3210/health >/dev/null 2>&1 && break; sleep 1; done
curl -s http://127.0.0.1:3210/health >/dev/null || { echo "server did not start"; tail -30 /tmp/pod36-releases-server.log; exit 1; }
ok "server up"

status() { curl -s "http://127.0.0.1:3210/api/vesting/lock/testowner/relrepo"; }

REL100=$(printf 'a1%.0s' $(seq 1 20))
REL110=$(printf 'b1%.0s' $(seq 1 20))
REL120=$(printf 'c1%.0s' $(seq 1 20))
RELOFF=$(printf 'd1%.0s' $(seq 1 20))

echo "=== case 1: branch push to a releases-mode repo is ignored ==="
OUT=$(REPO=testowner/relrepo node tests/e2e/send-webhook.mjs plain)
check "branch push ignored" "$OUT" '"ignored":true'
check "branch push reason" "$OUT" 'counts releases, not pushes'
S=$(status)
check "counter still 0 after branch push" "$S" '"verifiedPushCount":0'

echo "=== case 2: tag push to a pushes-mode repo is ignored ==="
OUT=$(node tests/e2e/send-tag.mjs v1.0.0 "$REL100" testowner/testrepo)
check "tag on pushes repo ignored" "$OUT" '"ignored":true'
check "tag on pushes repo reason" "$OUT" 'counts pushes, not releases'

echo "=== case 3: non-semver tag does not count ==="
OUT=$(node tests/e2e/send-tag.mjs nightly "$REL100")
check "non-semver tag rejected" "$OUT" 'not a semver release tag'
S=$(status)
check "counter still 0 after non-semver tag" "$S" '"verifiedPushCount":0'

echo "=== case 4: semver tag off the production branch is rejected + logged ==="
OUT=$(node tests/e2e/send-tag.mjs v9.9.9 "$RELOFF")
check "unreachable tag rejected" "$OUT" 'not reachable from main'
S=$(status)
check "counter still 0 after unreachable tag" "$S" '"verifiedPushCount":0'
check "rejection logged with release identity" "$S" '"tag":"v9.9.9"'

REVONE_KEY="0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"
REVTWO_KEY="0x92db14e403b83dfe3a4f8a9afce377d105145430f2421dbb26466aaa7a9ffc6a"

echo "=== case 5: v1.0.0 counts via swarm (2 PASS) ==="
OUT=$(RELEASE_REPO=testowner/relrepo npx tsx tests/e2e/release-review.ts enrol revone "$REVONE_KEY")
check "revone enrolled" "$OUT" '"enrolled":true'
OUT=$(RELEASE_REPO=testowner/relrepo npx tsx tests/e2e/release-review.ts enrol revtwo "$REVTWO_KEY")
check "revtwo enrolled" "$OUT" '"enrolled":true'
OUT=$(node tests/e2e/send-tag.mjs v1.0.0 "$REL100")
check "v1.0.0 window opens" "$OUT" '"pending":true'
OUT=$(RELEASE_REPO=testowner/relrepo npx tsx tests/e2e/release-review.ts review revone "$REL100" pass)
check "revone PASS recorded" "$OUT" '"ok":true'
OUT=$(RELEASE_REPO=testowner/relrepo npx tsx tests/e2e/release-review.ts review revtwo "$REL100" pass)
check "revtwo PASS recorded" "$OUT" '"ok":true'
sleep 3
S=$(status)
check "release counted (1)" "$S" '"verifiedPushCount":1'
check "counted via swarm" "$S" '"countPath":"swarm"'
check "log carries release tag" "$S" '"tag":"v1.0.0"'
check "status shows countMode releases" "$S" '"countMode":"releases"'
B=$(npx tsx tests/e2e/balances-ptk.ts state-releases.json after-v100)
check "milestone paid 100 PTK" "$B" 'recipient PTK=100'

echo "=== case 6: v1.1.0 counts at window expiry (fallback) ==="
OUT=$(node tests/e2e/send-tag.mjs v1.1.0 "$REL110")
check "v1.1.0 window opens" "$OUT" '"pending":true'
echo "  waiting for the 20s window to expire + settler sweep..."
sleep 30
S=$(status)
check "release counted (2)" "$S" '"verifiedPushCount":2'
check "counted via verifier fallback" "$S" '"countPath":"verifier-fallback"'
B=$(npx tsx tests/e2e/balances-ptk.ts state-releases.json after-v110)
check "milestone paid 200 PTK" "$B" 'recipient PTK=200'

echo "=== case 7: v1.2.0 counts at expiry (diff vs previous counted release) ==="
OUT=$(node tests/e2e/send-tag.mjs v1.2.0 "$REL120")
check "v1.2.0 window opens" "$OUT" '"pending":true'
sleep 30
S=$(status)
check "release counted (3)" "$S" '"verifiedPushCount":3'
B=$(npx tsx tests/e2e/balances-ptk.ts state-releases.json after-v120)
check "milestone paid 300 PTK" "$B" 'recipient PTK=300'

echo ""
echo "RELEASES FINAL: $PASS PASS / $FAIL FAIL"
[ "$FAIL" -eq 0 ]
