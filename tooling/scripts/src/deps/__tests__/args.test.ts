import { describe, expect, it } from 'vitest'

import { PreconditionError } from '../../lib/errors.ts'
import { parseDepsArgs } from '../args.ts'

describe('parseDepsArgs', () => {
  it('空参数 / help 返回 help', () => {
    expect(parseDepsArgs([])).toEqual({ kind: 'help' })
    expect(parseDepsArgs(['--help'])).toEqual({ kind: 'help' })
    expect(parseDepsArgs(['help'])).toEqual({ kind: 'help' })
  })

  it('add：位置参数与 --to / --dev 任意顺序', () => {
    expect(parseDepsArgs(['add', 'is-number@7.0.0', '--to', '@walnut/server'])).toEqual({
      kind: 'add',
      name: 'is-number',
      version: '7.0.0',
      to: '@walnut/server',
      dev: false,
    })
    expect(parseDepsArgs(['add', '--dev', '--to=root', 'ms@2.1.3'])).toEqual({
      kind: 'add',
      name: 'ms',
      version: '2.1.3',
      to: 'root',
      dev: true,
    })
  })

  it('upgrade / verify', () => {
    expect(parseDepsArgs(['upgrade', 'vue@3.5.48'])).toEqual({
      kind: 'upgrade',
      name: 'vue',
      version: '3.5.48',
    })
    expect(parseDepsArgs(['verify'])).toEqual({ kind: 'verify' })
  })

  it.each([
    ['add', 'is-number@7.0.0'],
    ['add', '--to', 'root'],
    ['add', 'is-number@^7.0.0', '--to', 'root'],
    ['add', 'is-number@latest', '--to', 'root'],
    ['add', 'a@1.0.0', 'b@2.0.0', '--to', 'root'],
    ['add', 'is-number@7.0.0', '--to'],
    ['add', 'is-number@7.0.0', '--to', 'root', '--nope'],
    ['upgrade'],
    ['upgrade', 'a@1.0.0', 'b@2.0.0'],
    ['upgrade', 'a@1.0.0', '--dev'],
    ['verify', '--json'],
    ['remove', 'is-number@7.0.0'],
  ])('非法输入判 PreconditionError：%j', (...argv) => {
    expect(() => parseDepsArgs(argv)).toThrow(PreconditionError)
  })
})
