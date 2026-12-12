import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { tableDefinitionFromTemplate } from '../../scripts/lib/tableDefinition.js'

const template = readFileSync('template.yaml', 'utf8')

describe('tableDefinitionFromTemplate', () => {
  const def = tableDefinitionFromTemplate(template, 'imontour-local')

  it('takes the table name given, not the stage-based one from the template', () => {
    expect(def.TableName).toBe('imontour-local')
  })

  it('copies the key schema and attribute definitions from the template Table', () => {
    expect(def.KeySchema).toEqual([
      { AttributeName: 'pk', KeyType: 'HASH' },
      { AttributeName: 'sk', KeyType: 'RANGE' },
    ])
    expect(def.AttributeDefinitions).toEqual([
      { AttributeName: 'pk', AttributeType: 'S' },
      { AttributeName: 'sk', AttributeType: 'S' },
      { AttributeName: 'lsi1sk', AttributeType: 'S' },
    ])
  })

  it('has no global secondary index', () => {
    expect(def.GlobalSecondaryIndexes).toBeUndefined()
  })

  it('carries the local secondary index lsi1 from the template, keys only', () => {
    expect(def.LocalSecondaryIndexes).toEqual([
      {
        IndexName: 'lsi1',
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'lsi1sk', KeyType: 'RANGE' },
        ],
        Projection: { ProjectionType: 'KEYS_ONLY' },
      },
    ])
  })

  it('uses on-demand billing locally (DynamoDB Local ignores capacity) and carries no CloudFormation-only fields', () => {
    expect(def.BillingMode).toBe('PAY_PER_REQUEST')
    expect(def).not.toHaveProperty('ProvisionedThroughput')
    expect(def).not.toHaveProperty('Tags')
    expect(def).not.toHaveProperty('DeletionProtectionEnabled')
    expect(def).not.toHaveProperty('TimeToLiveSpecification')
  })

  it('reports the TTL attribute separately, as the template enables it', () => {
    expect(def.ttlAttribute).toBe('expiresAt')
  })

  it('fails clearly when the template has no Table', () => {
    expect(() => tableDefinitionFromTemplate('Resources: {}', 't')).toThrow(/Table/)
  })
})
