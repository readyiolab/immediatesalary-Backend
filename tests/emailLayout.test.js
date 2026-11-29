const {
  getZincEmailWrapper,
  emailGreeting,
  emailHeading,
  emailParagraph,
  emailDetailTable,
  emailNote,
  emailActionHint,
  formatInr,
  escapeHtml,
  buildPlainEmail,
  buildActionPlainText,
  emailButton,
  emailLinkFallback,
} = require('../utils/notification/emailLayout');

describe('emailLayout', () => {
  test('emailButton contains href, label, and high-contrast background', () => {
    const html = emailButton('Pay now', 'https://loan.lendigomicrocare.com/pay');
    expect(html).toContain('href="https://loan.lendigomicrocare.com/pay"');
    expect(html).toContain('Pay now');
    expect(html).toContain('#2563EB');
    expect(html).toContain('role="button"');
    expect(html).toContain('target="_blank"');
  });

  test('emailLinkFallback renders copy-paste URL block', () => {
    const html = emailLinkFallback('https://example.com/action');
    expect(html).toContain("If the button doesn't work");
    expect(html).toContain('https://example.com/action');
    expect(html).toContain('word-break:break-all');
  });

  test('buildPlainEmail with actionUrl includes button and plain URL fallback', () => {
    const html = buildPlainEmail(
      'Test email',
      '<p>Body</p>',
      'Open dashboard',
      'https://loan.lendigomicrocare.com/dashboard'
    );
    expect(html).toContain('Open dashboard');
    expect(html).toContain('https://loan.lendigomicrocare.com/dashboard');
    expect(html).toContain('#2563EB');
    expect(html).toContain("If the button doesn't work");
  });

  test('buildPlainEmail without actionUrl omits button block', () => {
    const html = buildPlainEmail('OTP', '<p>Your code is 123456</p>');
    expect(html).not.toContain('#2563EB');
    expect(html).not.toContain("If the button doesn't work");
  });

  test('buildActionPlainText includes action URL when provided', () => {
    const text = buildActionPlainText(
      ['Dear Customer,', 'Please complete e-sign.'],
      'Complete e-sign',
      'https://loan.lendigomicrocare.com/esign'
    );
    expect(text).toContain('Complete e-sign: https://loan.lendigomicrocare.com/esign');
  });

  test('action label without URL does not render button block', () => {
    const html = buildPlainEmail('Test', '<p>Body</p>', 'Open dashboard', null);
    expect(html).not.toContain('#2563EB');
  });
});
