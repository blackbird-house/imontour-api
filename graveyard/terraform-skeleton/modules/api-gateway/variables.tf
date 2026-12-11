variable "api_name" {
  type = string
}

variable "lambda_invoke_arns" {
  type        = map(string)
  description = "Map of domain name → Lambda invoke ARN. Keys: trips, users, system."
}

variable "cognito_issuer_url" {
  type = string
}

variable "cognito_client_id" {
  type = string
}

variable "cors_allow_origins" {
  type    = list(string)
  default = ["*"]
}

variable "tags" {
  type    = map(string)
  default = {}
}
