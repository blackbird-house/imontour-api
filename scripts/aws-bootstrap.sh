#!/usr/bin/env bash
# Deploys the deploy plumbing (bootstrap.yaml) to one AWS project: the GitHub
# OIDC provider, the role GitHub Actions assumes, the CloudFormation execution
# role for the app stacks, the function permissions boundary and the SAM
# artifacts bucket. See docs/aws-account-setup.md, Phase 4. Safe to re-run.
#
#   scripts/aws-bootstrap.sh <dev|staging|prod>
#
# Each account trusts only its own GitHub trigger:
#   dev     = pushes to develop
#   staging = pushes to staging
#   prod    = v* tags
set -euo pipefail

env="${1:-}"
case "$env" in dev|staging|prod) ;; *) echo "usage: $0 <dev|staging|prod>" >&2; exit 2;; esac

# The OIDC subject GitHub sends for this repo. It uses immutable subjects (owner and repo ids in
# the name), so a deleted and re-created repo of the same name cannot take over the roles. Check:
#   gh api repos/blackbird-house/imontour-api/actions/oidc/customization/sub --jq .sub_claim_prefix
repo="blackbird-house@168590626/imontour-api@1426717608"
profile="imontour-$env"
region="eu-north-1"
stack="imontour-bootstrap"
here="$(cd "$(dirname "$0")/.." && pwd)"

case "$env" in
  dev)     subjects="repo:$repo:ref:refs/heads/develop" ;;
  staging) subjects="repo:$repo:ref:refs/heads/staging" ;;
  prod)    subjects="repo:$repo:ref:refs/tags/v*" ;;
esac

account="$(aws sts get-caller-identity --profile "$profile" --query Account --output text)"
echo "==> $env: account $account (profile $profile)"

# CloudFormation can't act with an `aws login` session here ("security token
# included in the request is invalid"), so the stack runs as this service
# role. It may only manage what bootstrap.yaml creates.
cfn_role="imontour-bootstrap-cfn"
if ! aws iam get-role --profile "$profile" --role-name "$cfn_role" >/dev/null 2>&1; then
  echo "==> Creating service role $cfn_role"
  aws iam create-role --profile "$profile" --role-name "$cfn_role" \
    --description "CloudFormation role for the imontour-bootstrap stack" \
    --tags Key=app,Value=imontour \
    --assume-role-policy-document "{
      \"Version\": \"2012-10-17\",
      \"Statement\": [{\"Effect\": \"Allow\", \"Principal\": {\"Service\": \"cloudformation.amazonaws.com\"},
        \"Action\": \"sts:AssumeRole\", \"Condition\": {\"StringEquals\": {\"aws:SourceAccount\": \"$account\"}}}]
    }" >/dev/null
fi
aws iam put-role-policy --profile "$profile" --role-name "$cfn_role" --policy-name bootstrap-resources \
  --policy-document "{
    \"Version\": \"2012-10-17\",
    \"Statement\": [
      {\"Sid\": \"Oidc\", \"Effect\": \"Allow\",
       \"Action\": [\"iam:CreateOpenIDConnectProvider\", \"iam:DeleteOpenIDConnectProvider\", \"iam:GetOpenIDConnectProvider\",
                  \"iam:UpdateOpenIDConnectProviderThumbprint\", \"iam:AddClientIDToOpenIDConnectProvider\",
                  \"iam:RemoveClientIDFromOpenIDConnectProvider\", \"iam:TagOpenIDConnectProvider\", \"iam:UntagOpenIDConnectProvider\", \"iam:ListOpenIDConnectProviderTags\"],
       \"Resource\": \"arn:aws:iam::$account:oidc-provider/token.actions.githubusercontent.com\"},
      {\"Sid\": \"Roles\", \"Effect\": \"Allow\",
       \"Action\": [\"iam:CreateRole\", \"iam:DeleteRole\", \"iam:GetRole\", \"iam:UpdateRole\", \"iam:UpdateAssumeRolePolicy\",
                  \"iam:TagRole\", \"iam:UntagRole\", \"iam:PutRolePolicy\", \"iam:GetRolePolicy\", \"iam:DeleteRolePolicy\",
                  \"iam:ListRolePolicies\", \"iam:ListAttachedRolePolicies\", \"iam:ListRoleTags\"],
       \"Resource\": [\"arn:aws:iam::$account:role/imontour-github-deploy\", \"arn:aws:iam::$account:role/imontour-cfn-execution\"]},
      {\"Sid\": \"Bucket\", \"Effect\": \"Allow\", \"Action\": \"s3:*\", \"Resource\": [\"arn:aws:s3:::imontour-bootstrap-*\"]},
      {\"Sid\": \"BoundaryPolicy\", \"Effect\": \"Allow\",
       \"Action\": [\"iam:CreatePolicy\", \"iam:DeletePolicy\", \"iam:GetPolicy\", \"iam:GetPolicyVersion\", \"iam:ListPolicyVersions\",
                  \"iam:CreatePolicyVersion\", \"iam:DeletePolicyVersion\", \"iam:TagPolicy\", \"iam:UntagPolicy\", \"iam:ListPolicyTags\"],
       \"Resource\": \"arn:aws:iam::$account:policy/imontour-api-function-boundary\"}
    ]
  }"
sleep 10  # a new or changed IAM role takes a few seconds to be usable

status="$(aws cloudformation describe-stacks --profile "$profile" --region "$region" --stack-name "$stack" \
  --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo NONE)"
if [ "$status" = UPDATE_ROLLBACK_FAILED ]; then
  echo "==> Resuming the stuck rollback of $stack"
  aws cloudformation continue-update-rollback --profile "$profile" --region "$region" \
    --stack-name "$stack" --role-arn "arn:aws:iam::$account:role/$cfn_role"
  aws cloudformation wait stack-rollback-complete --profile "$profile" --region "$region" --stack-name "$stack" 2>/dev/null \
    || aws cloudformation wait stack-update-complete --profile "$profile" --region "$region" --stack-name "$stack"
fi

echo "==> Deploying stack $stack (deploy trigger: $subjects)"
aws cloudformation deploy \
  --profile "$profile" --region "$region" \
  --stack-name "$stack" \
  --template-file "$here/bootstrap.yaml" \
  --role-arn "arn:aws:iam::$account:role/$cfn_role" \
  --capabilities CAPABILITY_NAMED_IAM \
  --no-fail-on-empty-changeset \
  --tags app=imontour env="$env" \
  --parameter-overrides DeploySubjects="$subjects"

aws cloudformation update-termination-protection --profile "$profile" --region "$region" \
  --stack-name "$stack" --enable-termination-protection >/dev/null

echo "==> Outputs"
aws cloudformation describe-stacks --profile "$profile" --region "$region" --stack-name "$stack" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output text
