#!/usr/bin/env bash
# Pause, resume and ledger for the Autopilot Agreement (ADR-0021), so the maintainer can interrupt
# the sessions and they can restart from where they stopped.
#
#   autopilot.sh pause [NOTE]              ask every session to stop after its current step
#   autopilot.sh resume                    clear the pause
#   autopilot.sh check                     exit 0 when running, 1 when paused (prints the note)
#   autopilot.sh record <tag> <id> --phase PHASE [--branch B] [--pr N] [--owner NAME]
#                                          write or update this task's line in the ledger
#   autopilot.sh done <tag> <id>           remove the task's line (merged, cleaned up or dropped)
#   autopilot.sh status                    paused or running, the note, and the ledger
#   autopilot.sh --self-test               prove it works, in a temporary directory
#
# Phase is one of: working, verifying, in-review, ready-to-merge, merged, stopped.
# State lives in the repository's shared git directory (autopilot/), so every worktree of this clone
# sees it and it never reaches the remote. A session calls `check` before it starts a task, opens a PR,
# refills a slot, and immediately before it merges. It never runs `check` mid-command: a pause stops the
# next step, not the one running. The ledger is a hint: on resume, verify each line against git, the
# PR on GitHub and `claim-task.sh list` before continuing, and ask the maintainer about anything odd.
set -uo pipefail

state_dir() {
    if [[ -n "${AUTOPILOT_DIR:-}" ]]; then
        printf '%s\n' "$AUTOPILOT_DIR"
    else
        local common
        common="$(git rev-parse --path-format=absolute --git-common-dir)" || return 1
        printf '%s/autopilot\n' "$common"
    fi
}

usage() { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

phases="working verifying in-review ready-to-merge merged stopped"

cmd_pause() {
    local dir; dir="$(state_dir)" || exit 2
    mkdir -p "$dir"
    printf 'since=%s\nnote=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" > "$dir/PAUSE"
    echo "paused${*:+: $*}"
}

cmd_resume() {
    local dir; dir="$(state_dir)" || exit 2
    rm -f "$dir/PAUSE"
    echo "running"
}

cmd_check() {
    local dir; dir="$(state_dir)" || exit 2
    if [[ -f "$dir/PAUSE" ]]; then
        echo "PAUSED since $(sed -n 's/^since=//p' "$dir/PAUSE"): $(sed -n 's/^note=//p' "$dir/PAUSE")"
        exit 1
    fi
    echo "running"
}

# Tags and ids are ledger keys: only safe characters, so a tab or newline can never corrupt the ledger.
check_names() {
    local n
    for n in "$@"; do
        [[ "$n" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "autopilot: bad tag or id '$n' (use letters, digits, '.', '_' and '-')" >&2; exit 2; }
    done
}

cmd_record() {
    local tag="${1:-}" id="${2:-}"; shift 2 2>/dev/null || usage
    check_names "$tag" "$id"
    [[ -n "$tag" && -n "$id" ]] || usage
    local phase="" branch="" pr="" owner="${CLAIM_OWNER:-${USER:-unknown}}"
    while (($#)); do
        case "$1" in
            --phase) phase="${2:-}"; shift 2 ;;
            --branch) branch="${2:-}"; shift 2 ;;
            --pr) pr="${2:-}"; shift 2 ;;
            --owner) owner="${2:-}"; shift 2 ;;
            *) usage ;;
        esac
    done
    [[ " $phases " == *" $phase "* ]] || { echo "phase must be one of: $phases" >&2; exit 2; }
    local dir; dir="$(state_dir)" || exit 2
    mkdir -p "$dir"
    local ledger="$dir/ledger.tsv" key="$tag/$id"
    # Keep the old branch and PR when the update does not repeat them.
    if [[ -f "$ledger" ]]; then
        local old; old="$(awk -F'\t' -v k="$key" '$1==k' "$ledger" | head -1)"
        if [[ -n "$old" ]]; then
            [[ -z "$branch" ]] && branch="$(cut -f4 <<<"$old")"
            [[ -z "$pr" ]] && pr="$(cut -f5 <<<"$old")"
        fi
    fi
    local tmp; tmp="$(mktemp)"
    { [[ -f "$ledger" ]] && awk -F'\t' -v k="$key" '$1!=k' "$ledger"
      printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$key" "$phase" "$owner" "$branch" "$pr" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    } > "$tmp"
    mv "$tmp" "$ledger"
    echo "recorded $key: $phase"
}

cmd_done() {
    local tag="${1:-}" id="${2:-}"
    [[ -n "$tag" && -n "$id" ]] || usage
    check_names "$tag" "$id"
    local dir ledger; dir="$(state_dir)" || exit 2; ledger="$dir/ledger.tsv"
    [[ -f "$ledger" ]] || { echo "nothing recorded"; return 0; }
    local tmp; tmp="$(mktemp)"
    awk -F'\t' -v k="$tag/$id" '$1!=k' "$ledger" > "$tmp" && mv "$tmp" "$ledger"
    echo "removed $tag/$id"
}

cmd_status() {
    local dir; dir="$(state_dir)" || exit 2
    cmd_check || true
    local ledger="$dir/ledger.tsv"
    if [[ -s "$ledger" ]]; then
        printf 'TASK\tPHASE\tOWNER\tBRANCH\tPR\tUPDATED\n'
        cat "$ledger"
    else
        echo "ledger empty"
    fi
}

self_test() {
    local tmp out; tmp="$(mktemp -d)"
    export AUTOPILOT_DIR="$tmp/state"
    local me="$0" fail=0
    t() { if ! "$@"; then echo "FAIL: $*"; fail=1; fi; }
    t "$me" check >/dev/null
    "$me" pause "hold on" >/dev/null
    "$me" check >/dev/null && { echo "FAIL: check should exit 1 when paused"; fail=1; }
    out="$("$me" check)"; [[ "$out" == *"hold on"* ]] || { echo "FAIL: note missing"; fail=1; }
    "$me" resume >/dev/null
    t "$me" check >/dev/null
    "$me" record trip-list 9 --phase working --branch feature/x --pr 12 --owner a >/dev/null
    "$me" record trip-list 9 --phase in-review --owner a >/dev/null
    out="$("$me" status)"
    [[ "$out" == *"feature/x"* && "$out" == *"in-review"* && "$out" == *"12"* ]] || { echo "FAIL: ledger update lost branch or PR"; fail=1; }
    [[ "$(grep -c 'trip-list/9' "$AUTOPILOT_DIR/ledger.tsv")" == 1 ]] || { echo "FAIL: duplicate ledger line"; fail=1; }
    "$me" record map 3 --phase bogus >/dev/null 2>&1 && { echo "FAIL: bad phase accepted"; fail=1; }
    "$me" done trip-list 9 >/dev/null
    [[ ! -s "$AUTOPILOT_DIR/ledger.tsv" ]] || { echo "FAIL: done left a line"; fail=1; }
    rm -rf "$tmp"
    ((fail == 0)) && echo "self-test passed" || { echo "self-test FAILED"; exit 1; }
}

case "${1:-}" in
    pause) shift; cmd_pause "$@" ;;
    resume) cmd_resume ;;
    check) cmd_check ;;
    record) shift; cmd_record "$@" ;;
    done) shift; cmd_done "$@" ;;
    status) cmd_status ;;
    --self-test) self_test ;;
    *) usage ;;
esac
