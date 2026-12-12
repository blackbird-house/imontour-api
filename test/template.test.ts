import { readFileSync } from 'node:fs'
import { parse, type Tags } from 'yaml'
import { describe, expect, it } from 'vitest'

// CloudFormation short-form tags (!Ref, !Sub, ...) parsed as plain values: enough to inspect the structure.
const cfnTags: Tags = ['Ref', 'Sub', 'GetAtt', 'If', 'FindInMap', 'Equals', 'Not', 'Select', 'Split', 'Join'].flatMap(
  (name) =>
    (['scalar', 'seq'] as const).map((collection) => ({
      tag: `!${name}`,
      collection: collection === 'seq' ? ('seq' as const) : undefined,
      resolve: (value: unknown) => ({ [name]: value }),
    })),
) as Tags

type Resource = { Type: string; Properties: Record<string, unknown> }
const template = parse(readFileSync('template.yaml', 'utf8'), { customTags: cfnTags }) as {
  Parameters: Record<string, unknown>
  Resources: Record<string, Resource>
}
const res = template.Resources

describe('template.yaml: native sign-in', () => {
  it('names users after the provider account and sends no Cognito email', () => {
    const pool = res.UserPool!.Properties
    expect(pool.UsernameAttributes).toBeUndefined()
    expect(pool.AutoVerifiedAttributes).toBeUndefined()
    expect(pool.UserAttributeUpdateSettings).toBeUndefined()
    expect(pool.AccountRecoverySetting).toEqual({ RecoveryMechanisms: [{ Name: 'admin_only', Priority: 1 }] })
  })

  it('wires the four triggers to AuthTriggersFunction', () => {
    const config = res.UserPool!.Properties.LambdaConfig as Record<string, unknown>
    const arn = { GetAtt: 'AuthTriggersFunction.Arn' }
    expect(config).toEqual({
      PreSignUp: arn,
      DefineAuthChallenge: arn,
      CreateAuthChallenge: arn,
      VerifyAuthChallengeResponse: arn,
    })
  })

  it('lets the app client use custom auth and refresh only, send the email at sign-up, never mark it verified', () => {
    const client = res.UserPoolClient!.Properties
    expect(client.ExplicitAuthFlows).toEqual(['ALLOW_CUSTOM_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'])
    // Cognito checks SignUp's attributes against WriteAttributes, so email must be writable to arrive at all.
    expect(client.WriteAttributes).toEqual(['email'])
    expect(client.WriteAttributes).not.toContain('email_verified')
    expect(client.ReadAttributes).toEqual(['email', 'email_verified'])
  })

  it('defines the trigger function with a 5 s timeout, put-only table access, and Cognito allowed to invoke it', () => {
    const fn = res.AuthTriggersFunction!.Properties
    expect(fn.Timeout).toBe(5)
    // Single-use tokens: one conditional PutItem per sign-in, nothing else.
    expect(fn.Policies).toEqual([
      { Statement: [{ Effect: 'Allow', Action: ['dynamodb:PutItem'], Resource: { GetAtt: 'Table.Arn' } }] },
    ])
    expect(res.AuthTriggersPermission!.Properties.Principal).toBe('cognito-idp.amazonaws.com')
    expect(res.AuthTriggersPermission!.Properties.SourceArn).toEqual({ GetAtt: 'UserPool.Arn' })
    expect(template.Parameters.AppleAudiences).toBeDefined()
    expect(template.Parameters.GoogleAudiences).toBeDefined()
  })

  it('expires used-token records with the table TTL on expiresAt', () => {
    expect(res.Table!.Properties.TimeToLiveSpecification).toEqual({ AttributeName: 'expiresAt', Enabled: true })
  })
})

describe('template.yaml: table indexes (ADR 0002)', () => {
  it('has exactly one local secondary index, lsi1 on (pk, lsi1sk), keys only, and no global one', () => {
    const props = res.Table!.Properties
    expect(props.GlobalSecondaryIndexes).toBeUndefined()
    expect(props.LocalSecondaryIndexes).toEqual([
      {
        IndexName: 'lsi1',
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'lsi1sk', KeyType: 'RANGE' },
        ],
        Projection: { ProjectionType: 'KEYS_ONLY' },
      },
    ])
    expect(props.AttributeDefinitions).toContainEqual({ AttributeName: 'lsi1sk', AttributeType: 'S' })
  })
})

describe('template.yaml: data that outlives the stack', () => {
  // Retain keeps the table and user pool when the stack is deleted or they are replaced. RetainExceptOnCreate also
  // lets a failed first deploy roll back cleanly: with plain Retain the rollback keeps them, and the next deploy
  // fails because the table name imontour-<stage> is taken.
  it.each(['Table', 'UserPool'])('%s is retained, except when the deploy that creates it rolls back', (name) => {
    const resource = res[name] as unknown as { DeletionPolicy: string; UpdateReplacePolicy: string }
    expect(resource.DeletionPolicy).toBe('RetainExceptOnCreate')
    expect(resource.UpdateReplacePolicy).toBe('Retain')
  })
})

describe('template.yaml: function roles the deploy role may create', () => {
  // SAM attaches AWSXrayWriteOnlyAccess to every function role when Tracing is set (even PassThrough, which is
  // Lambda's default), and bootstrap.yaml only lets CloudFormation attach AWSLambdaBasicExecutionRole and
  // AWSXRayDaemonWriteAccess: the first dev deploy failed on exactly that.
  it('sets no Tracing on any function', () => {
    const globals = (template as unknown as { Globals: { Function: Record<string, unknown> } }).Globals.Function
    expect(globals.Tracing).toBeUndefined()
    for (const [name, r] of Object.entries(res)) {
      if (r.Type === 'AWS::Serverless::Function') expect(r.Properties.Tracing, name).toBeUndefined()
    }
  })
})
