const {
  validateMagicBytes,
  sniffVideoMime,
} = require('../config/uploadValidation');

describe('video declaration MIME sniff / magic', () => {
  // Minimal WebM EBML header
  const webmBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00, 0x00]);
  // Minimal MP4 ftyp at offset 4
  const mp4Buf = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
  ]);

  test('sniffVideoMime distinguishes webm vs mp4', () => {
    expect(sniffVideoMime(webmBuf)).toBe('video/webm');
    expect(sniffVideoMime(mp4Buf)).toBe('video/mp4');
  });

  test('video/mp4 magic rejects WebM bytes', () => {
    expect(() => validateMagicBytes(webmBuf, 'video/mp4')).toThrow(/Not a valid MP4/);
  });

  test('video/mp4 magic accepts ftyp', () => {
    expect(validateMagicBytes(mp4Buf, 'video/mp4')).toBe(true);
  });

  test('video/webm magic accepts EBML and rejects ftyp-only as webm', () => {
    expect(validateMagicBytes(webmBuf, 'video/webm')).toBe(true);
    expect(() => validateMagicBytes(mp4Buf, 'video/webm')).toThrow(/Not a valid WebM/);
  });
});
