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

type Statement = { Sid?: string; Effect: string; Action: string | string[]; Resource: unknown }
type Role = { Properties: { Policies: { PolicyDocument: { Statement: Statement[] } }[] } }
const bootstrap = parse(readFileSync('bootstrap.yaml', 'utf8'), { customTags: cfnTags }) as {
  Resources: Record<string, unknown>
}

describe('bootstrap.yaml: CloudFormation execution role', () => {
  const role = bootstrap.Resources.CloudFormationExecutionRole as Role
  const statements = role.Properties.Policies.flatMap((p) => p.PolicyDocument.Statement)

  // `sam deploy --role-arn` makes CloudFormation expand the SAM transform as this role,
  // which needs CreateChangeSet on the transform itself (the first dev deploy failed without it).
  it('may expand the SAM transform', () => {
    const transform = statements.find((s) => s.Sid === 'SamTransform')
    expect(transform).toMatchObject({
      Effect: 'Allow',
      Action: 'cloudformation:CreateChangeSet',
      Resource: { Sub: 'arn:${AWS::Partition}:cloudformation:${AWS::Region}:aws:transform/Serverless-2016-10-31' },
    })
  })

  // The stack tags (samconfig `tags`) reach the API stage; API Gateway authorizes tagging
  // as apigateway:TagResource (the second dev deploy failed on the default stage without it).
  it('may tag and untag the HTTP API and its stages', () => {
    const apis = statements.find((s) => s.Sid === 'HttpApis')!
    expect(apis.Action).toEqual(expect.arrayContaining(['apigateway:TagResource', 'apigateway:UntagResource']))
    expect(apis.Resource).toContainEqual({ Sub: 'arn:${AWS::Partition}:apigateway:${AWS::Region}::/apis/*' })
  })
})
