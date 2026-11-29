/**
 * Immediate Salary brand constants (env-overridable).
 * Logo files live under templates/assets/ — replace those binaries when the final logo arrives.
 */

const brand = {
  displayName: process.env.BRAND_DISPLAY_NAME || 'Immediate Salary',
  nbfcName: process.env.COMPANY_LEGAL_NAME || process.env.COMPANY_ACCOUNT_NAME || 'Lendigo Microcare',
  websiteUrl: String(process.env.WEBSITE_URL || process.env.FRONTEND_WEBSITE_URL || 'https://immediatesalary.com').replace(/\/$/, ''),
  websiteHost: 'immediatesalary.com',
  frontendUrl: String(process.env.FRONTEND_URL || 'https://loan.immediatesalary.com').replace(/\/$/, ''),
  apiPublicUrl: String(process.env.API_PUBLIC_URL || 'https://api.immediatesalary.com').replace(/\/$/, ''),
  supportEmail: process.env.SUPPORT_EMAIL || process.env.EMAIL_FROM || 'support@immediatesalary.com',
  emailFromDisplay: null, // set below
  watermark: 'IMMEDIATE SALARY',
  logoAlt: 'Immediate Salary',
};

brand.emailFromDisplay = `${brand.displayName} <${brand.supportEmail}>`;
brand.operatingAsLine = `${brand.nbfcName} (operating the ${brand.displayName} brand)`;

module.exports = brand;
