#!/usr/bin/env bash
# CONNECT LITE — sweep suite (design §8, §13.2): the reconciliation
# sweep on a 1s cadence (LITE_SWEEP_INTERVAL_MS=1000).
#   (a) a missed push is reconciled, stamped via "sweep" at its own
#       commit timestamp
#   (b) a 40-minute-spaced backlog counts in order (timestamp-faithful)
#   (c) a candidate inside the cooldown window with a small diff is
#       DEFERRED (base does not advance) — and counts once its diff
#       clears the cooldown bypass
#   (d) a rejected push is evaluated once, never re-evaluated
#   (e) a history rewrite evaluates the new head alone
#   (f) 24h+ of bell silence -> stale (bell-silence)
#   (g) proof file missing on two consecutive sweeps -> revoked
set -u
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
LOG="$ROOT/tests/e2e/lite-sweep-output.log"
: > "$LOG"
exec > >(tee -a "$LOG") 2>&1
source tests/e2e/lite-common.sh

boot_stack 0 1000

sha() { python3 -c "print('$1'*20)"; }
GEN="$(sha e0)"
C1="$(sha e1)"
C2="$(sha e2)"
C3="$(sha e3)"
C4="$(sha e4)"
C5="$(sha e5)"
NEWROOT="$(sha e9)"

lite_state() { # repo -> connection state (+reason)
  curl -s "$API/api/lite/status?repo=$1" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('state',''), d.get('staleReason',''))"
}
wait_state() { # repo want tries
  local got=""
  for _ in $(seq 1 "${3:-15}"); do
    got="$(lite_state "$1")"
    if [ "$got" = "$2" ]; then echo "state: $got"; return 0; fi
    sleep 1
  done
  echo "state stuck at '$got' (wanted '$2')"; return 1
}

echo "=== setup: testowner/sweeprepo with a lite grant ==="
export LITE_TOTAL_PUSHES=10
REPO="testowner/sweeprepo"
repo_meta "$REPO" 990021
set_commits "$REPO" "$GEN:-:2026-11-30T00:00:00Z:0:gen"
connect_repo "$REPO"
lite_verify "$REPO"
OUT="$(prepare_lock "$REPO" "$LITE_TOKEN_OUT")"
check "prepare ok" "$OUT" '"ok":true'
LOCK_TX="$(lock_on_chain "$REPO")"
OUT="$(confirm_lock "$REPO" "$LITE_TOKEN_OUT" "$LOCK_TX")"
check "confirm ok" "$OUT" '"ok":true'

echo "=== (a) missed push reconciled by the sweep ==="
set_commits "$REPO" "$C1:$GEN:2026-12-01T08:00:00Z:55:s1" "$GEN:-:2026-11-30T00:00:00Z:0:gen"
wait_count "$REPO" 1 25 || note_fail
OUT="$(grant_status "$REPO")"
check "swept entry stamped via sweep" "$OUT" '"via":"sweep"'
C1_TS="$(python3 -c "import datetime;print(int(datetime.datetime(2026,12,1,8,0,tzinfo=datetime.timezone.utc).timestamp()*1000))")"
check "swept entry carries the commit timestamp" "$OUT" "\"ts\":$C1_TS"

echo "=== (b) 40-minute-spaced backlog counts in order ==="
set_commits "$REPO" \
  "$C3:$C2:2026-12-02T08:40:00Z:10:s3" \
  "$C2:$C1:2026-12-01T08:40:00Z:10:s2" \
  "$C1:$GEN:2026-12-01T08:00:00Z:55:s1" \
  "$GEN:-:2026-11-30T00:00:00Z:0:gen"
wait_count "$REPO" 3 25 || note_fail

echo "=== (c) in-cooldown small candidate is deferred, then counts when big ==="
set_commits "$REPO" \
  "$C4:$C3:2026-12-02T09:00:00Z:10:s4" \
  "$C3:$C2:2026-12-02T08:40:00Z:10:s3" \
  "$C2:$C1:2026-12-01T08:40:00Z:10:s2" \
  "$C1:$GEN:2026-12-01T08:00:00Z:55:s1" \
  "$GEN:-:2026-11-30T00:00:00Z:0:gen"
sleep 5
OUT="$(grant_status "$REPO")"
N="$(printf '%s' "$OUT" | python3 -c "import json,sys;print(json.load(sys.stdin)['progress']['verifiedPushCount'])")"
[ "$N" = "3" ] && PASS=$((PASS + 1)) && echo "  PASS: deferred candidate not counted (count still 3)" || { echo "  FAIL: count=$N, expected 3 (deferral)"; note_fail; }
set_commits "$REPO" \
  "$C4:$C3:2026-12-02T09:00:00Z:55:s4" \
  "$C3:$C2:2026-12-02T08:40:00Z:10:s3" \
  "$C2:$C1:2026-12-01T08:40:00Z:10:s2" \
  "$C1:$GEN:2026-12-01T08:00:00Z:55:s1" \
  "$GEN:-:2026-11-30T00:00:00Z:0:gen"
wait_count "$REPO" 4 25 || note_fail

echo "=== (d) a rejected push is evaluated exactly once ==="
set_commits "$REPO" \
  "$C5:$C4:2026-12-02T10:30:00Z:30:s5-docs" \
  "$C4:$C3:2026-12-02T09:00:00Z:55:s4" \
  "$C3:$C2:2026-12-02T08:40:00Z:10:s3" \
  "$C2:$C1:2026-12-01T08:40:00Z:10:s2" \
  "$C1:$GEN:2026-12-01T08:00:00Z:55:s1" \
  "$GEN:-:2026-11-30T00:00:00Z:0:gen"
sleep 6
OUT="$(grant_status "$REPO")"
N="$(printf '%s' "$OUT" | python3 -c "import json,sys;print(json.load(sys.stdin)['progress']['verifiedPushCount'])")"
[ "$N" = "4" ] && PASS=$((PASS + 1)) && echo "  PASS: rejected candidate did not count" || { echo "  FAIL: count=$N, expected 4"; note_fail; }
ENTRIES="$(printf '%s' "$OUT" | python3 -c "import json,sys;d=json.load(sys.stdin);print(sum(1 for e in d['recentPushes'] if e.get('sha')=='$C5'))")"
[ "$ENTRIES" = "1" ] && PASS=$((PASS + 1)) && echo "  PASS: rejected candidate recorded exactly once" || { echo "  FAIL: $ENTRIES log entries for the rejected sha, expected 1"; note_fail; }

echo "=== (e) history rewrite: the new head is evaluated alone ==="
set_commits "$REPO" "$NEWROOT:-:2026-12-03T11:00:00Z:55:s9"
wait_count "$REPO" 5 25 || note_fail

echo "=== (f) bell silence -> stale ==="
SILENT="testowner/silentpo"
OLD_DATE="$(python3 -c "import datetime;print((datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=2)).strftime('%Y-%m-%dT%H:%M:%SZ'))")"
repo_meta "$SILENT" 990022
set_commits "$SILENT" "$(sha f0):-:$OLD_DATE:0:gen"
connect_repo "$SILENT"
wait_state "$SILENT" "stale bell-silence" 20 || note_fail

echo "=== (g) proof missing twice -> revoked ==="
PROOFREPO="testowner/proofrepo"
repo_meta "$PROOFREPO" 990023
set_commits "$PROOFREPO" "$(sha f1):-:2026-12-01T00:00:00Z:0:gen"
connect_repo "$PROOFREPO"
fx contents "{\"repo\":\"$PROOFREPO\",\"path\":\".proofofdev/connect.json\",\"content\":null}"
wait_state "$PROOFREPO" "stale proof-missing" 20 || note_fail
wait_state "$PROOFREPO" "revoked proof-missing" 25 || note_fail

echo
echo "LITE-SWEEP FINAL: $PASS PASS / $FAILURES FAIL"
[ "$FAILURES" -eq 0 ]
