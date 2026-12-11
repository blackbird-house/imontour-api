# Lambda functions for Imontour API — one per domain.
# All functions share one zip but have separate IAM roles, log groups, and invoke permissions.
#
# Free tier: 1 million requests + 400,000 GB-seconds per month, forever.
# No VPC — Lambda reaches DynamoDB via its public endpoint (avoids ~$32/mo NAT Gateway).

locals {
  # Handler path inside the zip: api/<domain>.handler
  functions = {
    trips  = { handler = "api/trips.handler",  description = "Trips domain"         }
    users  = { handler = "api/users.handler",  description = "Users & devices domain" }
    system = { handler = "api/system.handler", description = "Health & config (public)" }
  }
}

resource "aws_lambda_function" "domain" {
  for_each = local.functions

  function_name = "${var.name_prefix}-${each.key}"
  description   = each.value.description

  filename         = var.zip_path
  source_code_hash = filebase64sha256(var.zip_path)

  runtime = "nodejs22.x"
  handler = each.value.handler

  memory_size = 256
  timeout     = 29 # API Gateway HTTP API max integration timeout

  role = aws_iam_role.lambda[each.key].arn

  environment {
    variables = {
      APP_ENV        = var.app_env
      DYNAMODB_TABLE = var.dynamodb_table_name
      AUTH_ISSUER    = var.auth_issuer
      AUTH_AUDIENCE  = var.auth_audience
      AUTH_JWKS_URL  = var.auth_jwks_url
      CONFIG_FILE    = "config/remote-config.json"
      NODE_OPTIONS   = "--enable-source-maps"
    }
  }

  tags = var.tags
}

# Separate IAM role per function — allows tightening permissions per domain later.
resource "aws_iam_role" "lambda" {
  for_each = local.functions

  name = "${var.name_prefix}-${each.key}-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = var.tags
}

resource "aws_iam_role_policy_attachment" "basic" {
  for_each = local.functions

  role       = aws_iam_role.lambda[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# DynamoDB access — scoped to this table only.
# system only needs DescribeTable (health check); trips and users need read/write.
locals {
  dynamo_actions = {
    trips  = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:TransactWriteItems"]
    users  = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:TransactWriteItems", "dynamodb:BatchWriteItem"]
    system = ["dynamodb:DescribeTable"]
  }
}

resource "aws_iam_role_policy" "dynamodb" {
  for_each = local.functions

  name = "dynamodb-access"
  role = aws_iam_role.lambda[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = local.dynamo_actions[each.key]
      Resource = [
        var.dynamodb_table_arn,
        "${var.dynamodb_table_arn}/index/*",
      ]
    }]
  })
}

# API Gateway invoke permissions — one per function.
resource "aws_lambda_permission" "api_gateway" {
  for_each = local.functions

  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.domain[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${var.api_gateway_execution_arn}/*/*"
}
