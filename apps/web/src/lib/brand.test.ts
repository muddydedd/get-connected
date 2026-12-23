import { describe, expect, it } from 'vitest'
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from './brand'

describe('product identity', () => {
  it('uses the approved lowercase product name', () => {
    expect(PRODUCT_NAME).toBe('getconnected')
  })

  it('keeps the landing description from the approved reference', () => {
    expect(PRODUCT_DESCRIPTION).toBe('Chat and play with university students across Bangladesh.')
  })
})
