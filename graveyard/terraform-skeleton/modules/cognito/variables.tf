variable "pool_name" {
  type        = string
  description = "Cognito User Pool name."
}

variable "tags" {
  type        = map(string)
  default     = {}
  description = "Tags applied to the pool."
}
