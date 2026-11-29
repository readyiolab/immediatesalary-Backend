const {
  isAllowedCallRecording,
  resolveAudioMime,
} = require('../config/uploadValidation');

describe('isAllowedCallRecording', () => {
  test('allows mpeg/mpg video/mpeg phone dumps', () => {
    expect(
      isAllowedCallRecording({ originalname: 'ref-call.mpeg', mimetype: 'video/mpeg' })
    ).toBe(true);
    expect(
      isAllowedCallRecording({ originalname: 'ref-call.mpg', mimetype: 'video/mpeg' })
    ).toBe(true);
    expect(
      isAllowedCallRecording({ name: 'dump.mpeg', type: 'video/mpeg' })
    ).toBe(true);
  });

  test('allows common audio recordings', () => {
    expect(
      isAllowedCallRecording({ originalname: 'a.mp3', mimetype: 'audio/mpeg' })
    ).toBe(true);
    expect(
      isAllowedCallRecording({ originalname: 'a.m4a', mimetype: 'audio/mp4' })
    ).toBe(true);
    expect(
      isAllowedCallRecording({ originalname: 'a.amr', mimetype: 'audio/amr' })
    ).toBe(true);
    expect(
      isAllowedCallRecording({ originalname: 'a.mov', mimetype: 'video/quicktime' })
    ).toBe(true);
  });

  test('rejects non-media files', () => {
    expect(
      isAllowedCallRecording({ originalname: 'malware.exe', mimetype: 'application/octet-stream' })
    ).toBe(false);
    expect(
      isAllowedCallRecording({ originalname: 'doc.pdf', mimetype: 'application/pdf' })
    ).toBe(false);
    expect(
      isAllowedCallRecording({ originalname: 'photo.jpg', mimetype: 'image/jpeg' })
    ).toBe(false);
  });
});

describe('resolveAudioMime for recordings', () => {
  test('keeps video/mpeg for .mpeg files', () => {
    expect(resolveAudioMime('call.mpeg', 'video/mpeg')).toBe('video/mpeg');
    expect(resolveAudioMime('call.mpg', '')).toBe('video/mpeg');
  });
});
