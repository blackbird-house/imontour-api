# API Gateway HTTP API for Imontour.
# Three Lambda integrations — one per domain (trips, users, system).
# JWT authorizer validates Cognito tokens at the edge before Lambda is invoked.

resource "aws_apigatewayv2_api" "main" {
  name          = var.api_name
  protocol_type = "HTTP"
  description   = "Imontour REST API"

  cors_configuration {
    allow_origins = var.cors_allow_origins
    allow_methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
    allow_headers = ["Authorization", "Content-Type", "If-Match", "If-None-Match",
      "X-Apple-Authorization-Code", "X-Request-Id"]
    expose_headers = ["ETag", "Location", "Cache-Control"]
    max_age        = 300
  }

  tags = var.tags
}

# JWT authorizer — validates Cognito tokens without a Lambda function (free).
resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.main.id
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  name             = "cognito-jwt"

  jwt_configuration {
    audience = [var.cognito_client_id]
    issuer   = var.cognito_issuer_url
  }
}

# ── Integrations — one per domain Lambda ─────────────────────────────────────
resource "aws_apigatewayv2_integration" "domain" {
  for_each = var.lambda_invoke_arns

  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = each.value
  payload_format_version = "2.0"
}

# ── Routes ───────────────────────────────────────────────────────────────────
# Public routes → system Lambda (no authorizer).
locals {
  public_routes = {
    "GET /v1/config" = "system"
    "GET /v1/health" = "system"
  }

  authed_routes = {
    "GET /v1/trips"                         = "trips"
    "POST /v1/trips"                        = "trips"
    "GET /v1/trips/{id}"                    = "trips"
    "PUT /v1/trips/{id}"                    = "trips"
    "PATCH /v1/trips/{id}"                  = "trips"
    "DELETE /v1/trips/{id}"                 = "trips"
    "GET /v1/me"                            = "users"
    "PATCH /v1/me"                          = "users"
    "DELETE /v1/me"                         = "users"
    "PUT /v1/me/devices/{installId}"        = "users"
    "DELETE /v1/me/devices/{installId}"     = "users"
    "POST /v1/me/devices/{installId}/test"  = "users"
  }
}

resource "aws_apigatewayv2_route" "public" {
  for_each = local.public_routes

  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.key
  target    = "integrations/${aws_apigatewayv2_integration.domain[each.value].id}"
}

resource "aws_apigatewayv2_route" "authed" {
  for_each = local.authed_routes

  api_id             = aws_apigatewayv2_api.main.id
  route_key          = each.key
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
  target             = "integrations/${aws_apigatewayv2_integration.domain[each.value].id}"
}

# Default stage — auto-deployed.
resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.main.id
  name        = "$default"
  auto_deploy = true
  tags        = var.tags
}
