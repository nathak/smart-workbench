import { expect, test } from 'claude-code/testing'

import { statVersion, writeOutcome } from '../hooks/compat'

test('a file version is taken only when the engine gives a finite number', () => {
  expect(statVersion({ kind: 'file', size: 3, mtimeMs: 1, version: 7 })).toBe(7)
  expect(statVersion({ kind: 'file', size: 3, mtimeMs: 1 })).toBeUndefined()
  expect(statVersion({ version: '7' })).toBeUndefined()
  expect(statVersion({ version: Number.NaN })).toBeUndefined()
  expect(statVersion(null)).toBeUndefined()
  expect(statVersion(undefined)).toBeUndefined()
  expect(statVersion('x')).toBeUndefined()
})

test('a versioned write that was beaten is a miss; any other answer, including none, is a write', () => {
  expect(writeOutcome({ isSet: false, version: 4 })).toBe('missed')
  expect(writeOutcome({ isSet: true, version: 4 })).toBe('ok')
  expect(writeOutcome(undefined)).toBe('ok')
  expect(writeOutcome(null)).toBe('ok')
  expect(writeOutcome('written')).toBe('ok')
})
