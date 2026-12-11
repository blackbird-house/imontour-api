output "api_endpoint" {
  value       = module.api_gateway.api_endpoint
  description = "Base URL — use as the server URL in Postman / the app."
}

output "cognito_user_pool_id" {
  value = module.cognito.user_pool_id
}

output "cognito_mobile_client_id" {
  value = module.cognito.mobile_client_id
}

output "dynamodb_table_name" {
  value = module.dynamodb.table_name
}
