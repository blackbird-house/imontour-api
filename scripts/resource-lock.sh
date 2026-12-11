#!/usr/bin/env bash
# One lock for a shared, heavy resource that every session on this machine uses (a simulator, a
# test database, a docker stack). Name it with RESOURCE_LOCK_NAME (default: <repo>-shared).
#
#   resource-lock.sh acquire [--owner TAG/ID] [--pid N] [--wait-limit SECONDS]
#                                          wait for the lock, then take it and write `owner`
#   resource-lock.sh release [--pid N] [--force]
#                                          free it (only its holder, unless --force)
#   resource-lock.sh status                     who holds it, pid alive or not, age, stale or not
#   resource-lock.sh holding [--pid N]          exit 0 when the lock is held by that pid
#   resource-lock.sh run [--owner TAG/ID] [--wait-limit SECONDS] -- COMMAND...
#                                          acquire, run the command, release (also on a failure
#                                          or a kill); exits with the command's exit code
#   resource-lock.sh --self-test                prove it works, with a temporary lock path
#
# The lock is the directory ~/.cache/resource-locks/<RESOURCE_LOCK_NAME>.lock, in a folder only you
# can write (`mkdir` is atomic, so two sessions can never both take it). A lock path that is a
# symlink or owned by someone else is refused. `owner` inside it reads `<tag>/<id> pid=<pid> <epoch seconds>`.
# --pid is the process whose life the lock follows (default: the caller's shell, $PPID; `run`
# uses its own pid). A bare acquire/release is only safe from one long-lived shell or with an
# explicit long-lived --pid; from separate short-lived tool calls use `run --`. Waiting retries every 60 seconds and runs `scripts/autopilot.sh check` on each
# retry. --wait-limit defaults to 90 minutes.
#
# A lock is stale when its owner pid is dead, it is more than 2 hours old, or it has no `owner`
# after a minute. A lock with no `owner` and under a minute old is being taken, not stale. A stale
# lock is reported and never removed here: the user decides (`release --force`).
#
# Exit codes: 0 done; 1 command failed or lock is held (status); 2 bad usage; 3 gave up after the
# wait limit (tell the user); 4 the autopilot is paused, nothing taken; 5 stale (status).
# RESOURCE_LOCK_HELD=1 (set by `run` for its command) makes acquire, release and run do
# nothing to the lock, so a nested call does not deadlock.
# Test hooks: RESOURCE_LOCK_DIR, RESOURCE_LOCK_POLL, RESOURCE_LOCK_AUTOPILOT.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Named after the main clone (not the worktree), so every worktree of one repo shares one lock.
common_dir="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
if [[ -n "$common_dir" ]]; then repo_name="$(basename "$(dirname "$common_dir")")"; else repo_name="$(basename "$PWD")"; fi
# A per-user folder, not the shared /tmp: nobody else can plant or swap the lock there.
lock_root="${RESOURCE_LOCK_ROOT:-$HOME/.cache/resource-locks}"
LOCK="${RESOURCE_LOCK_DIR:-$lock_root/${RESOURCE_LOCK_NAME:-$repo_name-shared}.lock}"
if [[ -z "${RESOURCE_LOCK_DIR:-}" ]]; then mkdir -p "$lock_root" 2> /dev/null && chmod 700 "$lock_root" 2> /dev/null; fi
if [[ -L "$LOCK" ]] || { [[ -e "$LOCK" ]] && [[ ! -O "$LOCK" ]]; }; then
    echo "resource-lock: $LOCK is a symlink or not owned by $(id -un); refusing to use it" >&2
    exit 2
fi
POLL="${RESOURCE_LOCK_POLL:-60}"
AUTOPILOT="${RESOURCE_LOCK_AUTOPILOT:-$here/autopilot.sh}"
default_wait_limit=$((90 * 60))
stale_after=$((2 * 60 * 60))
young=60

usage() { sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
die() { echo "resource-lock: $*" >&2; exit 2; }

now() { date +%s; }
mtime() { stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null; }
human() {
    local s="$1"
    if ((s >= 3600)); then echo "$((s / 3600))h$(((s % 3600) / 60))m"
    elif ((s >= 60)); then echo "$((s / 60))m"
    else echo "${s}s"; fi
}
pid_alive() { ps -p "$1" > /dev/null 2>&1; }
owner_pid() { sed -n 's/.* pid=\([0-9][0-9]*\) .*/\1/p' <<< "$1"; }

# Fills S_STATE (free | held | stale), S_REASON, S_OWNER, S_PID, S_AGE from the lock on disk.
lock_state() {
    S_STATE=free S_REASON="" S_OWNER="" S_PID="" S_AGE=0
    [[ -d "$LOCK" ]] || return 0
    local t; t="$(now)"
    if [[ -f "$LOCK/owner" ]]; then
        S_OWNER="$(head -1 "$LOCK/owner")"
        S_PID="$(owner_pid "$S_OWNER")"
        local epoch="${S_OWNER##* }"
        if ! [[ "$epoch" =~ ^[0-9]+$ ]]; then
            epoch="$(mtime "$LOCK")"
            [[ "$epoch" =~ ^[0-9]+$ ]] || { S_STATE=free S_OWNER="" S_PID=""; return 0; }   # vanished meanwhile
        fi
        S_AGE=$((t - epoch))
        ((S_AGE < 0)) && S_AGE=0
        S_STATE=held
        if [[ -z "$S_PID" ]]; then S_STATE=stale S_REASON="the owner line is unreadable"
        elif ! pid_alive "$S_PID"; then S_STATE=stale S_REASON="owner pid $S_PID is dead"
        elif ((S_AGE > stale_after)); then S_STATE=stale S_REASON="older than 2 hours"
        fi
    else
        local m; m="$(mtime "$LOCK")"
        [[ "$m" =~ ^[0-9]+$ ]] || return 0   # released between the check and the stat: free
        S_AGE=$((t - m))
        ((S_AGE < 0)) && S_AGE=0
        S_STATE=held S_REASON="being taken"
        if ((S_AGE >= young)); then S_STATE=stale S_REASON="no owner written after $(human "$S_AGE")"; fi
    fi
}

describe() {
    case "$S_STATE" in
        free) echo "free" ;;
        held) echo "held by ${S_OWNER:-(unknown)} (pid ${S_PID:-?} alive), age $(human "$S_AGE")${S_REASON:+, $S_REASON}" ;;
        stale) echo "STALE: $S_REASON. Holder ${S_OWNER:-(none)}, age $(human "$S_AGE"). Not removed; ask the user, then 'release --force'." ;;
    esac
}

cmd_status() {
    lock_state
    describe
    case "$S_STATE" in free) return 0 ;; held) return 1 ;; stale) return 5 ;; esac
}

# True when the autopilot is running (or absent).
autopilot_running() {
    [[ -x "$AUTOPILOT" ]] || return 0
    "$AUTOPILOT" check > /dev/null 2>&1
    [[ $? -ne 1 ]]
}

TOOK=0
try_take() {
    mkdir "$LOCK" 2> /dev/null || return 1
    TOOK=1
    printf '%s\n' "$1" > "$LOCK/owner.tmp" && mv "$LOCK/owner.tmp" "$LOCK/owner" && return 0
    TOOK=0
    return 1
}

# acquire_wait ID PID LIMIT. Returns 0 taken, 3 wait limit, 4 autopilot paused.
acquire_wait() {
    local id="$1" pid="$2" limit="$3" start elapsed remaining nap attempt=0 last=""
    start="$(now)"
    while :; do
        if ((attempt > 0)) && ! autopilot_running; then
            echo "resource-lock: the autopilot is paused; not waiting, lock not taken." >&2
            return 4
        fi
        if try_take "$id pid=$pid $(now)"; then
            echo "resource-lock: acquired as $id (pid $pid)." >&2
            return 0
        fi
        attempt=$((attempt + 1))
        elapsed=$(($(now) - start))
        if ((elapsed >= limit)); then
            echo "resource-lock: waited $(human "$elapsed") for the lock $LOCK; giving up without taking it. Tell the user." >&2
            lock_state; echo "resource-lock: $(describe)" >&2
            return 3
        fi
        lock_state
        if [[ "$S_STATE|$S_OWNER" != "$last" ]]; then
            last="$S_STATE|$S_OWNER"
            echo "resource-lock: waiting, $(describe)" >&2
        fi
        remaining=$((limit - elapsed)); nap="$POLL"
        [[ "$POLL" =~ ^[0-9]+$ ]] && ((POLL > remaining)) && nap="$remaining"
        sleep "$nap"
    done
}

# Removes the lock when it is held by PID (or FORCE=1). Prints what it did.
release_lock() {
    local pid="$1" force="$2"
    if [[ ! -d "$LOCK" ]]; then echo "resource-lock: not held." >&2; return 0; fi
    lock_state
    if [[ "$force" != 1 && ( -z "$S_OWNER" || "$S_PID" != "$pid" ) ]]; then
        echo "resource-lock: held by ${S_OWNER:-an owner not written yet}, not by pid $pid; not releasing (use --force if the user said so)." >&2
        return 1
    fi
    rm -f "$LOCK/owner" "$LOCK/owner.tmp"
    if ! rmdir "$LOCK" 2> /dev/null; then echo "resource-lock: $LOCK holds unexpected files; left in place." >&2; return 1; fi
    echo "resource-lock: released." >&2
}

default_id() { printf 'adhoc/%s' "$(git branch --show-current 2> /dev/null | tr -c 'A-Za-z0-9._/-\n' '-')"; }

# Shared option parsing. Sets O_ID, O_PID, O_LIMIT, O_FORCE and REST (after --).
parse() {
    O_ID="${RESOURCE_LOCK_OWNER:-$(default_id)}" O_PID="$PPID" O_LIMIT="$default_wait_limit" O_FORCE=0 REST=()
    while (($#)); do
        case "$1" in
            --owner) [[ $# -ge 2 ]] || die "--owner needs a value"; O_ID="$2"; shift 2 ;;
            --pid) [[ "${2:-}" =~ ^[0-9]+$ ]] || die "--pid needs a number"; O_PID="$2"; shift 2 ;;
            --wait-limit) [[ "${2:-}" =~ ^[0-9]+$ ]] || die "--wait-limit needs seconds"; O_LIMIT="$2"; shift 2 ;;
            --force) O_FORCE=1; shift ;;
            --) shift; REST=("$@"); break ;;
            *) die "unknown argument: $1" ;;
        esac
    done
    [[ "$O_ID" != *[[:space:]]* && -n "$O_ID" ]] || die "--owner must be one word like tag/id"
}

cmd_acquire() {
    parse "$@"
    if [[ "${RESOURCE_LOCK_HELD:-}" == 1 ]]; then echo "resource-lock: already held by a parent run; nothing to do." >&2; return 0; fi
    acquire_wait "$O_ID" "$O_PID" "$O_LIMIT"
}

cmd_release() {
    parse "$@"
    if [[ "${RESOURCE_LOCK_HELD:-}" == 1 ]]; then return 0; fi
    release_lock "$O_PID" "$O_FORCE"
}

cmd_holding() {
    parse "$@"
    lock_state
    [[ "$S_STATE" != free && "$S_PID" == "$O_PID" ]]
}

descendants() { local c; for c in $(pgrep -P "$1" 2> /dev/null); do echo "$c"; descendants "$c"; done; }

cmd_run() {
    parse "$@"
    ((${#REST[@]})) || die "run needs a command after --"
    if [[ "${RESOURCE_LOCK_HELD:-}" == 1 ]]; then "${REST[@]}"; return $?; fi

    CHILD=""
    # Frees the lock if it is ours: its owner is this process, or it has no owner yet.
    run_release() {
        ((TOOK)) || return 0
        TOOK=0
        [[ -d "$LOCK" ]] || return 0
        if [[ ! -f "$LOCK/owner" || "$(owner_pid "$(head -1 "$LOCK/owner")")" == "$$" ]]; then
            rm -f "$LOCK/owner" "$LOCK/owner.tmp"; rmdir "$LOCK" 2> /dev/null
        fi
    }
    on_signal() {
        local code="$1" list i
        if [[ -n "$CHILD" ]]; then
            list="$CHILD $(descendants "$CHILD" | tr '\n' ' ')"
            kill -TERM $list 2> /dev/null
            for i in $(seq 1 20); do
                pid_alive "$CHILD" || break
                [[ "$(ps -o stat= -p "$CHILD" 2> /dev/null)" == Z* ]] && break
                sleep 0.5
            done
            kill -KILL $list $(descendants "$CHILD") 2> /dev/null
        fi
        run_release
        exit "$code"
    }
    trap run_release EXIT
    trap 'on_signal 130' INT
    trap 'on_signal 143' TERM
    trap 'on_signal 129' HUP
    acquire_wait "$O_ID" "$$" "$O_LIMIT" || return $?

    export RESOURCE_LOCK_HELD=1
    # Background plus wait, so a signal reaches the trap at once instead of after the command.
    "${REST[@]}" <&0 &
    CHILD=$!
    wait "$CHILD"
    local rc=$?
    CHILD=""
    return "$rc"
}

# ---------------------------------------------------------------------------------------------
cmd_self_test() {
    local me fail=0 rc out i
    TEST_TMP="$(mktemp -d "${TMPDIR:-/tmp}/sim-lock-test.XXXXXX")" || exit 2
    me="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
    trap 'kill $(jobs -p) 2> /dev/null; rm -rf "$TEST_TMP"' EXIT
    export RESOURCE_LOCK_DIR="$TEST_TMP/lock" RESOURCE_LOCK_POLL=0.2
    unset RESOURCE_LOCK_HELD
    # A fake autopilot: running unless the file "paused" exists.
    printf '#!/bin/sh\n[ -e "%s/paused" ] && exit 1\nexit 0\n' "$TEST_TMP" > "$TEST_TMP/autopilot.sh"
    chmod +x "$TEST_TMP/autopilot.sh"
    export RESOURCE_LOCK_AUTOPILOT="$TEST_TMP/autopilot.sh"
    ok() { printf 'ok    %s\n' "$1"; }
    bad() { printf 'FAIL  %s\n' "$1"; fail=1; }
    check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
    # Sets the lock's mtime back by $1 minutes (BSD and GNU date).
    backdate() { touch -t "$(date -v-"$1"M +%Y%m%d%H%M.%S 2> /dev/null || date -d "$1 minutes ago" +%Y%m%d%H%M.%S)" "$RESOURCE_LOCK_DIR"; }

    # 1. Free, then acquire writes the owner line.
    "$me" status > /dev/null; check "free lock: status exits 0" "[[ $? -eq 0 ]]"
    "$me" acquire --owner test/1 2> /dev/null; rc=$?
    check "acquire takes a free lock" "[[ $rc -eq 0 && -d '$RESOURCE_LOCK_DIR' ]]"
    check "owner reads '<tag>/<id> pid=<pid> <epoch>'" "[[ \"\$(cat '$RESOURCE_LOCK_DIR/owner')\" =~ ^test/1\ pid=[0-9]+\ [0-9]+\$ ]]"
    "$me" status > /dev/null; rc=$?
    check "held by a live pid: status exits 1, not stale" "[[ $rc -eq 1 ]]"
    check "holding finds the holder" "'$me' holding"

    # 2. Mutual exclusion and the wait limit.
    "$me" acquire --owner test/2 --wait-limit 1 2> /dev/null; rc=$?
    check "second acquire gives up with exit 3 at the wait limit" "[[ $rc -eq 3 ]]"
    check "...and the first holder still has the lock" "grep -q '^test/1 ' '$RESOURCE_LOCK_DIR/owner'"
    "$me" release --pid 1 2> /dev/null; rc=$?
    check "release by a different pid is refused" "[[ $rc -eq 1 && -d '$RESOURCE_LOCK_DIR' ]]"
    "$me" release 2> /dev/null; rc=$?
    check "release by the holder frees it" "[[ $rc -eq 0 && ! -d '$RESOURCE_LOCK_DIR' ]]"

    # 3. Six contenders: never two inside at once.
    : > "$TEST_TMP/done"; : > "$TEST_TMP/violations"
    for i in 1 2 3 4 5 6; do
        "$me" run --owner "test/c$i" -- sh -c "mkdir '$TEST_TMP/inside' 2> /dev/null || echo overlap >> '$TEST_TMP/violations'; sleep 0.3; rmdir '$TEST_TMP/inside'; echo $i >> '$TEST_TMP/done'" 2> /dev/null &
    done
    wait
    check "six runs all finish" "[[ \$(wc -l < '$TEST_TMP/done') -eq 6 ]]"
    check "...and never overlap" "[[ ! -s '$TEST_TMP/violations' ]]"
    check "...and the lock is free afterwards" "[[ ! -d '$RESOURCE_LOCK_DIR' ]]"

    # 4. run passes the exit code through and releases on failure.
    "$me" run -- sh -c 'exit 7' 2> /dev/null; rc=$?
    check "run returns the command's exit code (7)" "[[ $rc -eq 7 ]]"
    check "...and released after the failure" "[[ ! -d '$RESOURCE_LOCK_DIR' ]]"
    "$me" run -- true 2> /dev/null; rc=$?
    check "run returns 0 for a command that succeeds" "[[ $rc -eq 0 ]]"
    out="$("$me" run -- sh -c 'echo "held=$RESOURCE_LOCK_HELD"; cat' 2> /dev/null <<< "piped")"
    check "run sets RESOURCE_LOCK_HELD=1 and keeps stdin" "[[ \"\$out\" == *held=1* && \"\$out\" == *piped* ]]"

    # 5. Release on kill (TERM), the command's process dies too.
    "$me" run -- sleep 30.417 2> /dev/null &
    local runner=$!
    for i in $(seq 1 25); do [[ -f "$RESOURCE_LOCK_DIR/owner" ]] && break; sleep 0.2; done
    check "run holds the lock while its command runs" "'$me' holding --pid $runner"
    kill -TERM "$runner"; wait "$runner" 2> /dev/null; rc=$?
    check "killing run (TERM) releases the lock" "[[ ! -d '$RESOURCE_LOCK_DIR' && $rc -eq 143 ]]"
    check "...and stops its command" "! pgrep -f 'sleep 30.417' > /dev/null"

    # 6. Stale by a dead pid (run killed with -9 cannot clean up). Never removed.
    "$me" run -- sleep 31.417 2> /dev/null &
    runner=$!
    for i in $(seq 1 25); do [[ -f "$RESOURCE_LOCK_DIR/owner" ]] && break; sleep 0.2; done
    kill -KILL "$runner"; wait "$runner" 2> /dev/null; pkill -f 'sleep 31.417' 2> /dev/null; sleep 0.3
    out="$("$me" status 2> /dev/null)"; rc=$?
    check "dead owner pid: status says STALE (exit 5)" "[[ $rc -eq 5 && \"\$out\" == STALE*dead* ]]"
    "$me" acquire --owner test/3 --wait-limit 1 2> /dev/null; rc=$?
    check "a stale lock is not taken over (exit 3)..." "[[ $rc -eq 3 ]]"
    check "...and is not removed" "[[ -d '$RESOURCE_LOCK_DIR' ]]"
    "$me" release --force 2> /dev/null
    check "release --force clears it" "[[ ! -d '$RESOURCE_LOCK_DIR' ]]"

    # 7. Stale by age; a young lock with a live pid is fine.
    mkdir "$RESOURCE_LOCK_DIR"; printf 'test/4 pid=%s %s\n' "$$" "$(($(now) - 7300))" > "$RESOURCE_LOCK_DIR/owner"
    out="$("$me" status 2> /dev/null)"; rc=$?
    check "live pid but more than 2 hours old: STALE" "[[ $rc -eq 5 && \"\$out\" == STALE*2\ hours* ]]"
    printf 'test/4 pid=%s %s\n' "$$" "$(($(now) - 600))" > "$RESOURCE_LOCK_DIR/owner"
    "$me" status > /dev/null 2>&1; rc=$?
    check "live pid, 10 minutes old: not stale" "[[ $rc -eq 1 ]]"
    rm -rf "$RESOURCE_LOCK_DIR"

    # 8. An empty lock: young is being taken, old is stale.
    mkdir "$RESOURCE_LOCK_DIR"
    out="$("$me" status 2> /dev/null)"; rc=$?
    check "empty young lock is not stale (being taken)" "[[ $rc -eq 1 && \"\$out\" == *'being taken'* ]]"
    "$me" release --pid $$ 2> /dev/null; rc=$?
    check "release refuses a lock whose owner is not written yet" "[[ $rc -eq 1 && -d '$RESOURCE_LOCK_DIR' ]]"
    backdate 3
    "$me" status > /dev/null 2>&1; rc=$?
    check "empty lock older than a minute is stale" "[[ $rc -eq 5 ]]"
    rm -rf "$RESOURCE_LOCK_DIR"

    # 9. A paused autopilot stops the wait without taking the lock.
    "$me" acquire --owner test/5 2> /dev/null
    : > "$TEST_TMP/paused"
    "$me" acquire --owner test/6 --wait-limit 30 2> /dev/null; rc=$?
    check "paused autopilot: waiter exits 4" "[[ $rc -eq 4 ]]"
    check "...and left the holder's lock alone" "grep -q '^test/5 ' '$RESOURCE_LOCK_DIR/owner'"
    rm -f "$TEST_TMP/paused"; "$me" release 2> /dev/null

    # 10. A nested call under RESOURCE_LOCK_HELD=1 does not touch the lock.
    "$me" acquire --owner test/7 2> /dev/null
    RESOURCE_LOCK_HELD=1 "$me" run -- true 2> /dev/null; rc=$?
    check "nested run does not deadlock on a held lock" "[[ $rc -eq 0 ]]"
    RESOURCE_LOCK_HELD=1 "$me" acquire --wait-limit 1 2> /dev/null; rc=$?
    check "nested acquire returns 0 without waiting" "[[ $rc -eq 0 ]]"
    RESOURCE_LOCK_HELD=1 "$me" release 2> /dev/null
    check "nested release leaves the lock to its parent" "[[ -d '$RESOURCE_LOCK_DIR' ]]"
    "$me" release 2> /dev/null

    # 11. Bad usage.
    "$me" run 2> /dev/null; rc=$?
    check "run without a command is a usage error (2)" "[[ $rc -eq 2 ]]"
    "$me" acquire --owner 'two words' 2> /dev/null; rc=$?
    check "an owner with spaces is a usage error (2)" "[[ $rc -eq 2 ]]"
    # A lock path that is a symlink (someone planting a lock) is refused, never followed.
    rm -rf "$RESOURCE_LOCK_DIR"; mkdir "$TEST_TMP/elsewhere"; ln -s "$TEST_TMP/elsewhere" "$RESOURCE_LOCK_DIR"
    "$me" acquire --owner test/9 --wait-limit 1 > /dev/null 2>&1; rc=$?
    check "a symlinked lock path is refused (2)" "[[ $rc -eq 2 && ! -e '$TEST_TMP/elsewhere/owner' ]]"
    rm -f "$RESOURCE_LOCK_DIR"

    ((fail == 0)) && echo "self-test passed" || { echo "self-test FAILED"; exit 1; }
}

case "${1:-}" in
    acquire) shift; cmd_acquire "$@" ;;
    release) shift; cmd_release "$@" ;;
    status) cmd_status ;;
    holding) shift; cmd_holding "$@" ;;
    run) shift; cmd_run "$@" ;;
    --self-test) cmd_self_test ;;
    *) usage ;;
esac
