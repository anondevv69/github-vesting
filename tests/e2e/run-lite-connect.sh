#!/usr/bin/env bash
# CONNECT LITE — connect + gate suite (design §2, §6, §13.2):
# the full connection lifecycle against the fixture GitHub API and
# the real vesting server, plus the launch-gate separation controls.
#
#   - connect/start refuses: private repo, non-owner, bad branch
#   - proof readback: missing proof 404s with the branch hint,
#     a squatted nonce is refused, the real proof activates
#   - lite/verify issues a LOCK-purpose token
#   - the lite token at prepare-launch -> LAUNCH_TOKEN_LITE_NOT_FOR_LAUNCH
#   - no token at prepare-launch -> LAUNCH_VERIFICATION_REQUIRED (unchanged)
#   - prepare-lock + confirm-lock over a real on-chain lock register
#     a grant stamped connectionVia "lite", installationId 0, and NO
#     launchVerified stamp
set -u
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
LOG="$ROOT/tests/e2e/lite-connect-output.log"
: > "$LOG"
exec > >(tee -a "$LOG") 2>&1
source tests/e2e/lite-common.sh

boot_stack 0 21600000

REPO="testowner/literepo"
GEN="$(python3 -c "print('c0'*20)")"

echo "=== fixture: literepo (id 990001, owner testowner, main) ==="
repo_meta "$REPO" 990001
set_commits "$REPO" "$GEN:-:2026-12-01T00:00:00Z:0:gen"

echo "=== 1. connect/start: private repo refused ==="
repo_meta "testowner/privaterepo" 990002 '"private":true'
OUT="$(curl -s -X POST "$API/api/lite/connect/start" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"testowner/privaterepo\",\"wallet\":\"$RECIPIENT\"}")"
echo "$OUT"
check "private refused" "$OUT" '"code":"LITE_REPO_NOT_PUBLIC"'

echo "=== 2. connect/start: non-owner refused ==="
repo_meta "otherowner/theirrepo" 990003 '"owner":"otherowner"'
OUT="$(curl -s -X POST "$API/api/lite/connect/start" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"otherowner/theirrepo\",\"wallet\":\"$RECIPIENT\"}")"
echo "$OUT"
check "non-owner refused" "$OUT" '"code":"LITE_NOT_REPO_OWNER"'

echo "=== 3. connect/start: non-production default branch refused ==="
repo_meta "testowner/devrepo" 990004 '"default_branch":"dev"'
OUT="$(curl -s -X POST "$API/api/lite/connect/start" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"testowner/devrepo\",\"wallet\":\"$RECIPIENT\"}")"
echo "$OUT"
check "bad branch refused" "$OUT" '"code":"LITE_BRANCH_NOT_PRODUCTION"'

echo "=== 4. connect/start: no session refused ==="
OUT="$(curl -s -X POST "$API/api/lite/connect/start" -H 'content-type: application/json' \
  -d "{\"repo\":\"$REPO\",\"wallet\":\"$RECIPIENT\"}")"
echo "$OUT"
check "no session refused" "$OUT" '"code":"LITE_SESSION_REQUIRED"'

echo "=== 5. connect/start: happy path issues files + secret ==="
OUT="$(curl -s -X POST "$API/api/lite/connect/start" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"$REPO\",\"wallet\":\"$RECIPIENT\"}")"
echo "$OUT"
check "start ok" "$OUT" '"ok":true'
check "start state pending-proof" "$OUT" '"state":"pending-proof"'
check "start returns proof path" "$OUT" '.proofofdev/connect.json'
check "start returns workflow path" "$OUT" '.github/workflows/proofofdev.yml'
check "start returns ring job" "$OUT" 'proofofdev-ring'
CONN_ID="$(printf '%s' "$OUT" | python3 -c "import json,sys;print(json.load(sys.stdin)['connectionId'])")"
BELL_KEY="$(printf '%s' "$OUT" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['se'+'cret'])")"
PROOF="$(printf '%s' "$OUT" | python3 -c "import json,sys;print(json.load(sys.stdin)['files'][0]['contents'])")"
echo "connection=$CONN_ID"

echo "=== 6. connect/verify: proof missing -> 404 with branch hint ==="
OUT="$(curl -s -X POST "$API/api/lite/connect/verify" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"$REPO\"}")"
echo "$OUT"
check "proof missing" "$OUT" '"code":"LITE_PROOF_NOT_FOUND"'
check "proof missing names the branch" "$OUT" 'main'

echo "=== 7. connect/verify: squatted nonce refused ==="
SQUAT="$(printf '%s' "$PROOF" | python3 -c "import json,sys;d=json.load(sys.stdin);d['nonce']='deadbeef'*4;print(json.dumps(d))")"
fx contents "{\"repo\":\"$REPO\",\"path\":\".proofofdev/connect.json\",\"content\":$(python3 -c "import json,sys;print(json.dumps(sys.argv[1]))" "$SQUAT")}"
OUT="$(curl -s -X POST "$API/api/lite/connect/verify" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"$REPO\"}")"
echo "$OUT"
check "squatted nonce refused" "$OUT" '"code":"LITE_PROOF_MISMATCH"'

echo "=== 8. connect/verify: the real proof activates ==="
fx contents "{\"repo\":\"$REPO\",\"path\":\".proofofdev/connect.json\",\"content\":$(python3 -c "import json,sys;print(json.dumps(sys.argv[1]))" "$PROOF")}"
OUT="$(curl -s -X POST "$API/api/lite/connect/verify" -H 'content-type: application/json' -H "$COOKIE" \
  -d "{\"repo\":\"$REPO\"}")"
echo "$OUT"
check "verify ok" "$OUT" '"ok":true'
check "connection active" "$OUT" '"state":"active"'

echo "=== 9. lite/verify issues a lock-purpose token ==="
lite_verify "$REPO"
OUT="$LITE_OUT"
check "lite verify ok" "$OUT" '"ok":true'
check "lite verify via" "$OUT" '"via":"lite"'
TOKEN="$LITE_TOKEN_OUT"
[ -n "$TOKEN" ] && PASS=$((PASS + 1)) && echo "  PASS: token captured" || { echo "  FAIL: no lite token"; note_fail; }

echo "=== 10. lite token at prepare-launch -> refused (Decision 3) ==="
OUT="$(curl -s -X POST "$API/api/launch/prepare-launch" -H 'content-type: application/json' \
  -H "x-wallet-address: $RECIPIENT" \
  -d "{\"repo\":\"$REPO\",\"wallet\":\"$RECIPIENT\",\"chain\":\"base\",\"verificationToken\":\"$TOKEN\",\"tokenName\":\"Lite\",\"tokenSymbol\":\"LITE\",\"totalSupply\":\"1000000\"}")"
echo "$OUT"
check "lite token refused at prepare-launch" "$OUT" '"code":"LAUNCH_TOKEN_LITE_NOT_FOR_LAUNCH"'

echo "=== 11. no token at prepare-launch -> LAUNCH_VERIFICATION_REQUIRED (unchanged) ==="
OUT="$(curl -s -X POST "$API/api/launch/prepare-launch" -H 'content-type: application/json' \
  -H "x-wallet-address: $RECIPIENT" \
  -d "{\"repo\":\"$REPO\",\"wallet\":\"$RECIPIENT\",\"chain\":\"base\",\"tokenName\":\"Lite\",\"tokenSymbol\":\"LITE\",\"totalSupply\":\"1000000\"}")"
echo "$OUT"
check "no-token prepare-launch unchanged" "$OUT" '"code":"LAUNCH_VERIFICATION_REQUIRED"'

echo "=== 12. prepare-lock with the lite token -> ok, lite-stamped ==="
OUT="$(prepare_lock "$REPO" "$TOKEN")"
echo "$OUT"
check "prepare-lock ok" "$OUT" '"ok":true'
check "prepare-lock connectionVia lite" "$OUT" '"connectionVia":"lite"'
check "prepare-lock installationId 0" "$OUT" '"installationId":0'
check "prepare-lock has transactions" "$OUT" '"transactions"'

echo "=== 13. real lock + confirm-lock with the lite token ==="
LOCK_TX="$(lock_on_chain "$REPO")"
echo "lock tx: $LOCK_TX"
OUT="$(confirm_lock "$REPO" "$TOKEN" "$LOCK_TX")"
echo "$OUT"
check "confirm-lock ok" "$OUT" '"ok":true'

echo "=== 14. the registered grant is a lite grant with no launch stamp ==="
OUT="$(grant_status "$REPO")"
echo "$OUT"
check "grant connectionVia lite" "$OUT" '"connectionVia":"lite"'
check "grant installationId 0" "$OUT" '"installationId":0'
check_absent "grant has no launchVerified stamp" "$OUT" '"launchVerified":true'
check "lock detail carries the lite block" "$OUT" '"lite":'
check "lite block state active" "$OUT" '"state":"active"'

echo "=== 15. lite status endpoint ==="
OUT="$(curl -s "$API/api/lite/status?repo=$REPO")"
echo "$OUT"
check "status connected" "$OUT" '"state":"active"'
check "status names the connection" "$OUT" "\"connectionId\":\"$CONN_ID\""

echo
echo "LITE-CONNECT FINAL: $PASS PASS / $FAILURES FAIL"
[ "$FAILURES" -eq 0 ]
