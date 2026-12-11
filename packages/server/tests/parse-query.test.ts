import { describe, it, expect } from 'vitest'
import { parseQuery } from '../src/query'

describe('parseQuery', () => {
  it('reads a + as a space, as form encoding (URLSearchParams) writes it', () => {
    expect(parseQuery('/list?title=Claude+memory%3A+notes.md')).toEqual({ title: 'Claude memory: notes.md' })
  })
  it('reads %20 as a space and %2B as a plus', () => {
    expect(parseQuery('/list?title=a%20b%2Bc')).toEqual({ title: 'a b+c' })
  })
  it('keeps an = inside a value', () => {
    expect(parseQuery('/list?search=a%3Db&x=c=d')).toEqual({ search: 'a=b', x: 'c=d' })
  })
  it('gives nothing for a URL without a query', () => {
    expect(parseQuery('/list')).toEqual({})
    expect(parseQuery(undefined)).toEqual({})
  })
})
