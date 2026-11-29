/**
 * Plain, bank-style transactional email layout — no heavy colours or marketing UI.
 */

const brand = require('../brand');

// Prefer EMAIL_LOGO_URL when a hosted logo is available; otherwise embed local PNG (Outlook-safe).
const { getLogoDataUri } = require('../../templates/logoAsset');
const EMAIL_LOGO_URL = process.env.EMAIL_LOGO_URL || getLogoDataUri();

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const formatInr = (amount) => `₹${parseFloat(amount || 0).toLocaleString('en-IN')}`;

const emailParagraph = (text) =>
  `<p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#222222;">${text}</p>`;

const emailGreeting = (name) => emailParagraph(`Dear ${escapeHtml(name)},`);

const emailHeading = (text) =>
  `<p style="margin:0 0 16px 0;font-size:15px;font-weight:bold;color:#111111;">${escapeHtml(text)}</p>`;

const emailDetailTable = (rows = []) => {
  const body = rows
    .map(
      ([label, value]) => `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid #eeeeee;color:#555555;font-size:13px;width:48%;vertical-align:top;">${escapeHtml(label)}</td>
      <td style="padding:8px 0;border-bottom:1px solid #eeeeee;color:#111111;font-size:13px;text-align:right;font-weight:600;vertical-align:top;">${value}</td>
    </tr>`
    )
    .join('');
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 16px 0;border-collapse:collapse;">${body}</table>`;
};

const emailNote = (text) =>
  `<p style="margin:16px 0 0 0;font-size:12px;line-height:1.5;color:#666666;">${text}</p>`;

const emailActionHint = (text) =>
  emailParagraph(`<strong>What to do next:</strong> ${text}`);

const emailSubheading = (text) =>
  `<p style="margin:22px 0 10px 0;font-size:15px;font-weight:bold;color:#111111;">${escapeHtml(text)}</p>`;

/** items: [lead, rest] pairs (lead rendered bold) or plain HTML strings */
const emailBulletList = (items = []) => {
  const rows = items
    .map((item) => {
      const html = Array.isArray(item) ? `<strong>${item[0]}</strong>${item[1] || ''}` : item;
      return `<li style="margin:0 0 8px 0;font-size:14px;line-height:1.6;color:#222222;">${html}</li>`;
    })
    .join('');
  return `<ul style="margin:0 0 14px 0;padding:0 0 0 20px;">${rows}</ul>`;
};

const emailSignoff = (text) =>
  `<p style="margin:22px 0 0 0;font-size:14px;line-height:1.6;font-weight:bold;color:#111111;">${text}</p>`;

const emailDisclaimer = (text) =>
  `<p style="margin:14px 0 0 0;font-size:11px;line-height:1.5;font-style:italic;color:#777777;">${text}</p>`;

const emailButton = (label, url) => {
  const safeLabel = escapeHtml(label);
  const safeUrl = escapeHtml(url);
  return `
<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin:20px 0 0 0;">
  <tr>
    <td align="center" bgcolor="#2563EB" style="border-radius:8px;background-color:#2563EB;">
      <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" role="button"
         style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;min-height:44px;line-height:16px;box-sizing:border-box;">
        ${safeLabel}
      </a>
    </td>
  </tr>
</table>`;
};

const emailLinkFallback = (url) => {
  const safeUrl = escapeHtml(url);
  return `
<p style="margin:14px 0 0 0;font-size:12px;line-height:1.5;color:#666666;">
  If the button doesn't work, copy and paste this link into your browser:
</p>
<p style="margin:6px 0 0 0;padding:10px 12px;background-color:#f5f5f5;border:1px solid #e5e5e5;border-radius:6px;font-size:12px;line-height:1.5;color:#333333;word-break:break-all;font-family:Consolas,Monaco,'Courier New',monospace;">
  ${safeUrl}
</p>`;
};

const buildActionPlainText = (lines = [], actionLabel = null, actionUrl = null) => {
  const body = lines.filter(Boolean).join('\n\n');
  if (actionLabel && actionUrl) {
    return `${body}\n\n${actionLabel}: ${actionUrl}\n\nThis is an automated message from ${brand.displayName}.`;
  }
  return `${body}\n\nThis is an automated message from ${brand.displayName}.`;
};

const buildPlainEmail = (title, content, actionLabel = null, actionUrl = null, options = {}) => {
  const safeTitle = escapeHtml(title);
  const actionBlock =
    actionLabel && actionUrl
      ? `${emailButton(actionLabel, actionUrl)}${emailLinkFallback(actionUrl)}`
      : '';

  const headerRow = options.bare
    ? ''
    : `<tr>
            <td style="padding:18px 24px;border-bottom:1px solid #eeeeee;">
              <img src="${EMAIL_LOGO_URL}" alt="${brand.logoAlt}" height="40" style="display:block;height:40px;width:auto;border:0;outline:none;text-decoration:none;font-size:15px;font-weight:bold;color:#111111;" />
              <p style="margin:8px 0 0 0;font-size:12px;color:#666666;">${safeTitle}</p>
            </td>
          </tr>`;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f4;font-family:Arial,Helvetica,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f4;padding:24px 12px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border:1px solid #dddddd;">
          ${headerRow}
          <tr>
            <td style="padding:24px;color:#222222;font-size:14px;line-height:1.6;">
              ${content}
              ${actionBlock}
              ${options.afterAction || ''}
            </td>
          </tr>
          <tr>
            <td style="padding:14px 24px;border-top:1px solid #eeeeee;background-color:#fafafa;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#888888;">This is an automated message. Please do not reply to this email.</p>
              <p style="margin:6px 0 0 0;font-size:11px;color:#aaaaaa;">&copy; ${new Date().getFullYear()} ${brand.displayName}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

/** @deprecated Use buildPlainEmail — kept for existing imports */
const getZincEmailWrapper = (title, content, actionLabel, actionUrl, options = {}) =>
  buildPlainEmail(title, content, actionLabel, actionUrl, options);

module.exports = {
  escapeHtml,
  formatInr,
  emailParagraph,
  emailGreeting,
  emailHeading,
  emailDetailTable,
  emailNote,
  emailActionHint,
  emailSubheading,
  emailBulletList,
  emailSignoff,
  emailDisclaimer,
  emailButton,
  emailLinkFallback,
  buildActionPlainText,
  buildPlainEmail,
  getZincEmailWrapper,
};
