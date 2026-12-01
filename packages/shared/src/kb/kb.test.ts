import { describe, expect, it } from 'vitest'

import { kbReadingMinutes, stripMarkdownImages } from './index'

describe('stripMarkdownImages', () => {
  it('заменяет картинку пробелом', () => {
    expect(stripMarkdownImages('a ![alt](https://x/y.png) b')).toBe('a   b')
  })
  it('пустой alt', () => {
    expect(stripMarkdownImages('![](u)x')).toBe(' x')
  })
  it('без скобки после ] текст остаётся', () => {
    expect(stripMarkdownImages('![x] text ![y](u)')).toBe('![x] text  ')
  })
  it('незакрытая ( оставляет текст', () => {
    expect(stripMarkdownImages('a ![x](unclosed')).toBe('a ![x](unclosed')
  })
  it('патологический ввод обрабатывается быстро', () => {
    const t0 = Date.now()
    stripMarkdownImages('!['.repeat(50000))
    stripMarkdownImages('![]('.repeat(50000))
    expect(Date.now() - t0).toBeLessThan(1000)
  })
})

describe('kbReadingMinutes', () => {
  it('не считает слова в ссылке картинки', () => {
    expect(kbReadingMinutes(`![${'w '.repeat(500)}](u)`)).toBe(1)
  })
})
