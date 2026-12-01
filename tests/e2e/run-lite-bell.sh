#!/usr/bin/env bash
# CONNECT LITE — bell suite (design §3, §4, §5.4, §13.2):
#   - a real HMAC-signed bell counts a push end to end (via "lite")
#   - forged signature -> 401 and NO GitHub read is needed to refuse
#   - stale bell -> LITE_BELL_STALE; replayed run -> deduped
#   - per-connection rate limit trips at the burst boundary
#   - a tag bell on a pushes-mode repo is ignored; a branch bell on
#     a releases-mode repo is ignored; a tag bell counts a release
#   - Appendix C1: a completed FAILURE check run named
#     "proofofdev-ring" does NOT move the CI gate (name exclusion)
set -u
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
LOG="$ROOT/tests/e2e/lite-bell-output.log"
: > "$LOG"
exec > >(tee -a "$LOG") 2>&1
source tests/e2e/lite-common.sh

boot_stack 0 21600000

sha() { python3 -c "print('$1'*20)"; }
GEN="$(sha e6)"
C1="$(sha e7)"
C2="$(sha e8)"
GEN2="$(sha f2)"
T1="$(sha f3)"

bell() { # repo conn secret ref before after runid [extra env as k=v...]
  local repo="$1" conn="$2" key="$3" ref="$4" before="$5" after="$6" runid="$7"
  shift 7
  env LITE_SECRET="$key" LITE_CONN="$conn" LITE_REPO="$repo" LITE_REF="$ref" \
    LITE_BEFORE="$before" LITE_AFTER="$after" LITE_RUN_ID="$runid" "$@" \
    node tests/e2e/lite-bell.mjs
}

echo "=== setup: pushes-mode repo testowner/bellrepo ==="
REPO="testowner/bellrepo"
repo_meta "$REPO" 990011
set_commits "$REPO" "$GEN:-:2026-12-01T00:00:00Z:0:gen"
connect_repo "$REPO"
CONN_A="$LITE_CONN_OUT"; KEY_A="$LITE_SECRET_OUT"
echo "conn=$CONN_A"
lite_verify "$REPO"
OUT="$(prepare_lock "$REPO" "$LITE_TOKEN_OUT")"
check "prepare ok" "$OUT" '"ok":true'
LOCK_TX="$(lock_on_chain "$REPO")"
OUT="$(confirm_lock "$REPO" "$LITE_TOKEN_OUT" "$LOCK_TX")"
check "confirm ok" "$OUT" '"ok":true'

echo "=== 1. a signed bell counts the push ==="
set_commits "$REPO" "$C1:$GEN:2026-12-01T01:00:00Z:55:b1" "$GEN:-:2026-12-01T00:00:00Z:0:gen"
OUT="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/heads/main" "$GEN" "$C1" 101)"
echo "$OUT"
check "bell accepted" "$OUT" '"via":"lite"'
wait_count "$REPO" 1 || note_fail
OUT="$(grant_status "$REPO")"
check "log entry stamped via lite" "$OUT" '"via":"lite"'

echo "=== 2. forged signature -> 401, nothing counted ==="
OUT="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/heads/main" "$GEN" "$C1" 102 LITE_SIG=0000000000000000000000000000000000000000000000000000000000000000)"
echo "$OUT"
check "forged bell 401" "$OUT" 'HTTP 401'
check "forged bell code" "$OUT" 'LITE_BELL_BAD_CREDENTIAL'

echo "=== 3. stale bell -> LITE_BELL_STALE ==="
OUT="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/heads/main" "$GEN" "$C1" 103 LITE_SENTAT=2020-01-01T00:00:00.000Z)"
echo "$OUT"
check "stale bell refused" "$OUT" 'LITE_BELL_STALE'

echo "=== 4. replayed run -> deduped ==="
OUT="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/heads/main" "$GEN" "$C1" 101)"
echo "$OUT"
check "replay deduped" "$OUT" '"deduped":true'

echo "=== 5. tag bell on a pushes-mode repo is ignored ==="
OUT="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/tags/v1.0.0" "$GEN" "$C1" 104)"
echo "$OUT"
check "tag bell ignored" "$OUT" '"ignored":true'

echo "=== 6. rate limit: burst of duplicate bells trips at 12 ==="
LAST=""
for i in $(seq 201 213); do
  LAST="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/heads/main" "$C1" "$C1" "$i")"
done
echo "$LAST"
check "rate limit trips" "$LAST" 'LITE_BELL_RATE_LIMITED'

echo "=== 7. Appendix C1: a failed proofofdev-ring run does not move the CI gate ==="
fx check-runs "{\"repo\":\"$REPO\",\"sha\":\"$C2\",\"runs\":[{\"id\":9,\"name\":\"proofofdev-ring\",\"status\":\"completed\",\"conclusion\":\"failure\"}]}"
set_commits "$REPO" "$C2:$C1:2026-12-01T02:00:00Z:55:b2" "$C1:$GEN:2026-12-01T01:00:00Z:55:b1" "$GEN:-:2026-12-01T00:00:00Z:0:gen"
OUT="$(bell "$REPO" "$CONN_A" "$KEY_A" "refs/heads/main" "$C1" "$C2" 301)"
echo "$OUT"
wait_count "$REPO" 2 90 || note_fail
OUT="$(grant_status "$REPO")"
check "ring-shadowed push counted with ciStatus none" "$OUT" '"ci":{"status":"none"}'

echo "=== setup: releases-mode repo testowner/bellrel ==="
REL="testowner/bellrel"
repo_meta "$REL" 990012
set_commits "$REL" "$GEN2:-:2026-12-01T00:00:00Z:0:gen"
connect_repo "$REL"
CONN_B="$LITE_CONN_OUT"; KEY_B="$LITE_SECRET_OUT"
lite_verify "$REL"
OUT="$(prepare_lock "$REL" "$LITE_TOKEN_OUT" releases)"
check "prepare releases ok" "$OUT" '"countMode":"releases"'
LOCK_TX="$(lock_on_chain "$REL")"
OUT="$(confirm_lock "$REL" "$LITE_TOKEN_OUT" "$LOCK_TX" releases)"
check "confirm releases ok" "$OUT" '"ok":true'

echo "=== 8. branch bell on a releases-mode repo is ignored ==="
set_commits "$REL" "$T1:$GEN2:2026-12-01T03:00:00Z:55:t1" "$GEN2:-:2026-12-01T00:00:00Z:0:gen"
OUT="$(bell "$REL" "$CONN_B" "$KEY_B" "refs/heads/main" "$GEN2" "$T1" 401)"
echo "$OUT"
check "branch bell ignored on releases repo" "$OUT" '"ignored":true'

echo "=== 9. tag bell counts the release ==="
fx tags "{\"repo\":\"$REL\",\"tags\":[{\"name\":\"v1.0.0\",\"sha\":\"$T1\"}]}"
OUT="$(bell "$REL" "$CONN_B" "$KEY_B" "refs/tags/v1.0.0" "$GEN2" "$T1" 402)"
echo "$OUT"
check "tag bell accepted" "$OUT" '"accepted":true'
wait_count "$REL" 1 90 || note_fail
OUT="$(grant_status "$REL")"
check "release event recorded" "$OUT" '"event":{"kind":"release","tag":"v1.0.0"}'

echo
echo "LITE-BELL FINAL: $PASS PASS / $FAILURES FAIL"
[ "$FAILURES" -eq 0 ]
