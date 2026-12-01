import { describe, expect, it } from 'vitest'

import { sanitizeScreen, sniffImageType } from './attachments'
import { readSupportStorageConfig } from './storage'

const bytes = (...b: number[]) => Uint8Array.from(b)
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))

/** Вложения и контекст (29.1.3): тип — по содержимому, экран — без query и токенов, настройки. */
describe('support attachments helpers', () => {
  it('detects PNG, JPEG and HEIC by the first bytes, not by the name', () => {
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe(
      'image/png',
    )
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toBe('image/jpeg')
    expect(sniffImageType(bytes(0, 0, 0, 0x18, ...ascii('ftypheic'), 0))).toBe('image/heic')
    expect(sniffImageType(bytes(0, 0, 0, 0x18, ...ascii('ftypmif1'), 0))).toBe('image/heic')
    // GIF, PDF, HTML, MP4 (ftyp, но не HEIF) и пустой файл — не принимаются
    expect(sniffImageType(bytes(...ascii('GIF89a')))).toBeNull()
    expect(sniffImageType(bytes(...ascii('%PDF-1.7')))).toBeNull()
    expect(sniffImageType(bytes(...ascii('<html><script>')))).toBeNull()
    expect(sniffImageType(bytes(0, 0, 0, 0x18, ...ascii('ftypisom')))).toBeNull()
    expect(sniffImageType(bytes())).toBeNull()
  })

  it('keeps the route of the screen without query, hash and token-like segments', () => {
    expect(sanitizeScreen('/m/events/12?ref=x#top')).toBe('/m/events/12')
    expect(sanitizeScreen('/support/t/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab')).toBe(
      '/support/t/:token',
    )
    expect(sanitizeScreen('https://evil.example/m/x')).toBe('/m/x')
    expect(sanitizeScreen('  ')).toBeNull()
    expect(sanitizeScreen(undefined)).toBeNull()
    expect(sanitizeScreen('/a'.repeat(300))!.length).toBeLessThanOrEqual(200)
  })

  it('reads storage settings: complete, absent, partial (names only, no secrets)', () => {
    const full = {
      SUPPORT_S3_ENDPOINT: 'https://s3.example',
      SUPPORT_S3_REGION: 'ru-1',
      SUPPORT_S3_BUCKET: 'vt-support',
      SUPPORT_S3_ACCESS_KEY_ID: 'AK',
      SUPPORT_S3_SECRET_ACCESS_KEY: 'SECRET',
    }
    expect(readSupportStorageConfig(full)).toEqual({
      config: {
        endpoint: 'https://s3.example',
        region: 'ru-1',
        bucket: 'vt-support',
        accessKeyId: 'AK',
        secretAccessKey: 'SECRET',
      },
      missing: [],
    })
    expect(readSupportStorageConfig({})).toEqual({ config: null, missing: [] })
    const partial = readSupportStorageConfig({ ...full, SUPPORT_S3_SECRET_ACCESS_KEY: ' ' })
    expect(partial).toEqual({ config: null, missing: ['SUPPORT_S3_SECRET_ACCESS_KEY'] })
    expect(JSON.stringify(partial)).not.toContain('AK')
    expect(readSupportStorageConfig({ ...full, SUPPORT_S3_ENDPOINT: 'ftp://x' }).config).toBeNull()
  })
})
