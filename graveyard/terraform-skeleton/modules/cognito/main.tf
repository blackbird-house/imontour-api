# Cognito User Pool for Imontour API.
# Free tier: 50,000 MAUs per month, forever (not time-limited).
# The JWT authorizer on API Gateway validates tokens at the edge — no Lambda cost for auth.

resource "aws_cognito_user_pool" "main" {
  name = var.pool_name

  # Usernames are case-insensitive email addresses.
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  password_policy {
    minimum_length                   = 8
    require_lowercase                = true
    require_numbers                  = true
    require_symbols                  = false
    require_uppercase                = true
    temporary_password_validity_days = 7
  }

  # Email verification via Cognito's default sender (free, up to 50/day).
  # For production volume use SES; free tier is enough for a trial.
  email_configuration {
    email_sending_account = "COGNITO_DEFAULT"
  }

  # Access tokens and ID tokens are valid for 1 hour.
  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }



  schema {
    name                     = "email"
    attribute_data_type      = "String"
    mutable                  = true
    required                 = true
    string_attribute_constraints {
      min_length = 1
      max_length = 320
    }
  }

  tags = var.tags
}

# App client for the mobile app — no client secret (public client, PKCE flow).
resource "aws_cognito_user_pool_client" "mobile" {
  name         = "${var.pool_name}-mobile"
  user_pool_id = aws_cognito_user_pool.main.id

  # No secret: mobile apps are public clients.
  generate_secret = false

  # Token validity
  access_token_validity  = 1   # hours
  id_token_validity      = 1   # hours
  refresh_token_validity = 30  # days

  token_validity_units {
    access_token  = "hours"
    id_token      = "hours"
    refresh_token = "days"
  }

  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  prevent_user_existence_errors = "ENABLED"

  # Allowed OAuth flows for future social login (optional).
  allowed_oauth_flows_user_pool_client = false
}
