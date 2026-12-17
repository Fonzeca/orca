import { describe, expect, it } from 'vitest'
import { mergeSettings, parseJavaNavSettingsJson } from './java-nav-settings'

describe('Java settings JSON', () => {
  it('takes VS Code dotted keys and nested objects alike', () => {
    expect(
      parseJavaNavSettingsJson(
        '{"java.import.exclusions": ["**/x/**"], "java.import": {"maven": {"enabled": false}}, "java.bazel.log.level": "debug"}'
      )
    ).toEqual({
      value: {
        java: {
          import: { exclusions: ['**/x/**'], maven: { enabled: false } },
          bazel: { log: { level: 'debug' } }
        }
      }
    })
  })

  it('reports bad JSON and non-objects, and treats blank as nothing', () => {
    expect(parseJavaNavSettingsJson('{')).toHaveProperty('error')
    expect(parseJavaNavSettingsJson('[1]')).toEqual({ error: 'Expected a JSON object' })
    expect(parseJavaNavSettingsJson('  ')).toEqual({ value: {} })
  })

  it('merges over the defaults, replacing arrays', () => {
    expect(
      mergeSettings(
        { java: { import: { exclusions: ['a'], maven: { enabled: true } } } },
        { java: { import: { exclusions: ['b'] } } }
      )
    ).toEqual({ java: { import: { exclusions: ['b'], maven: { enabled: true } } } })
  })
})
