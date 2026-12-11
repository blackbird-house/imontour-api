variable "name_prefix" {
  type        = string
  description = "Prefix for all Lambda function names, e.g. `imontour-dev`."
}

variable "zip_path" {
  type        = string
  description = "Local path to the deployment zip."
}

variable "app_env" {
  type        = string
  description = "APP_ENV value: dev, staging or prod."
}

variable "dynamodb_table_name" {
  type        = string
}

variable "dynamodb_table_arn" {
  type        = string
}

variable "auth_issuer" {
  type        = string
}

variable "auth_audience" {
  type        = string
}

variable "auth_jwks_url" {
  type        = string
}

variable "api_gateway_execution_arn" {
  type        = string
}

variable "tags" {
  type    = map(string)
  default = {}
}
