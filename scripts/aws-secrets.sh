#!/usr/bin/env bash
# Writes one environment's secrets to SSM Parameter Store (plan Phase 5.1).
#
#   scripts/aws-secrets.sh <dev|staging|prod> [--dry-run]
#
# The secrets live in the repo, encrypted: secrets/<env>.enc.yaml (SOPS + age,
# see secrets/README.md). This decrypts the file, checks that every name is one a
# function reads (scripts/lib/secrets.ts), and writes each value as a
# SecureString under /imontour/<env>/ (standard tier, AWS-managed aws/ssm key:
# both free). Values never appear on a command line or in the output: each goes
# through a file readable only by you, in a temporary folder removed on exit.
#
# --dry-run decrypts and checks, then lists the names it would write, and calls
# no AWS API. A name removed from the file is not deleted from SSM; delete it
# with `aws ssm delete-parameter` (and say so in the PR).
#
# The functions read their secrets at cold start, so a changed value reaches a
# warm function only after its next cold start (or the next deploy).
set -euo pipefail

usage="usage: $0 <dev|staging|prod> [--dry-run]"
env="${1:-}"; dry_run="${2:-}"
case "$env" in dev|staging|prod) ;; *) echo "$usage" >&2; exit 2;; esac
case "$dry_run" in ""|--dry-run) ;; *) echo "$usage" >&2; exit 2;; esac

profile="imontour-$env"
region="eu-north-1"
here="$(cd "$(dirname "$0")/.." && pwd)"
file="$here/secrets/$env.enc.yaml"

# Each environment is its own project; refuse to write into the wrong one.
case "$env" in
  dev) expected_account=534918083922 ;;
  staging) expected_account=201333676512 ;;
  prod) expected_account=482089531118 ;;
esac

[[ -f "$file" ]] || { echo "no $file (see secrets/README.md)" >&2; exit 1; }
command -v sops >/dev/null || { echo "sops is not installed (brew install sops age)" >&2; exit 1; }

tmp="$(mktemp -d)"
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT

echo "==> Decrypting and checking secrets/$env.enc.yaml"
sops --decrypt --output-type json "$file" |
  node --import tsx "$here/scripts/aws-secrets-plan.ts" "$env" "$tmp" >"$tmp/names.txt"
count="$(grep -c . "$tmp/names.txt" || true)"
sed 's/^/    /' "$tmp/names.txt"

if [[ "$dry_run" == --dry-run ]]; then
  echo "==> Dry run: $count parameter(s) checked, nothing written"
  exit 0
fi
[[ "$count" -gt 0 ]] || { echo "==> Nothing to write"; exit 0; }

account="$(aws sts get-caller-identity --profile "$profile" --query Account --output text)"
[[ "$account" == "$expected_account" ]] || {
  echo "profile $profile is account $account, expected $expected_account for $env" >&2
  exit 1
}

echo "==> Writing $count SecureString parameter(s) to $env ($account, $region)"
for input in "$tmp"/[0-9]*.json; do
  aws ssm put-parameter --profile "$profile" --region "$region" \
    --cli-input-json "file://$input" --query Version --output text >/dev/null
done
echo "==> Done. Functions pick the values up at their next cold start."
