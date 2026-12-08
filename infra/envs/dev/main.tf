terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }

  # Uncomment once you have an S3 bucket for state.
  # backend "s3" {
  #   bucket         = "imontour-tfstate"
  #   key            = "envs/dev/terraform.tfstate"
  #   region         = "eu-north-1"
  #   dynamodb_table = "imontour-tfstate-lock"
  #   encrypt        = true
  # }
}

provider "aws" {
  region  = "eu-north-1"
  profile = "rici-main"
  default_tags { tags = local.tags }
}

locals {
  env  = "dev"
  app  = "imontour"
  tags = { App = local.app, Env = local.env, ManagedBy = "terraform" }
}

module "dynamodb" {
  source     = "../../modules/dynamodb"
  table_name = "${local.app}-${local.env}"
  tags       = local.tags
}

module "cognito" {
  source    = "../../modules/cognito"
  pool_name = "${local.app}-${local.env}"
  tags      = local.tags
}

module "lambda" {
  source = "../../modules/lambda"

  name_prefix = "${local.app}-${local.env}"
  zip_path    = var.lambda_zip_path

  app_env             = local.env
  dynamodb_table_name = module.dynamodb.table_name
  dynamodb_table_arn  = module.dynamodb.table_arn

  auth_issuer   = module.cognito.issuer_url
  auth_audience = module.cognito.mobile_client_id
  auth_jwks_url = module.cognito.jwks_url

  # API Gateway is created first so its execution ARN exists when Lambda needs it.
  api_gateway_execution_arn = module.api_gateway.execution_arn
  tags                      = local.tags
}

module "api_gateway" {
  source = "../../modules/api-gateway"

  api_name           = "${local.app}-${local.env}"
  lambda_invoke_arns = module.lambda.invoke_arns  # map: { trips = "...", users = "...", system = "..." }
  cognito_issuer_url = module.cognito.issuer_url
  cognito_client_id  = module.cognito.mobile_client_id
  cors_allow_origins = ["*"]
  tags               = local.tags
}
