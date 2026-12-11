# Invoke ARNs keyed by domain name — consumed by API Gateway module.
output "invoke_arns" {
  value = {
    for k, fn in aws_lambda_function.domain : k => fn.invoke_arn
  }
  description = "Map of domain name → Lambda invoke ARN."
}

output "function_arns" {
  value = {
    for k, fn in aws_lambda_function.domain : k => fn.arn
  }
}
