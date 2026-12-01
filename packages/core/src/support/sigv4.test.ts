import { describe, expect, it } from 'vitest'

import { deriveSigningKey, presignUrl } from './sigv4'

/**
 * Подпись AWS SigV4 (29.1.3) на node:crypto. Векторы — из документации AWS: ключ подписи
 * («Examples of how to derive a signing key») и подписанная ссылка S3 («Authenticating Requests:
 * Using Query Parameters», GET examplebucket/test.txt на сутки).
 */
describe('sigv4', () => {
  it('derives the documented signing key', () => {
    const key = deriveSigningKey(
      'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      '20120215',
      'us-east-1',
      'iam',
    )
    expect(key.toString('hex')).toBe(
      'f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d',
    )
  })

  it('presigns the documented S3 GET example', () => {
    const url = presignUrl({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      now: new Date('2013-05-24T00:00:00Z'),
      expiresIn: 86400,
    })
    const u = new URL(url)
    expect(u.origin + u.pathname).toBe('https://examplebucket.s3.amazonaws.com/test.txt')
    expect(u.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(u.searchParams.get('X-Amz-Credential')).toBe(
      'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request',
    )
    expect(u.searchParams.get('X-Amz-Date')).toBe('20130524T000000Z')
    expect(u.searchParams.get('X-Amz-Expires')).toBe('86400')
    expect(u.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
    expect(u.searchParams.get('X-Amz-Signature')).toBe(
      'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    )
  })

  it('signs extra headers and response overrides; any change breaks the signature', () => {
    const base = {
      method: 'PUT' as const,
      url: 'http://127.0.0.1:9000/bucket/support/a b',
      region: 'ru-1',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
      now: new Date('2026-12-01T10:00:00Z'),
      expiresIn: 300,
      headers: { 'Content-Type': 'image/png', 'Content-Length': '10' },
    }
    const a = new URL(presignUrl(base))
    expect(a.pathname).toBe('/bucket/support/a%20b')
    expect(a.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host')
    const b = new URL(presignUrl({ ...base, headers: { ...base.headers, 'Content-Length': '11' } }))
    expect(b.searchParams.get('X-Amz-Signature')).not.toBe(a.searchParams.get('X-Amz-Signature'))
    const g = new URL(
      presignUrl({
        ...base,
        method: 'GET',
        headers: {},
        query: { 'response-content-disposition': 'attachment; filename="x.png"' },
      }),
    )
    expect(g.searchParams.get('response-content-disposition')).toBe('attachment; filename="x.png"')
    expect(g.search).toContain(
      'response-content-disposition=attachment%3B%20filename%3D%22x.png%22',
    )
  })
})
