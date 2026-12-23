import { describe, expect, it } from 'vitest'
import { resolveGatewayPort } from './port.js'

describe('gateway listen port', () => {
  it('uses GATEWAY_PORT when it is set explicitly', () => {
    expect(resolveGatewayPort({ GATEWAY_PORT: '8080', PORT: '10000' }, 8080)).toBe(8080)
    expect(resolveGatewayPort({ GATEWAY_PORT: '9090' }, 8080)).toBe(9090)
  })

  it('uses the platform PORT when GATEWAY_PORT is absent', () => {
    expect(resolveGatewayPort({ PORT: '10000' }, 8080)).toBe(10000)
    expect(resolveGatewayPort({ PORT: ' 4321 ' }, 8080)).toBe(4321)
  })

  it('falls back to the env default when neither variable is usable', () => {
    expect(resolveGatewayPort({}, 8080)).toBe(8080)
    expect(resolveGatewayPort({ PORT: '', GATEWAY_PORT: '  ' }, 8080)).toBe(8080)
    expect(resolveGatewayPort({ PORT: 'not-a-port' }, 8080)).toBe(8080)
    expect(resolveGatewayPort({ PORT: '70000' }, 8080)).toBe(8080)
    expect(resolveGatewayPort({ PORT: '0' }, 8080)).toBe(8080)
    expect(resolveGatewayPort({ GATEWAY_PORT: 'abc', PORT: '10000' }, 8080)).toBe(8080)
  })
})
