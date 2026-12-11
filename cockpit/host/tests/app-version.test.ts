import { describe, it, expect } from 'vitest'
import { FALLBACK_CHANNEL, UPDATE_CHANNELS, channelOfVersion, compareVersions, inUpdateChannel, isAppVersion, isUpdateChannel, minorOf, offeredChannels } from '../src/domain/app-version.js'

describe('app versions', () => {
  it('accepts X.Y.Z with an optional pre-release, nothing else', () => {
    for (const v of ['0.21.5', '0.22.0-alpha.1', '0.22.0-alpha.10', '1.0.0-rc.1', '1.0.0-0.3.7', '1.0.0-x-y.2']) expect(isAppVersion(v)).toBe(true)
    for (const v of ['', 'v0.21.5', '0.21', '0.21.5.1', '0.22.0-', '0.22.0-alpha..1', '0.22.0+build.1', '0.22.0-alpha_1', '../0.21.5', 7]) expect(isAppVersion(v)).toBe(false)
  })

  it('orders the release core numerically', () => {
    expect(compareVersions('0.18.10', '0.18.9')).toBeGreaterThan(0)
    expect(compareVersions('0.9.1', '0.18.0')).toBeLessThan(0)
    expect(compareVersions('0.21.5', '0.21.5')).toBe(0)
  })

  it('orders pre-releases by semver precedence', () => {
    expect(compareVersions('0.22.0-alpha.3', '0.22.0-alpha.10')).toBeLessThan(0)
    expect(compareVersions('0.22.0-alpha.10', '0.22.0')).toBeLessThan(0)
    expect(compareVersions('0.22.0', '0.22.0-alpha.10')).toBeGreaterThan(0)
    expect(compareVersions('0.22.0-alpha.1', '0.21.153')).toBeGreaterThan(0)
    expect(compareVersions('0.22.0-alpha.1', '0.22.0-alpha.1')).toBe(0)
    // numeric identifiers sort before alphanumeric ones; a longer set wins on an equal prefix
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBeLessThan(0)
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(0)
    expect(compareVersions('1.0.0-alpha.beta', '1.0.0-beta')).toBeLessThan(0)
    const sorted = ['0.22.0', '0.22.0-alpha.10', '0.21.153', '0.22.0-alpha.3', '0.22.0-alpha.1'].sort(compareVersions)
    expect(sorted).toEqual(['0.21.153', '0.22.0-alpha.1', '0.22.0-alpha.3', '0.22.0-alpha.10', '0.22.0'])
  })

  it('takes the schema minor of a pre-release', () => {
    expect(minorOf('0.22.0-alpha.4')).toBe('0.22')
  })

  it('knows the three update channels', () => {
    expect(UPDATE_CHANNELS).toEqual(['stable', 'beta', 'alpha'])
    expect(isUpdateChannel('stable')).toBe(true)
    expect(isUpdateChannel('beta')).toBe(true)
    expect(isUpdateChannel('alpha')).toBe(true)
    expect(isUpdateChannel('next')).toBe(false)
    expect(isUpdateChannel(undefined)).toBe(false)
  })

  it('takes the channel of a version from its pre-release, any other than beta.N being alpha', () => {
    expect(channelOfVersion('0.28.0')).toBe('stable')
    expect(channelOfVersion('0.28.0-beta.2')).toBe('beta')
    expect(channelOfVersion('0.28.0-alpha.3')).toBe('alpha')
    expect(channelOfVersion('0.28.0-rc.1')).toBe('alpha')
    expect(channelOfVersion('0.28.0-beta')).toBe('alpha')
    expect(channelOfVersion('0.28.0-beta.2.1')).toBe('alpha')
  })

  it('offers each channel its own versions and those of the channels before it', () => {
    const matrix: Array<[string, Record<string, boolean>]> = [
      ['0.28.0', { stable: true, beta: true, alpha: true }],
      ['0.28.0-beta.2', { stable: false, beta: true, alpha: true }],
      ['0.28.0-alpha.3', { stable: false, beta: false, alpha: true }],
      ['0.28.0-rc.1', { stable: false, beta: false, alpha: true }],
    ]
    for (const [version, inChannel] of matrix) {
      for (const channel of UPDATE_CHANNELS) expect(inUpdateChannel(version, channel), `${version} on ${channel}`).toBe(inChannel[channel])
    }
  })

  it('falls back to beta', () => {
    expect(FALLBACK_CHANNEL).toBe('beta')
  })

  it('offers the channels the account allows; before it is known, stable and beta, and alpha only to a cockpit on it', () => {
    expect(offeredChannels(null, 'alpha')).toEqual(['stable', 'beta', 'alpha'])
    expect(offeredChannels(null, 'stable')).toEqual(['stable', 'beta'])
    expect(offeredChannels(null, 'beta')).toEqual(['stable', 'beta'])
    expect(offeredChannels(['stable', 'beta'], 'alpha')).toEqual(['stable', 'beta'])
    expect(offeredChannels(['stable', 'beta', 'alpha'], 'stable')).toEqual(['stable', 'beta', 'alpha'])
    expect(offeredChannels(['alpha', 'stable'], 'stable')).toEqual(['stable', 'alpha'])
  })
})
