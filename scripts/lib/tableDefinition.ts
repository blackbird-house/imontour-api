/**
 * Builds the DynamoDB Local table definition from the `Table` resource in `template.yaml`, so the
 * local table has the same keys and indexes as the deployed one.
 * Only the shape is copied: capacity, tags and deletion protection mean nothing to DynamoDB Local.
 */

import type { CreateTableCommandInput } from '@aws-sdk/client-dynamodb'
import { parseTemplate } from './cfnYaml.js'

export type LocalTableDefinition = {
  TableName: string
  BillingMode: 'PAY_PER_REQUEST'
  KeySchema: NonNullable<CreateTableCommandInput['KeySchema']>
  AttributeDefinitions: NonNullable<CreateTableCommandInput['AttributeDefinitions']>
  GlobalSecondaryIndexes?: CreateTableCommandInput['GlobalSecondaryIndexes']
  LocalSecondaryIndexes?: CreateTableCommandInput['LocalSecondaryIndexes']
  /** Attribute DynamoDB expires items by (TTL), if the template enables it. Set with `UpdateTimeToLive`. */
  ttlAttribute?: string
}

type TemplateTable = {
  Properties: {
    KeySchema: NonNullable<CreateTableCommandInput['KeySchema']>
    AttributeDefinitions: NonNullable<CreateTableCommandInput['AttributeDefinitions']>
    GlobalSecondaryIndexes?: { IndexName: string; KeySchema: unknown; Projection: unknown }[]
    LocalSecondaryIndexes?: { IndexName: string; KeySchema: unknown; Projection: unknown }[]
    TimeToLiveSpecification?: { AttributeName: string; Enabled: boolean }
  }
}

export function tableDefinitionFromTemplate(templateText: string, tableName: string): LocalTableDefinition {
  const template = parseTemplate(templateText)
  const table = template.Resources?.Table as TemplateTable | undefined
  if (!table) throw new Error('template.yaml has no Table resource')
  const p = table.Properties
  const ttl = p.TimeToLiveSpecification

  return {
    TableName: tableName,
    BillingMode: 'PAY_PER_REQUEST',
    KeySchema: p.KeySchema,
    AttributeDefinitions: p.AttributeDefinitions,
    ...(p.GlobalSecondaryIndexes && {
      GlobalSecondaryIndexes: p.GlobalSecondaryIndexes.map(({ IndexName, KeySchema, Projection }) => ({
        IndexName,
        KeySchema,
        Projection,
      })) as CreateTableCommandInput['GlobalSecondaryIndexes'],
    }),
    ...(p.LocalSecondaryIndexes && {
      LocalSecondaryIndexes: p.LocalSecondaryIndexes.map(({ IndexName, KeySchema, Projection }) => ({
        IndexName,
        KeySchema,
        Projection,
      })) as CreateTableCommandInput['LocalSecondaryIndexes'],
    }),
    ...(ttl?.Enabled && { ttlAttribute: ttl.AttributeName }),
  }
}
