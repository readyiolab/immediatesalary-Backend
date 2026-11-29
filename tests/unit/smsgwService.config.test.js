/**
 * @jest-environment node
 */

describe('smsgwService isSmsgwConfigured', () => {
  const KEYS = [
    'SMSGW_USERNAME',
    'SMSGW_PASSWORD',
    'SMSGW_FROM',
    'DLT_SMS_HEADER',
    'SMSGW_PE_ID',
    'SMSGW_OTP_TEMPLATE_ID',
    'SMSGW_ACCEPT_LITERAL_PASSWORD',
  ];
  const saved = {};

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    jest.resetModules();
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.resetModules();
  });

  const load = () => {
    jest.resetModules();
    return require('../../services/notification/smsgwService');
  };

  const setComplete = (overrides = {}) => {
    process.env.SMSGW_USERNAME = 'realuser';
    process.env.SMSGW_PASSWORD = 'RealSecret1!';
    process.env.SMSGW_FROM = 'AARSFL';
    process.env.SMSGW_PE_ID = '1701160377744344676';
    process.env.SMSGW_OTP_TEMPLATE_ID = '1777179542956173348';
    // Keep key present so dotenv.config() does not re-inject .env values
    process.env.SMSGW_ACCEPT_LITERAL_PASSWORD = 'false';
    Object.assign(process.env, overrides);
  };

  test('rejects placeholder password PASSWORD', () => {
    setComplete({ SMSGW_PASSWORD: 'PASSWORD', SMSGW_ACCEPT_LITERAL_PASSWORD: 'false' });
    const { isSmsgwConfigured, isPlaceholderPassword } = load();
    expect(isPlaceholderPassword('PASSWORD')).toBe(true);
    expect(isSmsgwConfigured()).toBe(false);
  });

  test('allows literal PASSWORD when SMSGW_ACCEPT_LITERAL_PASSWORD=true', () => {
    setComplete({
      SMSGW_PASSWORD: 'PASSWORD',
      SMSGW_ACCEPT_LITERAL_PASSWORD: 'true',
    });
    const { isSmsgwConfigured, isPlaceholderPassword } = load();
    expect(isPlaceholderPassword('PASSWORD')).toBe(false);
    expect(isSmsgwConfigured()).toBe(true);
  });

  test('rejects empty FROM even if dotenv default would be BEFORE', () => {
    setComplete({ SMSGW_FROM: '', DLT_SMS_HEADER: '' });
    const { isSmsgwConfigured } = load();
    expect(isSmsgwConfigured()).toBe(false);
  });

  test('accepts complete real credentials', () => {
    setComplete();
    const { isSmsgwConfigured } = load();
    expect(isSmsgwConfigured()).toBe(true);
  });
});
