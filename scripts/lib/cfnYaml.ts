/** Reads a CloudFormation/SAM template with its short-form tags (!Ref, !Sub, ...) as plain values: enough to inspect the structure. */

import { parse, type Tags } from 'yaml'

const cfnTags: Tags = ['Ref', 'Sub', 'GetAtt', 'If', 'FindInMap', 'Equals', 'Not', 'Select', 'Split', 'Join'].flatMap(
  (name) =>
    (['scalar', 'seq'] as const).map((collection) => ({
      tag: `!${name}`,
      collection: collection === 'seq' ? ('seq' as const) : undefined,
      resolve: (value: unknown) => ({ [name]: value }),
    })),
) as Tags

export const parseTemplate = (text: string): { Resources?: Record<string, unknown> } =>
  parse(text, { customTags: cfnTags }) as { Resources?: Record<string, unknown> }
