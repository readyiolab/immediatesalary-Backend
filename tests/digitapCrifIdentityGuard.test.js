/**
 * PAN identity guard — prevents storing/reusing another subscriber's CRIF file.
 */
const {
  normalizePan,
  collectBureauPans,
  isBureauPanMismatch,
  reportPanCompatible,
} = require('../services/credit/digitapCrifPayload');

describe('Digitap CRIF bureau PAN identity guard', () => {
  test('normalizePan strips spaces and lowercases', () => {
    expect(normalizePan(' bg app2022e ')).toBe('BGAPP2022E');
    expect(normalizePan('')).toBeNull();
    expect(normalizePan(null)).toBeNull();
  });

  test('collectBureauPans reads variation objects and scalars', () => {
    expect(
      collectBureauPans([{ value: 'BNZPR4090N' }, { VALUE: 'bgapp2022e' }], 'AOKPP6243E')
    ).toEqual(['BNZPR4090N', 'BGAPP2022E', 'AOKPP6243E']);
  });

  test('isBureauPanMismatch is false when either side is unknown', () => {
    expect(isBureauPanMismatch('BGAPP2022E', [])).toBe(false);
    expect(isBureauPanMismatch(null, ['BNZPR4090N'])).toBe(false);
    expect(isBureauPanMismatch('BGAPP2022E', ['BGAPP2022E'])).toBe(false);
  });

  test('isBureauPanMismatch is true when sent PAN differs from all bureau PANs', () => {
    // Pravin-style: applicant PAN vs Rajaperumal bureau file
    expect(isBureauPanMismatch('BGAPP2022E', ['BNZPR4090N'])).toBe(true);
    expect(isBureauPanMismatch('BGAPP2022E', [{ value: 'BNZPR4090N' }, { value: 'AOKPP6243E' }])).toBe(
      true
    );
  });

  test('isBureauPanMismatch is false when any bureau PAN matches', () => {
    expect(
      isBureauPanMismatch('BGAPP2022E', [{ value: 'BNZPR4090N' }, { value: 'BGAPP2022E' }])
    ).toBe(false);
  });

  test('reportPanCompatible requireKnown skips unknown for reuse', () => {
    expect(reportPanCompatible('BGAPP2022E', [], { requireKnown: true })).toBe(false);
    expect(reportPanCompatible(null, ['BGAPP2022E'], { requireKnown: true })).toBe(false);
    expect(reportPanCompatible('BGAPP2022E', ['BGAPP2022E'], { requireKnown: true })).toBe(true);
    expect(reportPanCompatible('BGAPP2022E', ['BNZPR4090N'], { requireKnown: true })).toBe(false);
  });

  test('reportPanCompatible display mode allows unknown but blocks proven mismatch', () => {
    expect(reportPanCompatible('BGAPP2022E', [], { requireKnown: false })).toBe(true);
    expect(reportPanCompatible('BGAPP2022E', ['BNZPR4090N'], { requireKnown: false })).toBe(false);
    expect(reportPanCompatible('BGAPP2022E', ['BGAPP2022E'], { requireKnown: false })).toBe(true);
  });
});
