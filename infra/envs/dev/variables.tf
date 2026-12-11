variable "lambda_zip_path" {
  type        = string
  description = "Local path to the built Lambda zip. Set via TF_VAR_lambda_zip_path or terragrunt inputs."
  default     = "../../../dist/lambda.zip"
}
