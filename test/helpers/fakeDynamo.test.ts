import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it } from 'vitest'
import { FakeDynamo } from './fakeDynamo.js'

const TABLE = 't'

async function seed(fake: FakeDynamo) {
  const put = (item: Record<string, unknown>) => fake.client.send(new PutCommand({ TableName: TABLE, Item: item }))
  await put({ pk: 'USER#a', sk: 'PROFILE', name: 'no index entry' })
  await put({ pk: 'USER#a', sk: 'TRIP#1', lsi1sk: 'TRIP#2026-01-02T00:00:00.000Z#1', name: 'second' })
  await put({ pk: 'USER#a', sk: 'TRIP#2', lsi1sk: 'TRIP#2026-01-01T00:00:00.000Z#2', name: 'first' })
  await put({ pk: 'USER#a', sk: 'TRIP#3', lsi1sk: 'TRIP#2026-01-03T00:00:00.000Z#3', name: 'third' })
  await put({ pk: 'USER#a', sk: 'FOLLOW#x', lsi1sk: 'FOLLOWER#2026-01-01T00:00:00.000Z#x' })
  await put({ pk: 'USER#b', sk: 'TRIP#9', lsi1sk: 'TRIP#2026-02-01T00:00:00.000Z#9' })
}

const query = (fake: FakeDynamo, extra: Record<string, unknown> = {}) =>
  fake.client.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'lsi1',
      KeyConditionExpression: 'pk = :pk AND begins_with(lsi1sk, :prefix)',
      ExpressionAttributeValues: { ':pk': 'USER#a', ':prefix': 'TRIP#' },
      ...extra,
    }),
  )

describe('FakeDynamo: Query on the local index lsi1', () => {
  it('answers in lsi1sk order, oldest first by default', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    const { Items } = await query(fake)
    expect(Items?.map((i) => i.sk)).toEqual(['TRIP#2', 'TRIP#1', 'TRIP#3'])
  })

  it('honours ScanIndexForward false: newest first', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    const { Items } = await query(fake, { ScanIndexForward: false })
    expect(Items?.map((i) => i.sk)).toEqual(['TRIP#3', 'TRIP#1', 'TRIP#2'])
  })

  it('returns keys only (pk, sk, lsi1sk), like a KEYS_ONLY index', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    const { Items } = await query(fake)
    for (const item of Items!) expect(Object.keys(item).sort()).toEqual(['lsi1sk', 'pk', 'sk'])
  })

  it('leaves out items without lsi1sk, other prefixes and other partitions', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    const all = await query(fake, {
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': 'USER#a' },
    })
    expect(all.Items?.map((i) => i.sk).sort()).toEqual(['FOLLOW#x', 'TRIP#1', 'TRIP#2', 'TRIP#3'])
    expect((await query(fake)).Items).toHaveLength(3)
  })

  it('pages with Limit and ExclusiveStartKey in either direction, covering every item once', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    for (const forward of [true, false]) {
      const seen: string[] = []
      let key: Record<string, unknown> | undefined
      do {
        const page = await query(fake, { Limit: 2, ScanIndexForward: forward, ExclusiveStartKey: key })
        seen.push(...page.Items!.map((i) => i.sk as string))
        key = page.LastEvaluatedKey
      } while (key)
      expect(seen).toEqual(forward ? ['TRIP#2', 'TRIP#1', 'TRIP#3'] : ['TRIP#3', 'TRIP#1', 'TRIP#2'])
    }
  })

  it('reports a LastEvaluatedKey with the index keys', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    const page = await query(fake, { Limit: 1, ScanIndexForward: false })
    expect(page.LastEvaluatedKey).toEqual({ pk: 'USER#a', sk: 'TRIP#3', lsi1sk: 'TRIP#2026-01-03T00:00:00.000Z#3' })
  })

  it('moves an item when its lsi1sk is rewritten', async () => {
    const fake = new FakeDynamo()
    await seed(fake)
    await fake.client.send(
      new PutCommand({
        TableName: TABLE,
        Item: { pk: 'USER#a', sk: 'TRIP#2', lsi1sk: 'TRIP#2026-03-01T00:00:00.000Z#2' },
      }),
    )
    const { Items } = await query(fake, { ScanIndexForward: false })
    expect(Items?.map((i) => i.sk)).toEqual(['TRIP#2', 'TRIP#3', 'TRIP#1'])
  })
})
