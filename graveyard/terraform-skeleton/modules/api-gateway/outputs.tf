output "api_endpoint" {
  value       = aws_apigatewayv2_stage.default.invoke_url
  description = "Base URL of the deployed API (no trailing slash)."
}

output "execution_arn" {
  value       = aws_apigatewayv2_api.main.execution_arn
  description = "Execution ARN — used to scope the Lambda invoke permission."
}
