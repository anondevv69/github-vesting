#!/usr/bin/env bash
# Shared stack + helpers for the Connect Lite suites. Sourced by
# run-lite-connect.sh / run-lite-bell.sh / run-lite-sweep.sh.
# Expects: SUITE_LOG (log file path) set by the caller.

FAILURES=0
note_fail() { FAILURES=$((FAILURES + 1)); }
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
cleanup
sleep 1

PASS=0
check() { # name haystack needle
  if printf '%s' "$2" | grep -qF "$3"; then PASS=$((PASS + 1)); echo "  PASS: $1";
  else echo "  FAIL: $1 (missing: $3)"; note_fail; fi
}
check_absent() { # name haystack needle
  if printf '%s' "$2" | grep -qF "$3"; then echo "  FAIL: $1 (unexpected: $3)"; note_fail;
  else PASS=$((PASS + 1)); echo "  PASS: $1"; fi
}

API="http://127.0.0.1:3210"
FIX="http://127.0.0.1:8977"

if [ ! -f /tmp/e2e_github_app_key.pem ]; then
  openssl genrsa -out /tmp/e2e_github_app_key.pem 2048 2>/dev/null
fi
APP_KEY_ESCAPED="$(python3 -c "print(open('/tmp/e2e_github_app_key.pem').read().replace('\n','\\\\n'), end='')")"
export ORACLE_PRIVATE_KEY="0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"

wait_http() {
  for _ in $(seq 1 "$2"); do
    if curl -s -o /dev/null "$1"; then return 0; fi
    sleep 1
  done
  echo "TIMEOUT waiting for $1"; return 1
}
wait_rpc() {
  for _ in $(seq 1 30); do
    if curl -s -X POST -H 'content-type: application/json' \
      --data '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' \
      http://127.0.0.1:8545 | grep -q "0x2105"; then return 0; fi
    sleep 1
  done
  echo "TIMEOUT waiting for hardhat node"; return 1
}

boot_stack() { # $1 = swarm window seconds, $2 = lite sweep interval ms
  echo "=== boot: fake redis + hardhat + fixture ==="
  node tests/e2e/fake-redis.js &
  PIDS+=($!)
  sleep 1
  npx hardhat node --config hardhat.local.config.ts --port 8545 &
  PIDS+=($!)
  wait_rpc || exit 1
  node tests/e2e/github-fixture.js &
  PIDS+=($!)
  sleep 1
  npx hardhat run --config hardhat.local.config.ts --network localhost tests/e2e/deploy.ts || exit 1
  export NODE_ENV=development
  export GITHUB_APP_ID=123456
  export GITHUB_APP_PRIVATE_KEY="$APP_KEY_ESCAPED"
  export GITHUB_WEBHOOK_SECRET="$(python3 -c "import sys;sys.stdout.write(bytes.fromhex('746573742d776562686f6f6b2d736563726574').decode())")"
  export GITHUB_CLIENT_ID="test-client-id"
  export GITHUB_CLIENT_SECRET="$(python3 -c "import sys;sys.stdout.write(bytes.fromhex('746573742d636c69656e742d736563726574').decode())")"
  export SESSION_SECRET="$(python3 -c "import sys;sys.stdout.write(bytes.fromhex('746573742d73657373696f6e2d736563726574').decode())")"
  export REDIS_URL="redis://127.0.0.1:6399"
  export BASE_RPC_URL="http://127.0.0.1:8545"
  export ROBINHOOD_RPC_URL="http://127.0.0.1:8545"
  export FRONTEND_URL="http://localhost:5173"
  export SERVER_URL="http://127.0.0.1:3210"
  export GITHUB_API_BASE_URL="http://127.0.0.1:8977"
  export GIT_ESCROW_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['gitEscrow'])")"
  export SHIP_REWARDS_ADDRESS="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['shipRewards'])")"
  export SHIP_REWARD_PER_MERGE="10000000000000000000"
  export SWARM_SETTLE_INTERVAL_MS=500
  export SWARM_REVIEW_WINDOW_SECONDS="$1"
  export LITE_SWEEP_INTERVAL_MS="$2"
  export PORT=3210 HOST=127.0.0.1
  echo "=== boot: vesting server ==="
  npx tsx src/index.ts &
  PIDS+=($!)
  wait_http "$API/health" 30 || exit 1
  echo "server up"
  SEED_OUT="$(npx tsx tests/e2e/seed-lite.ts)" || exit 1
  echo "$SEED_OUT"
  SESSION_ID="$(printf '%s' "$SEED_OUT" | grep -o 'SESSION_ID=[^ ]*' | cut -d= -f2)"
  RECIPIENT="$(printf '%s' "$SEED_OUT" | grep -o 'RECIPIENT=0x[0-9a-fA-F]*' | cut -d= -f2)"
  PTK="$(python3 -c "import json;print(json.load(open('tests/e2e/state.json'))['ptk'])")"
  COOKIE="Cookie: github_vesting_session=$SESSION_ID"
  echo "session=$SESSION_ID recipient=$RECIPIENT ptk=$PTK"
}

fx() { # fixture control: name json
  curl -s -X POST "$FIX/__test/$1" -H 'content-type: application/json' -d "$2" > /dev/null
}

repo_meta() { # repo id [extra json fields]
  fx repo-meta "{\"repo\":\"$1\",\"id\":$2${3:+,$3}}"
}

set_commits() { # repo spec...
  local repo="$1"; shift
  local commits
  commits="$(python3 tests/e2e/lite-commits.py "$@")"
  fx commits "{\"repo\":\"$repo\",\"commits\":$commits}"
}

# Full connect flow for a repo whose fixture commits are already
# seeded. Sets LITE_SECRET_OUT / LITE_CONN_OUT globals.
connect_repo() { # repo
  local repo="$1"
  local start_out
  start_out="$(curl -s -X POST "$API/api/lite/connect/start" -H 'content-type: application/json' \
    -H "$COOKIE" -d "{\"repo\":\"$repo\",\"wallet\":\"$RECIPIENT\"}")"
  echo "$start_out"
  LITE_CONN_OUT="$(printf '%s' "$start_out" | python3 -c "import json,sys;print(json.load(sys.stdin).get('connectionId',''))")"
  LITE_SECRET_OUT="$(printf '%s' "$start_out" | python3 -c "import json,sys;print(json.load(sys.stdin).get('secret',''))")"
  local proof
  proof="$(printf '%s' "$start_out" | python3 -c "import json,sys;print(json.load(sys.stdin)['files'][0]['contents'])")"
  fx contents "{\"repo\":\"$repo\",\"path\":\".proofofdev/connect.json\",\"content\":$(python3 -c "import json,sys;print(json.dumps(sys.argv[1]))" "$proof")}"
  curl -s -X POST "$API/api/lite/connect/verify" -H 'content-type: application/json' \
    -H "$COOKIE" -d "{\"repo\":\"$repo\"}"
  echo
}

lite_verify() { # repo -> sets LITE_OUT + LITE_TOKEN_OUT (call directly, not in $())
  LITE_OUT="$(curl -s -X POST "$API/api/lite/verify" -H 'content-type: application/json' \
    -d "{\"githubLogin\":\"testowner\",\"repo\":\"$1\",\"wallet\":\"$RECIPIENT\",\"chain\":\"base\"}")"
  echo "$LITE_OUT"
  LITE_TOKEN_OUT="$(printf '%s' "$LITE_OUT" | python3 -c "import json,sys;print(json.load(sys.stdin).get('verificationToken',''))" 2>/dev/null || true)"
}

prepare_lock() { # repo token [countMode]
  curl -s -X POST "$API/api/agent/prepare-lock" -H 'content-type: application/json' \
    -H "x-wallet-address: $RECIPIENT" \
    -d "{\"repo\":\"$1\",\"token\":\"$PTK\",\"amount\":\"10\",\"chain\":\"base\",\"totalPushes\":${LITE_TOTAL_PUSHES:-2},\"pushesPerMilestone\":1,\"verificationToken\":\"$2\"${3:+,\"countMode\":\"$3\"}}"
}

confirm_lock() { # repo token txhash [countMode]
  curl -s -X POST "$API/api/agent/confirm-lock" -H 'content-type: application/json' \
    -H "x-wallet-address: $RECIPIENT" \
    -d "{\"repo\":\"$1\",\"lockTxHash\":\"$3\",\"verificationToken\":\"$2\"${4:+,\"countMode\":\"$4\"}}"
}

lock_on_chain() { # repo -> prints LOCK_TX
  local out
  out="$(LOCK_REPO="$1" LOCK_AMOUNT=10 LOCK_TOTAL_PUSHES="${LITE_TOTAL_PUSHES:-2}" npx hardhat run --config hardhat.local.config.ts --network localhost tests/e2e/lock-for-repo.ts)"
  echo "$out" | grep -o 'LOCK_TX=0x[0-9a-f]*' | cut -d= -f2
}

grant_status() { # repo
  curl -s "$API/api/vesting/lock/$1"
}

wait_count() { # repo expected-count tries
  local repo="$1" want="$2" tries="${3:-20}" n=""
  for _ in $(seq 1 "$tries"); do
    n="$(grant_status "$repo" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('progress',{}).get('verifiedPushCount',''))" 2>/dev/null || echo "")"
    if [ "$n" = "$want" ]; then echo "count=$n"; return 0; fi
    sleep 1
  done
  echo "count stuck at '$n' (wanted $want)"; return 1
}
