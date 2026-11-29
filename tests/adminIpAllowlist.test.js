const { parseAllowlist, isIpAllowed, matchCidr } = require('../middleware/adminIpAllowlist');

describe('adminIpAllowlist', () => {
  test('parseAllowlist splits commas and whitespace', () => {
    expect(parseAllowlist('1.2.3.4, 10.0.0.0/8\n203.0.113.9')).toEqual([
      '1.2.3.4',
      '10.0.0.0/8',
      '203.0.113.9',
    ]);
  });

  test('exact IP match', () => {
    expect(isIpAllowed('203.0.113.9', ['203.0.113.9'])).toBe(true);
    expect(isIpAllowed('203.0.113.10', ['203.0.113.9'])).toBe(false);
  });

  test('CIDR match', () => {
    expect(matchCidr('10.1.2.3', '10.0.0.0/8')).toBe(true);
    expect(matchCidr('11.1.2.3', '10.0.0.0/8')).toBe(false);
    expect(matchCidr('203.0.113.5', '203.0.113.0/24')).toBe(true);
  });

  test('empty allowlist allows all', () => {
    expect(isIpAllowed('8.8.8.8', [])).toBe(true);
  });

  test('IPv4-mapped IPv6 prefix stripped', () => {
    expect(isIpAllowed('::ffff:10.0.0.5', ['10.0.0.0/8'])).toBe(true);
  });
});
