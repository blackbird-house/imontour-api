# DynamoDB single table for Imontour API.
# On-demand billing (PAY_PER_REQUEST): no provisioned capacity, no minimum charge.
# Free tier: 25 GB storage + 200 million read/write requests per month, forever.

resource "aws_dynamodb_table" "main" {
  name         = var.table_name
  billing_mode = "PAY_PER_REQUEST" # free-tier-compatible, no recurring cost

  hash_key  = "pk"
  range_key = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  # GSI for identity lookup: issuer+subject → userId (used by resolver on every request).
  # Only the keys are projected; the resolver just needs the userId.
  attribute {
    name = "gsi1pk"
    type = "S"
  }

  attribute {
    name = "gsi1sk"
    type = "S"
  }

  global_secondary_index {
    name            = "GSI1"
    hash_key        = "gsi1pk"
    range_key       = "gsi1sk"
    projection_type = "KEYS_ONLY"
  }

  # Point-in-time recovery is free on DynamoDB and gives 35-day restore.
  point_in_time_recovery {
    enabled = true
  }

  # Server-side encryption with AWS-owned keys is free and on by default.
  server_side_encryption {
    enabled = true
  }

  tags = var.tags
}
