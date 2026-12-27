import { describe, expect, it, vi } from 'vitest';
import {
  isPrivateOrReservedIp,
  parseSafePublicHttpsUrl,
  resolveVisionPreview,
  searchStockPhotos,
} from '../../api/_lib/visionMedia';
import {
  isSafeVisionImageUrl,
  sanitizeVisionBoardItem,
} from '../services/visionBoardService';

describe('visionMedia server safeguards', () => {
  it('blocks loopback, private, metadata, and IPv4-mapped private addresses', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.0.10')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.25')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('151.101.0.84')).toBe(false);
  });

  it('rejects non-HTTPS, credentialed, custom-port, and localhost URLs', () => {
    expect(() => parseSafePublicHttpsUrl('http://example.com/a.jpg')).toThrow();
    expect(() => parseSafePublicHttpsUrl('https://user:pass@example.com/a.jpg')).toThrow();
    expect(() => parseSafePublicHttpsUrl('https://example.com:8080/a.jpg')).toThrow();
    expect(() => parseSafePublicHttpsUrl('https://localhost/secret')).toThrow();
    expect(() => parseSafePublicHttpsUrl('https://127.0.0.1/secret')).toThrow();
    expect(parseSafePublicHttpsUrl('https://www.pinterest.com/pin/12345/').hostname).toBe('www.pinterest.com');
  });

  it('extracts and upgrades Pinterest og:image previews safely', async () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Quiet Studio Desk | Pinterest" />
        <meta property="og:image" content="https://i.pinimg.com/236x/ab/cd/ef/abcdef.jpg?foo=1&amp;bar=2" />
      </head></html>
    `;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );
    const lookupMock = vi.fn().mockResolvedValue([{ address: '151.101.0.84', family: 4 }]);

    const result = await resolveVisionPreview('https://www.pinterest.com/pin/123456/', {
      fetchImpl: fetchMock as unknown as typeof fetch,
      lookup: lookupMock,
    });

    expect(result.sourceType).toBe('pinterest');
    expect(result.imageUrl).toBe('https://i.pinimg.com/736x/ab/cd/ef/abcdef.jpg?foo=1&bar=2');
    expect(result.title).toBe('Quiet Studio Desk');
  });

  it('blocks redirect hops to private IP addresses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('', {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      }),
    );
    const lookupMock = vi.fn().mockResolvedValue([{ address: '151.101.0.84', family: 4 }]);

    await expect(
      resolveVisionPreview('https://pin.it/abc123', {
        fetchImpl: fetchMock as unknown as typeof fetch,
        lookup: lookupMock,
      }),
    ).rejects.toThrow();
  });

  it('returns configured: false gracefully when no stock API keys are present', async () => {
    const prevUnsplash = process.env.UNSPLASH_ACCESS_KEY;
    const prevPexels = process.env.PEXELS_API_KEY;
    delete process.env.UNSPLASH_ACCESS_KEY;
    delete process.env.PEXELS_API_KEY;
    try {
      const res = await searchStockPhotos('mountain sunrise');
      expect(res.configured).toBe(false);
      expect(res.results).toEqual([]);
    } finally {
      if (prevUnsplash !== undefined) process.env.UNSPLASH_ACCESS_KEY = prevUnsplash;
      if (prevPexels !== undefined) process.env.PEXELS_API_KEY = prevPexels;
    }
  });
});

describe('visionBoardService client validation', () => {
  it('accepts safe HTTPS and raster base64 images and rejects dangerous schemes', () => {
    expect(isSafeVisionImageUrl('https://i.pinimg.com/736x/11/22/33/img.jpg')).toBe(true);
    expect(isSafeVisionImageUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
    expect(isSafeVisionImageUrl('data:image/webp;base64,UklGR')).toBe(true);
    expect(isSafeVisionImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafeVisionImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeVisionImageUrl('http://insecure.example/a.jpg')).toBe(false);
  });

  it('sanitizes and bounds vision board items cleanly', () => {
    const item = sanitizeVisionBoardItem({
      id: 'vb_test-1',
      imageUrl: 'https://images.unsplash.com/photo-123',
      sourceType: 'unsplash',
      caption: 'A'.repeat(250),
      pillar: 'Freedom',
      goalId: 'goal-1',
      order: -5,
      createdAt: '2026-12-26T00:00:00.000Z',
    });

    expect(item).not.toBeNull();
    expect(item?.caption?.length).toBe(160);
    expect(item?.order).toBe(0);
    expect(item?.goalId).toBe('goal-1');
  });
});
