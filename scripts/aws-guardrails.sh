#!/usr/bin/env bash
# Deploys the cost and health guardrails to one AWS project (see
# docs/aws-account-setup.md, Phase 3). Run it once per environment, before
# anything else is deployed there. Safe to re-run.
#
#   scripts/aws-guardrails.sh <dev|staging|prod> <alert-email> [monthly-budget-usd]
#
# The budget defaults to this project's share of the $10/month cap in total:
# dev 2, staging 2, prod 6 (see CLAUDE.md).
#
# 1. CloudFormation stack imontour-<env>-guardrails (infra/aws/guardrails.yaml):
#    SNS email topic + CloudWatch alarms. prod gets the full set (6 alarms),
#    dev and staging the minimal one (2), to stay within 10 free alarms total.
# 2. AWS Budget "imontour-<env> spend before credits", limit = the share.
#    Emails when this project's monthly cost, counted BEFORE credits, passes
#    $0.50 (early warning), passes 80% of the share, or is forecast to pass
#    100% of it. Re-running updates the limit and the alerts. Budgets without
#    actions are free; on the Free plan they only alert, nothing is paused.
#    CloudFormation can't create budgets in eu-north-1, so this uses the
#    Budgets API directly.
set -euo pipefail

usage="usage: $0 <dev|staging|prod> <alert-email> [monthly-budget-usd]"
env="${1:-}"; email="${2:-}"
case "$env" in dev|staging|prod) ;; *) echo "$usage" >&2; exit 2;; esac
[[ "$email" == *@*.* ]] || { echo "$usage" >&2; exit 2; }
case "$env" in prod) default_budget=6 ;; *) default_budget=2 ;; esac
budget_usd="${3:-$default_budget}"
[[ "$budget_usd" =~ ^[0-9]+(\.[0-9]{1,2})?$ ]] || { echo "$usage (budget like 2 or 2.50)" >&2; exit 2; }

profile="imontour-$env"
region="eu-north-1"
here="$(cd "$(dirname "$0")/.." && pwd)"

# Provisioned capacity of the app table itself (GSI1 not included), from
# template.yaml Mappings.StageSettings TableRead/TableWrite. The alarms watch
# the table only, so this is the share they compare against.
case "$env" in
  prod) alarm_set=full;    share=10 ;;
  *)    alarm_set=minimal; share=3 ;;
esac

account="$(aws sts get-caller-identity --profile "$profile" --query Account --output text)"
echo "==> $env: account $account (profile $profile)"

# CloudFormation can't act with an `aws login` session here ("security token
# included in the request is invalid"), so it runs as this service role. It may
# only manage imontour-*-alerts topics and imontour-* alarms.
cfn_role="imontour-guardrails-cfn"
if ! aws iam get-role --profile "$profile" --role-name "$cfn_role" >/dev/null 2>&1; then
  echo "==> Creating service role $cfn_role"
  aws iam create-role --profile "$profile" --role-name "$cfn_role" \
    --description "CloudFormation role for the imontour-<env>-guardrails stack" \
    --tags Key=app,Value=imontour \
    --assume-role-policy-document "{
      \"Version\": \"2012-10-17\",
      \"Statement\": [{\"Effect\": \"Allow\", \"Principal\": {\"Service\": \"cloudformation.amazonaws.com\"},
        \"Action\": \"sts:AssumeRole\", \"Condition\": {\"StringEquals\": {\"aws:SourceAccount\": \"$account\"}}}]
    }" >/dev/null
fi
aws iam put-role-policy --profile "$profile" --role-name "$cfn_role" --policy-name guardrails \
  --policy-document "{
    \"Version\": \"2012-10-17\",
    \"Statement\": [
      {\"Sid\": \"AlertTopics\", \"Effect\": \"Allow\",
       \"Action\": [\"sns:CreateTopic\", \"sns:DeleteTopic\", \"sns:GetTopicAttributes\", \"sns:SetTopicAttributes\",
                  \"sns:Subscribe\", \"sns:Unsubscribe\", \"sns:GetSubscriptionAttributes\", \"sns:SetSubscriptionAttributes\",
                  \"sns:ListSubscriptionsByTopic\", \"sns:TagResource\", \"sns:UntagResource\", \"sns:ListTagsForResource\"],
       \"Resource\": \"arn:aws:sns:$region:$account:imontour-*\"},
      {\"Sid\": \"Alarms\", \"Effect\": \"Allow\",
       \"Action\": [\"cloudwatch:PutMetricAlarm\", \"cloudwatch:DeleteAlarms\", \"cloudwatch:TagResource\",
                  \"cloudwatch:UntagResource\", \"cloudwatch:ListTagsForResource\"],
       \"Resource\": \"arn:aws:cloudwatch:$region:$account:alarm:imontour-*\"},
      {\"Sid\": \"ReadAlarms\", \"Effect\": \"Allow\", \"Action\": \"cloudwatch:DescribeAlarms\", \"Resource\": \"*\"}
    ]
  }"
sleep 10  # a new or changed IAM role takes a few seconds to be usable

echo "==> Deploying stack imontour-$env-guardrails"
aws cloudformation deploy \
  --profile "$profile" --region "$region" \
  --role-arn "arn:aws:iam::$account:role/$cfn_role" \
  --stack-name "imontour-$env-guardrails" \
  --template-file "$here/infra/aws/guardrails.yaml" \
  --no-fail-on-empty-changeset \
  --tags app=imontour env="$env" \
  --parameter-overrides \
    Environment="$env" \
    AlertEmail="$email" \
    AlarmSet="$alarm_set" \
    TableName="imontour-$env" \
    ReadCapacityShare="$share" \
    WriteCapacityShare="$share"

budget="imontour-$env spend before credits"
bargs=(--profile "$profile" --region us-east-1 --account-id "$account")
budget_json="{
  \"BudgetName\": \"$budget\",
  \"BudgetType\": \"COST\",
  \"TimeUnit\": \"MONTHLY\",
  \"BudgetLimit\": {\"Amount\": \"$budget_usd\", \"Unit\": \"USD\"},
  \"CostTypes\": {\"IncludeCredit\": false, \"IncludeRefund\": false}
}"
if aws budgets describe-budget "${bargs[@]}" --budget-name "$budget" >/dev/null 2>&1; then
  echo "==> Updating budget \"$budget\" to \$$budget_usd/month"
  aws budgets update-budget "${bargs[@]}" --new-budget "$budget_json"
else
  echo "==> Creating budget \"$budget\" (\$$budget_usd/month)"
  aws budgets create-budget "${bargs[@]}" --budget "$budget_json"
fi

# Alerts wanted, as "type comparison threshold threshold-type".
wanted=(
  "ACTUAL GREATER_THAN 0.5 ABSOLUTE_VALUE"
  "ACTUAL GREATER_THAN 80.0 PERCENTAGE"
  "FORECASTED GREATER_THAN 100.0 PERCENTAGE"
)
notification() { # type op threshold threshold-type -> JSON
  printf '{"NotificationType":"%s","ComparisonOperator":"%s","Threshold":%s,"ThresholdType":"%s"}' "$1" "$2" "$3" "$4"
}
have="$(aws budgets describe-notifications-for-budget "${bargs[@]}" --budget-name "$budget" \
  --query 'Notifications[].[NotificationType,ComparisonOperator,Threshold,ThresholdType]' --output text)"
# AWS leaves ThresholdType empty when it is the default, PERCENTAGE.
have="$(awk '{ if ($4 == "None") $4 = "PERCENTAGE"; print }' <<<"$have")"
# Remove alerts that are no longer wanted (for example the old $0.01 one).
while read -r t o th tt; do
  [ -n "${t:-}" ] || continue
  keep=no
  for w in "${wanted[@]}"; do
    read -r wt wo wth wtt <<<"$w"
    if [ "$t $o $tt" = "$wt $wo $wtt" ] && awk "BEGIN{exit !($th == $wth)}"; then keep=yes; fi
  done
  if [ "$keep" = no ]; then
    echo "==> Removing alert: $t $o $th $tt"
    aws budgets delete-notification "${bargs[@]}" --budget-name "$budget" --notification "$(notification "$t" "$o" "$th" "$tt")"
  fi
done <<<"$have"
# Add the wanted alerts that are missing.
for w in "${wanted[@]}"; do
  read -r wt wo wth wtt <<<"$w"
  found=no
  while read -r t o th tt; do
    [ -n "${t:-}" ] || continue
    if [ "$t $o $tt" = "$wt $wo $wtt" ] && awk "BEGIN{exit !($th == $wth)}"; then found=yes; fi
  done <<<"$have"
  if [ "$found" = no ]; then
    echo "==> Adding alert: $wt $wo $wth $wtt"
    aws budgets create-notification "${bargs[@]}" --budget-name "$budget" \
      --notification "$(notification "$wt" "$wo" "$wth" "$wtt")" \
      --subscribers "[{\"SubscriptionType\":\"EMAIL\",\"Address\":\"$email\"}]"
  fi
done

echo "==> Done. Confirm the SNS subscription email AWS just sent to $email (once per project)."
