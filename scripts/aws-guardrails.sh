#!/usr/bin/env bash
# Deploys the cost and health guardrails to one AWS project (see
# docs/aws-account-setup.md, Phase 3). Run it once per environment, before
# anything else is deployed there. Safe to re-run.
#
#   scripts/aws-guardrails.sh <dev|staging|prod> <alert-email>
#
# 1. CloudFormation stack imontour-<env>-guardrails (infra/aws/guardrails.yaml):
#    SNS email topic + CloudWatch alarms. prod gets the full set (6 alarms),
#    dev and staging the minimal one (2), to stay within 10 free alarms total.
# 2. AWS Budget "imontour-<env> spend before credits": emails when this
#    project's monthly cost, counted BEFORE credits, goes over $0.01 (actual)
#    or is forecast to pass $1. Budgets without actions are free.
#    CloudFormation can't create budgets in eu-north-1, so this uses the
#    Budgets API directly.
set -euo pipefail

env="${1:-}"; email="${2:-}"
case "$env" in dev|staging|prod) ;; *) echo "usage: $0 <dev|staging|prod> <alert-email>" >&2; exit 2;; esac
[[ "$email" == *@*.* ]] || { echo "usage: $0 <dev|staging|prod> <alert-email>" >&2; exit 2; }

profile="imontour-$env"
region="eu-north-1"
here="$(cd "$(dirname "$0")/.." && pwd)"

# Capacity shares of the free 25 RCU / 25 WCU (see the plan, section 4).
case "$env" in
  prod) alarm_set=full;    share=15 ;;
  *)    alarm_set=minimal; share=5 ;;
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
if aws budgets describe-budget --profile "$profile" --region us-east-1 \
     --account-id "$account" --budget-name "$budget" >/dev/null 2>&1; then
  echo "==> Budget \"$budget\" already exists, left as is"
else
  echo "==> Creating budget \"$budget\""
  aws budgets create-budget --profile "$profile" --region us-east-1 \
    --account-id "$account" \
    --budget "{
      \"BudgetName\": \"$budget\",
      \"BudgetType\": \"COST\",
      \"TimeUnit\": \"MONTHLY\",
      \"BudgetLimit\": {\"Amount\": \"1.00\", \"Unit\": \"USD\"},
      \"CostTypes\": {\"IncludeCredit\": false, \"IncludeRefund\": false}
    }" \
    --notifications-with-subscribers "[
      {\"Notification\": {\"NotificationType\": \"ACTUAL\", \"ComparisonOperator\": \"GREATER_THAN\",
                          \"Threshold\": 0.01, \"ThresholdType\": \"ABSOLUTE_VALUE\"},
       \"Subscribers\": [{\"SubscriptionType\": \"EMAIL\", \"Address\": \"$email\"}]},
      {\"Notification\": {\"NotificationType\": \"FORECASTED\", \"ComparisonOperator\": \"GREATER_THAN\",
                          \"Threshold\": 100, \"ThresholdType\": \"PERCENTAGE\"},
       \"Subscribers\": [{\"SubscriptionType\": \"EMAIL\", \"Address\": \"$email\"}]}
    ]"
fi

echo "==> Done. Confirm the SNS subscription email AWS just sent to $email (once per project)."
