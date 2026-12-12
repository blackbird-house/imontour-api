/**
 * The parts of DynamoDB's expression language the fake understands, evaluated against an item:
 * conditions with `attribute_exists`, `attribute_not_exists`, `=`, `<>`, `<`, `<=`, `>`, `>=`, `AND`, `OR`, `NOT`
 * and parentheses; updates with `SET a = :v, b = b + :v` and `REMOVE a, b`. Names may be `#placeholders`.
 * Anything else throws, so a test never passes on an expression the fake silently misread.
 */

type Item = Record<string, unknown>
type Names = Record<string, string> | undefined
type Values = Record<string, unknown> | undefined

const TOKEN = /\s*(attribute_not_exists|attribute_exists|AND|OR|NOT|<>|<=|>=|=|<|>|\(|\)|,|[#:]?[A-Za-z0-9_]+)/y

function tokenize(expr: string): string[] {
  const tokens: string[] = []
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < expr.length) {
    const start = TOKEN.lastIndex
    const m = TOKEN.exec(expr)
    if (!m) {
      if (expr.slice(start).trim() === '') break
      throw new Error(`FakeDynamo: cannot parse expression near "${expr.slice(start)}"`)
    }
    tokens.push(m[1]!)
  }
  return tokens
}

const nameOf = (token: string, names: Names) => {
  if (!token.startsWith('#')) return token
  const n = names?.[token]
  if (n === undefined) throw new Error(`FakeDynamo: missing name ${token}`)
  return n
}

function operand(token: string, item: Item, names: Names, values: Values): unknown {
  if (token.startsWith(':')) {
    if (!values || !(token in values)) throw new Error(`FakeDynamo: missing value ${token}`)
    return values[token]
  }
  return item[nameOf(token, names)]
}

const compare = (op: string, a: unknown, b: unknown): boolean => {
  if (op === '=') return a === b
  if (op === '<>') return a !== b
  if (a === undefined || b === undefined || typeof a !== typeof b) return false
  const x = a as string | number
  const y = b as string | number
  return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y
}

/** True when `item` (undefined for no item) meets the condition. */
export function evaluateCondition(expr: string, item: Item | undefined, names: Names, values: Values): boolean {
  const tokens = tokenize(expr)
  const target = item ?? {}
  let i = 0
  const peek = () => tokens[i]
  const take = (expected?: string) => {
    const t = tokens[i++]
    if (t === undefined || (expected !== undefined && t !== expected)) {
      throw new Error(`FakeDynamo: expected ${expected ?? 'a token'} in "${expr}"`)
    }
    return t
  }

  const primary = (): boolean => {
    const t = take()
    if (t === '(') {
      const v = or()
      take(')')
      return v
    }
    if (t === 'NOT') return !primary()
    if (t === 'attribute_exists' || t === 'attribute_not_exists') {
      take('(')
      const name = nameOf(take(), names)
      take(')')
      const exists = item !== undefined && target[name] !== undefined
      return t === 'attribute_exists' ? exists : !exists
    }
    const op = take()
    if (!['=', '<>', '<', '<=', '>', '>='].includes(op)) throw new Error(`FakeDynamo: unsupported operator ${op}`)
    return compare(op, operand(t, target, names, values), operand(take(), target, names, values))
  }
  const and = (): boolean => {
    let v = primary()
    while (peek() === 'AND') {
      take()
      const r = primary()
      v = v && r
    }
    return v
  }
  const or = (): boolean => {
    let v = and()
    while (peek() === 'OR') {
      take()
      const r = and()
      v = v || r
    }
    return v
  }
  const result = or()
  if (i !== tokens.length) throw new Error(`FakeDynamo: trailing tokens in "${expr}"`)
  return result
}

/** Applies `SET … REMOVE …` to a copy of `item`. */
export function applyUpdate(expr: string, item: Item, names: Names, values: Values): Item {
  const out = structuredClone(item)
  const sections = expr
    .split(/\b(?=SET\b|REMOVE\b)/)
    .map((s) => s.trim())
    .filter(Boolean)
  for (const section of sections) {
    if (section.startsWith('SET ')) {
      for (const clause of section.slice(4).split(',')) {
        const m = /^\s*([#A-Za-z0-9_]+)\s*=\s*([#:A-Za-z0-9_]+)(?:\s*\+\s*([#:A-Za-z0-9_]+))?\s*$/.exec(clause)
        if (!m) throw new Error(`FakeDynamo: unsupported SET clause "${clause}"`)
        const left = operand(m[2]!, out, names, values)
        out[nameOf(m[1]!, names)] = m[3] ? (left as number) + (operand(m[3], out, names, values) as number) : left
      }
    } else if (section.startsWith('REMOVE ')) {
      for (const name of section.slice(7).split(',')) delete out[nameOf(name.trim(), names)]
    } else {
      throw new Error(`FakeDynamo: unsupported update "${section}"`)
    }
  }
  return out
}
