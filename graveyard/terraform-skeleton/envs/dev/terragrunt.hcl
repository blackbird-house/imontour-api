# Terragrunt configuration for the dev environment.
# Run from this directory: terragrunt init && terragrunt apply

terraform {
  source = "."
}

# Remote state (S3 + DynamoDB lock table).
# Uncomment once you create the bucket and lock table.
# remote_state {
#   backend = "s3"
#   config = {
#     bucket         = "imontour-tfstate-${get_aws_account_id()}"
#     key            = "envs/dev/terraform.tfstate"
#     region         = "eu-north-1"
#     dynamodb_table = "imontour-tfstate-lock"
#     encrypt        = true
#   }
# }

inputs = {
  lambda_zip_path = "../../../dist/lambda.zip"
}
