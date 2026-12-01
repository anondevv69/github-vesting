#!/usr/bin/env bash
# §36 SWARM REPUTATION SUITE — weighted quorum + outcome ledger
# (grant repo testowner/testrepo; @revone + @revthree seeded as
# veterans with 10 upheld reviews -> weight 1.5; everyone else 1.0):
#   R1. PR #55: veteran PASS alone = weight 1.5 < 2.0, NO quorum;
#       + new reviewer PASS = 2.5 -> counts via swarm. Both PASS
#       reviewers marked "upheld" and paid.
#   R2. PR #56: two brand-new reviewers PASS = weight exactly 2.0
#       -> counts via swarm.
#   R3. PR #57: veteran PASS pair (weight 3.0) + one weight-1.0
#       FAIL -> VETOED (veto is absolute). FAIL reviewer marked
#       "upheld"; the PASS pair marked "overruled".
#
# Same local stack as run-swarm-window.sh, 20s review window.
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
npx hardhat node --config hardhat.local.config.ts --port 8545 >/tmp/pod36-rep-hardhat.log 2>&1 &
PIDS+=($!)
for i in $(seq 1 30); do curl -s http://127.0.0.1:8545 >/dev/null 2>&1 && break; sleep 1; done

echo "=== start fake redis ==="
node tests/e2e/fake-redis.js >/tmp/pod36-rep-redis.log 2>&1 &
PIDS+=($!)
sleep 1

echo "=== start github fixture ==="
node tests/e2e/github-fixture.js >/tmp/pod36-rep-fixture.log 2>&1 &
PIDS+=($!)
sleep 1

echo "=== deploy contracts + lock (10-push grant) ==="
npx hardhat run --config hardhat.local.config.ts --network localhost tests/e2e/deploy-swarm-window.ts >/tmp/pod36-rep-deploy.log 2>&1 \
  || { echo "deploy failed"; tail -20 /tmp/pod36-rep-deploy.log; exit 1; }
grep -q "state written" /tmp/pod36-rep-deploy.log && ok "contracts deployed + locked" || bad "deploy"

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
  SWARM_REVIEW_WINDOW_SECONDS=20 \
  SHIP_REWARD_PER_MERGE=10000000000000000000 \
  SHIP_REVIEWER_REWARD_PER_MERGE=1000000000000000000

echo "=== seed grant + wallets + veteran reputation ==="
npx tsx tests/e2e/seed-swarm-window.ts >/tmp/pod36-rep-seed.log 2>&1 \
  || { echo "seed failed"; tail -20 /tmp/pod36-rep-seed.log; exit 1; }
npx tsx tests/e2e/seed-reputation.ts >>/tmp/pod36-rep-seed.log 2>&1 \
  || { echo "reputation seed failed"; tail -20 /tmp/pod36-rep-seed.log; exit 1; }
grep -q "seeded veteran reputation" /tmp/pod36-rep-seed.log && ok "seeds done" || bad "seed"

echo "=== start server ==="
npx tsx src/index.ts >/tmp/pod36-rep-server.log 2>&1 &
PIDS+=($!)
for i in $(seq 1 30); do curl -s http://127.0.0.1:3210/health >/dev/null 2>&1 && break; sleep 1; done
curl -s http://127.0.0.1:3210/health >/dev/null || { echo "server did not start"; tail -30 /tmp/pod36-rep-server.log; exit 1; }
ok "server up"

wallet_of() { node --input-type=module -e "import { privateKeyToAccount } from 'viem/accounts'; console.log(privateKeyToAccount('$1').address);"; }
REVONE_WALLET=$(wallet_of 0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba)
REVTWO_WALLET=$(wallet_of 0x92db14e403b83dfe3a4f8a9afce377d105145430f2421dbb26466aaa7a9ffc6a)
REVTHREE_WALLET=$(wallet_of 0x00000000000000000000000000000000000000000000000000000000000003e9)
REVFOUR_WALLET=$(wallet_of 0x00000000000000000000000000000000000000000000000000000000000003ea)
REVFIVE_WALLET=$(wallet_of 0x00000000000000000000000000000000000000000000000000000000000003eb)

status() { curl -s "http://127.0.0.1:3210/api/vesting/lock/testowner/testrepo"; }
show()   { npx tsx tests/e2e/swarm-review.ts reviews testowner/testrepo "$1"; }

SHA55=$(printf '55%.0s' $(seq 1 20))
SHA56=$(printf '56%.0s' $(seq 1 20))
SHA57=$(printf '57%.0s' $(seq 1 20))

echo "=== enrolment readbacks carry reputation ==="
OUT=$(npx tsx tests/e2e/swarm-review.ts enrol revone "$REVONE_WALLET")
check "revone enrolled" "$OUT" '"enrolled":true'
check "revone veteran weight 1.5" "$OUT" '"weight":1.5'
OUT=$(npx tsx tests/e2e/swarm-review.ts enrol revtwo "$REVTWO_WALLET")
check "revtwo new weight 1" "$OUT" '"weight":1'

echo "=== R1: veteran alone cannot make quorum; veteran + new counts ==="
OUT=$(node tests/e2e/send-webhook.mjs swarm55)
check "PR55 window opens" "$OUT" '"pending":true'
OUT=$(npx tsx tests/e2e/swarm-review.ts review revone "$SHA55" 55 pass)
check "revone PASS recorded" "$OUT" '"ok":true'
R=$(show "$SHA55")
check "passWeight 1.5 after veteran PASS" "$R" '"passWeight":1.5'
check "quorum not met at 1.5" "$R" '"met":false'
S=$(status)
check "PR55 not counted yet" "$S" '"verifiedPushCount":0'
OUT=$(npx tsx tests/e2e/swarm-review.ts review revtwo "$SHA55" 55 pass)
check "revtwo PASS settles the push" "$OUT" '"counted":true'
sleep 2
S=$(status)
check "PR55 counted (1)" "$S" '"verifiedPushCount":1'
B=$(npx tsx tests/e2e/balances-swarm.ts after-r1)
check "author paid 10 RWD" "$B" 'author RWD=10'
check "revone paid 1 RWD" "$B" 'revone RWD=1'
check "revtwo paid 1 RWD" "$B" 'revtwo RWD=1'
check "PTK 100 after R1" "$B" 'recipient PTK=100'
R=$(show "$SHA55")
check "revone review marked upheld" "$R" '"outcome":"upheld"'
check "revone upheld count now 11" "$R" '"upheld":11'

echo "=== R2: two brand-new reviewers make quorum at exactly 2.0 ==="
OUT=$(npx tsx tests/e2e/swarm-review.ts enrol revfour "$REVFOUR_WALLET")
check "revfour enrolled at weight 1" "$OUT" '"weight":1'
OUT=$(npx tsx tests/e2e/swarm-review.ts enrol revfive "$REVFIVE_WALLET")
check "revfive enrolled at weight 1" "$OUT" '"weight":1'
OUT=$(node tests/e2e/send-webhook.mjs swarm56)
check "PR56 window opens" "$OUT" '"pending":true'
OUT=$(npx tsx tests/e2e/swarm-review.ts review revfour "$SHA56" 56 pass)
check "revfour PASS recorded" "$OUT" '"ok":true'
R=$(show "$SHA56")
check "passWeight 1 after first new PASS" "$R" '"passWeight":1,'
OUT=$(npx tsx tests/e2e/swarm-review.ts review revfive "$SHA56" 56 pass)
check "revfive PASS settles the push" "$OUT" '"counted":true'
sleep 2
S=$(status)
check "PR56 counted (2)" "$S" '"verifiedPushCount":2'
B=$(npx tsx tests/e2e/balances-swarm.ts after-r2)
check "PTK 200 after R2" "$B" 'recipient PTK=200'
R=$(show "$SHA56")
check "revfour review marked upheld" "$R" '"outcome":"upheld"'

echo "=== R3: weight-1.0 FAIL vetoes regardless of PASS weight ==="
OUT=$(npx tsx tests/e2e/swarm-review.ts enrol revthree "$REVTHREE_WALLET")
check "revthree enrolled" "$OUT" '"enrolled":true'
check "revthree veteran weight 1.5" "$OUT" '"weight":1.5'
OUT=$(node tests/e2e/send-webhook.mjs swarm57)
check "PR57 window opens" "$OUT" '"pending":true'
OUT=$(npx tsx tests/e2e/swarm-review.ts review revone "$SHA57" 57 pass)
check "revone PASS recorded (R3)" "$OUT" '"ok":true'
R=$(show "$SHA57")
check "veteran PASS weight 1.5 stands" "$R" '"passWeight":1.5'
OUT=$(npx tsx tests/e2e/swarm-review.ts review revtwo "$SHA57" 57 fail)
check "revtwo FAIL vetoes" "$OUT" '"counted":false'
# A second veteran PASS arriving after the veto is recorded but
# cannot resurrect the push (settled releases never reverse).
OUT=$(npx tsx tests/e2e/swarm-review.ts review revthree "$SHA57" 57 pass)
check "late revthree PASS recorded" "$OUT" '"ok":true'
sleep 2
S=$(status)
check "PR57 never counted (still 2)" "$S" '"verifiedPushCount":2'
B=$(npx tsx tests/e2e/balances-swarm.ts after-r3)
check "PTK still 200 after veto" "$B" 'recipient PTK=200'
R=$(show "$SHA57")
check "FAIL review marked upheld" "$R" '"outcome":"upheld"'
check "vetoed PASS review marked overruled" "$R" '"outcome":"overruled"'

echo ""
echo "REPUTATION FINAL: $PASS PASS / $FAIL FAIL"
[ "$FAIL" -eq 0 ]
