const {
  mapDigitapCrifResponse,
  getCreditReport,
  parseWorstDpdFromHistory,
} = require('../modules/credit-decision/integrations/digitapCrifMapper');
const {
  buildGeneratePayload,
  capFiDateRangeMonths,
  monthToRangeDates,
  monthStamp,
} = require('../services/account-aggregator/digitapBankDataService');
const { resolveBankDeleteBaseUrl, basicAuthHeader } = require('../services/digitap/digitapClient');
const hardik = require('./fixtures/digitap-crif-101-hardik.json');
const b2cV11 = require('./fixtures/digitap-crif-101-b2c-v11.json');

describe('digitapCrifMapper — Digitap credit_report shape', () => {
  test('Hardik 101 fixture → score 754, 9 tradelines, inquiries, history, trends', () => {
    const { mapped, tradelines, hasResultJson, hasResultPdf, resultCode } =
      mapDigitapCrifResponse(hardik);

    expect(resultCode).toBe(101);
    expect(hasResultJson).toBe(true);
    expect(hasResultPdf).toBe(false);
    expect(mapped.cibil_score).toBe(754);
    expect(tradelines).toHaveLength(9);
    expect(mapped.total_accounts).toBe(9);
    expect(mapped.active_accounts).toBe(5);
    expect(mapped.closed_accounts).toBe(4);
    expect(mapped.hard_inquiries_6months).toBe(2);
    expect(mapped.credit_history_length_months).toBe(74);
    expect(mapped.secured_loans).toBe(3);
    expect(mapped.unsecured_loans).toBe(6);
    expect(mapped.score_type).toBeTruthy();
    expect(mapped.score_trends).toBeTruthy();
    expect(Array.isArray(mapped.score_trends.values)).toBe(true);
    expect(mapped.score_trends.values.length).toBeGreaterThan(0);
    expect(mapped.identity_variations).toBeTruthy();
    expect(mapped.identity_variations.names.length).toBeGreaterThan(0);
    expect(mapped.verification_status).toBe('verified');
  });

  test('API Doc v1.1 B2C-REPORT shape → score 510, hyphen tradelines', () => {
    const { mapped, tradelines, hasResultJson, resultCode } = mapDigitapCrifResponse(b2cV11);
    expect(resultCode).toBe(101);
    expect(hasResultJson).toBe(true);
    expect(mapped.cibil_score).toBe(510);
    expect(tradelines).toHaveLength(2);
    expect(tradelines[0].account_type).toBe('Other');
    expect(tradelines[0].status).toBe('closed');
    expect(tradelines[0].sanctioned_amount).toBe(1000);
    expect(tradelines[1].status).toBe('active');
    expect(tradelines[1].sanctioned_amount).toBe(11000);
    expect(tradelines[1].current_balance).toBe(25684);
    expect(tradelines[1].dpd).toBeGreaterThanOrEqual(30);
    expect(mapped.hard_inquiries_6months).toBe(20);
    expect(mapped.credit_history_length_months).toBe(52);
    expect(mapped.identity_variations?.names?.length).toBeGreaterThan(0);
    expect(mapped.score_type).toMatch(/PERFORM/i);
  });

  test('unwraps credit_report and prefers security_status', () => {
    const report = getCreditReport(hardik.result.result_json);
    expect(report.customer_identity?.name).toBe('HARDIK KUMAR');
    const tw = report.response.find((a) => /two-wheeler/i.test(a.acct_type));
    expect(tw.security_status).toMatch(/secured/i);
    const mapped = mapDigitapCrifResponse(hardik);
    const tl = mapped.tradelines.find((t) => /two-wheeler/i.test(t.account_type));
    expect(tl.secured).toBe(true);
    expect(tl.status).toBe('closed');
  });

  test('parses combined_payment_history DPD tokens', () => {
    expect(
      parseWorstDpdFromHistory('Apr:2026,000/XXX|Mar:2026,030/XXX|Feb:2026,090/STD')
    ).toBe(90);
    expect(parseWorstDpdFromHistory('000/STD|900/XXX|030/DBT|')).toBe(900);
    expect(parseWorstDpdFromHistory('Apr:2026,000/XXX')).toBe(0);
    expect(parseWorstDpdFromHistory(null)).toBe(0);
  });

  test('legacy uppercase CRIF keys still map', () => {
    const legacy = {
      result_code: 101,
      result: {
        result_json: {
          SCORE: '710',
          RETAIL_ACCOUNT_DETAILS: [
            {
              ACCOUNT_TYPE: 'Personal Loan',
              ACCOUNT_STATUS: 'Active',
              HIGH_CREDIT_OR_SANCTIONED_AMOUNT: 50000,
              CURRENT_BALANCE: 12000,
              DAYS_PAST_DUE: 0,
              DATE_OPENED: '01-01-2024',
            },
          ],
          TOTAL_CAPS_LAST_180_DAYS: 1,
          CREDIT_HISTORY_MONTHS: 24,
        },
        result_pdf: 'https://example.com/report.pdf',
      },
    };
    const { mapped, tradelines, hasResultPdf } = mapDigitapCrifResponse(legacy);
    expect(mapped.cibil_score).toBe(710);
    expect(tradelines).toHaveLength(1);
    expect(mapped.hard_inquiries_6months).toBe(1);
    expect(hasResultPdf).toBe(true);
  });
});

describe('digitapBankDataService — AA consent_request payload', () => {
  test('buildGeneratePayload matches Digitap generateurl cURL', () => {
    const prev = {
      NODE_ENV: process.env.NODE_ENV,
      DIGITAP_BASE_URL: process.env.DIGITAP_BASE_URL,
      DIGITAP_AA_CONSENT_TEMPLATE_ID: process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID,
      DIGITAP_MULTI_AA: process.env.DIGITAP_MULTI_AA,
      DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE: process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE,
      DIGITAP_AA_INSTITUTION_ID: process.env.DIGITAP_AA_INSTITUTION_ID,
    };
    process.env.NODE_ENV = 'production';
    process.env.DIGITAP_BASE_URL = 'https://svc.digitap.ai';
    delete process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID;
    delete process.env.DIGITAP_MULTI_AA;
    delete process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE;
    delete process.env.DIGITAP_AA_INSTITUTION_ID;
    const payload = buildGeneratePayload({
      clientRefNum: 'app-1',
      mobile: '9191923456',
      callbackUrl: 'https://example.com/webhook',
      returnUrl: 'http://localhost:5173/admin/applications',
      startMonth: '2025-02',
      endMonth: '2025-08',
    });

    expect(payload).toEqual({
      client_ref_num: 'app-1',
      txn_completed_cburl: 'https://example.com/webhook',
      destination: 'accountaggregator',
      return_url: 'http://localhost:5173/admin/applications',
      mobile_num: '9191923456',
      consent_request: [
        {
          fetch_type: 'ONETIME',
          fi_types: ['DEPOSIT'],
          fi_date_range: {
            start_date: '2025-02-01',
            end_date: '2025-08-31',
          },
        },
      ],
    });
    Object.assign(process.env, prev);
  });

  test('buildGeneratePayload adds template and purpose only when env set', () => {
    const prev = {
      DIGITAP_BASE_URL: process.env.DIGITAP_BASE_URL,
      DIGITAP_AA_CONSENT_TEMPLATE_ID: process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID,
      DIGITAP_MULTI_AA: process.env.DIGITAP_MULTI_AA,
      DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE: process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE,
    };
    process.env.DIGITAP_BASE_URL = 'https://svc.digitap.ai';
    process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID = 'CT001';
    process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE = 'true';
    process.env.DIGITAP_MULTI_AA = 'true';
    const payload = buildGeneratePayload({
      clientRefNum: 'app-prod',
      mobile: '9191923456',
      callbackUrl: 'https://example.com/webhook',
      returnUrl: 'http://localhost:5173/admin/applications',
    });
    expect(payload.consent_request[0].template_id).toBe('CT001');
    expect(payload.consent_request[0].purpose).toEqual({
      code: '103',
      text: 'To process borrower loan application',
    });
    expect(payload.multi_aa).toBe('1');
    Object.assign(process.env, prev);
  });

  test('capFiDateRangeMonths limits ONETIME range to 13 months', () => {
    const { start, end } = capFiDateRangeMonths('2024-01', '2026-06', 13);
    const [sy, sm] = start.split('-').map(Number);
    const [ey, em] = end.split('-').map(Number);
    const diff = (ey - sy) * 12 + (em - sm);
    expect(diff).toBeLessThanOrEqual(13);
    expect(start).toBe('2024-01');
  });

  test('capFiDateRangeMonths never ends after the current month', () => {
    const current = monthStamp();
    const [cy, cm] = current.split('-').map(Number);
    const future = monthStamp(new Date(Date.UTC(cy, cm - 1 + 3, 1)));
    const { end } = capFiDateRangeMonths('2025-01', future, 13);
    expect(end <= current).toBe(true);
  });

  test('monthToRangeDates clamps end_date to today (not future month-end)', () => {
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    const todayStr = `${y}-${m}-${day}`;
    const currentMonth = `${y}-${m}`;
    const startMonth = monthStamp(new Date(today.getFullYear(), today.getMonth() - 6, 1));
    const range = monthToRangeDates(startMonth, currentMonth);
    expect(range.start_date).toBe(`${startMonth}-01`);
    expect(range.end_date).toBe(todayStr);
    expect(range.end_date <= todayStr).toBe(true);
  });

  test('buildGeneratePayload default range end_date is never after today', () => {
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const payload = buildGeneratePayload({
      clientRefNum: 'app-today',
      mobile: '9191923456',
      callbackUrl: 'https://example.com/webhook',
      returnUrl: 'http://localhost:5173/admin/applications',
    });
    expect(payload.consent_request[0].fi_date_range.end_date <= todayStr).toBe(true);
  });

  test('buildGeneratePayload includes aa_vendor when passed', () => {
    const payload = buildGeneratePayload({
      clientRefNum: 'app-2',
      mobile: '9191923456',
      callbackUrl: 'https://example.com/webhook',
      returnUrl: 'http://localhost:5173/admin/applications',
      aaVendor: 'dashboard-aa-preprod',
    });
    expect(payload.aa_vendor).toBe('dashboard-aa-preprod');
    expect(payload.mobile_num).toBe('9191923456');
  });
});

describe('digitapClient — delete base URL', () => {
  test('resolveBankDeleteBaseUrl returns digitap.ai host', () => {
    const url = resolveBankDeleteBaseUrl();
    expect(url === 'https://svcdemo.digitap.ai' || url === 'https://svc.digitap.ai').toBe(true);
  });

  test('basicAuthHeader uses DIGITAP_BASIC_AUTH_TOKEN when set', () => {
    const prev = process.env.DIGITAP_BASIC_AUTH_TOKEN;
    process.env.DIGITAP_BASIC_AUTH_TOKEN = 'NDU3OTI4NjQ6dGVzdA';
    expect(basicAuthHeader()).toBe('Basic NDU3OTI4NjQ6dGVzdA=');
    process.env.DIGITAP_BASIC_AUTH_TOKEN = "Basic 'NDU3OTI4NjQ6dGVzdA'";
    expect(basicAuthHeader()).toBe('Basic NDU3OTI4NjQ6dGVzdA=');
    if (prev == null) delete process.env.DIGITAP_BASIC_AUTH_TOKEN;
    else process.env.DIGITAP_BASIC_AUTH_TOKEN = prev;
  });
});

const {
  formatDigitapCityForApi,
  sanitizeDigitapAddress,
  buildDigitapCrifBody,
  demographicsFromAadhaarKyc,
} = require('../services/credit/digitapCrifPayload');

describe('Digitap CRIF city / address sanitization', () => {
  test('village Urf city + address with Gorakhpur → Gorakhpur', () => {
    const city = formatDigitapCityForApi('Khorabar Urf Soobabazar', {
      address: 'kudhaghat jharna tola, gorakhpur, kudhaghat jharna tola',
      pincode: '273008',
    });
    expect(city).toBe('Gorakhpur');
  });

  test('PIN 273xxx falls back to Gorakhpur when address has no city', () => {
    expect(
      formatDigitapCityForApi('Khorabar Urf Soobabazar', { address: 'kudhaghat jharna tola', pincode: '273008' })
    ).toBe('Gorakhpur');
  });

  test('South Delhi still maps to Delhi', () => {
    expect(formatDigitapCityForApi('South Delhi')).toBe('Delhi');
  });

  test('plain city is title-cased', () => {
    expect(formatDigitapCityForApi('mumbai')).toBe('Mumbai');
  });

  test('Bangalore Rural maps to Bengaluru', () => {
    expect(formatDigitapCityForApi('Bangalore Rural', { pincode: '561205' })).toBe('Bengaluru');
  });

  test('K.V. Rangareddy maps to Hyderabad', () => {
    expect(formatDigitapCityForApi('K.V. Rangareddy', { pincode: '500074' })).toBe('Hyderabad');
  });

  test('Ranga Reddy district maps to Hyderabad', () => {
    expect(formatDigitapCityForApi('Ranga Reddy')).toBe('Hyderabad');
    expect(formatDigitapCityForApi('Rangareddy district')).toBe('Hyderabad');
  });

  test('PIN 500xxx falls back to Hyderabad when city is village-style', () => {
    expect(
      formatDigitapCityForApi('Some Village Name Urf Foo', { pincode: '500074' })
    ).toBe('Hyderabad');
  });

  test('PIN 561xxx falls back to Bengaluru', () => {
    expect(formatDigitapCityForApi('Some Village Name Urf Foo', { pincode: '561205' })).toBe(
      'Bengaluru'
    );
  });

  test('short house address is enriched with city/state/pin', () => {
    const addr = sanitizeDigitapAddress('#43', {
      city: 'Bengaluru',
      originalCity: 'Bangalore Rural',
      state: 'KA',
      pincode: '561205',
    });
    expect(addr.length).toBeGreaterThanOrEqual(10);
    expect(addr.toLowerCase()).toContain('#43');
    expect(addr.toLowerCase()).toContain('bengaluru');
    expect(addr).toContain('561205');
  });

  test('LM000047-style body: short address + Bangalore Rural', () => {
    const body = buildDigitapCrifBody({
      clientRefNum: 'CRIF-56-48-test',
      payloadBase: {
        mobile_no: '7619472527',
        prefill_lookup: '0',
        first_name: 'Nandish',
        last_name: 'Kumar T M',
        pan: 'DFABC1235Q',
        address: '#43',
        city: 'Bangalore Rural',
        state: 'KA',
        pincode: '561205',
        date_of_birth: '1995-09-03',
        email: 'nandish033@gmail.com',
        gender: 'Male',
      },
    });
    expect(body.city).toBe('Bengaluru');
    expect(body.state).toBe('KA');
    expect(body.address.length).toBeGreaterThanOrEqual(10);
    expect(body.address.toLowerCase()).toContain('#43');
    expect(body.address.toLowerCase()).toContain('bengaluru');
  });

  test('dedupes repeated address lines and title-cases', () => {
    const addr = sanitizeDigitapAddress(
      'kudhaghat jharna tola, gorakhpur, kudhaghat jharna tola',
      { city: 'Gorakhpur', originalCity: 'Khorabar Urf Soobabazar', state: 'UP', pincode: '273008' }
    );
    expect(addr.toLowerCase()).toContain('kudhaghat');
    expect((addr.match(/kudhaghat/gi) || []).length).toBe(1);
    expect(addr.toLowerCase()).not.toContain('gorakhpur');
  });

  test('buildDigitapCrifBody sends resolved city not village name', () => {
    const body = buildDigitapCrifBody({
      clientRefNum: 'CRIF-test',
      payloadBase: {
        mobile_no: '8299109467',
        prefill_lookup: '0',
        first_name: 'Alok',
        last_name: 'Kumar',
        pan: 'KBLPK5536F',
        address: 'kudhaghat jharna tola, gorakhpur, kudhaghat jharna tola',
        city: 'Khorabar Urf Soobabazar',
        state: 'Uttar Pradesh',
        pincode: '273008',
        date_of_birth: '2001-11-30',
        email: 'a@b.com',
        gender: 'male',
      },
    });
    expect(body.city).toBe('Gorakhpur');
    expect(body.state).toBe('UP');
    expect(body.date_of_birth).toBe('30-11-2001');
    expect(body.gender).toBe('Male');
  });

  test('Aadhaar KYC JSON uses dist/loc as city, not vtc village', () => {
    const kyc = {
      house: '',
      street: 'kudhaghat jharna tola',
      landmark: 'kudhaghat jharnatola',
      loc: 'gorakhpur',
      po: 'Kunraghat',
      dist: 'Gorakhpur',
      subdist: 'Sahjanwa',
      vtc: 'Khorabar Urf Soobabazar',
      pc: '273008',
      state: 'Uttar Pradesh',
      country: 'India',
    };
    const demo = demographicsFromAadhaarKyc(kyc);
    expect(demo.city).toBe('Gorakhpur');
    expect(demo.state).toBe('Uttar Pradesh');
    expect(demo.pincode).toBe('273008');
    expect(demo.address.toLowerCase()).toContain('kudhaghat');
    expect(demo.address.toLowerCase()).not.toContain('khorabar');

    const body = buildDigitapCrifBody({
      clientRefNum: 'CRIF-kyc',
      payloadBase: {
        mobile_no: '8299109467',
        prefill_lookup: '0',
        first_name: 'Alok',
        last_name: 'Kumar',
        pan: 'KBLPK5536F',
        address: demo.address,
        city: demo.city,
        state: demo.state,
        pincode: demo.pincode,
        date_of_birth: '2001-11-30',
        email: 'a@b.com',
        gender: 'male',
      },
    });
    expect(body.city).toBe('Gorakhpur');
    expect(body.state).toBe('UP');
  });
});

describe('Digitap CRIF 102 identity retries', () => {
  const {
    buildIdentityVariants,
    parsePanCrXml,
    buildRequestSnapshot,
  } = require('../services/credit/digitapCrifPayload');

  const base = {
    mobile_no: '7400000009',
    first_name: 'BISWAJIT',
    last_name: 'MUKHERJEE',
    pan: 'APAAA1234P',
    date_of_birth: '1981-04-30',
  };

  test('no alternates → primary only', () => {
    const v = buildIdentityVariants(base, {}, 2);
    expect(v).toHaveLength(1);
    expect(v[0].label).toBe('primary');
    expect(v[0].payload).toBe(base);
  });

  test('different profile name becomes one extra attempt changing only the name', () => {
    const v = buildIdentityVariants(base, { names: ['Bishwajit Mukherjee'] }, 2);
    expect(v).toHaveLength(2);
    expect(v[1].label).toBe('alternate_name');
    expect(v[1].payload.first_name).toBe('Bishwajit');
    expect(v[1].payload.last_name).toBe('Mukherjee');
    expect(v[1].payload.mobile_no).toBe(base.mobile_no);
  });

  test('same name in different case / spacing is not retried', () => {
    const v = buildIdentityVariants(base, { names: ['  biswajit   mukherjee '] }, 2);
    expect(v).toHaveLength(1);
  });

  test('alternate mobile is retried; invalid or duplicate mobiles are skipped', () => {
    const v = buildIdentityVariants(
      base,
      { mobiles: ['+91 9876543210', '7400000009', '12345'] },
      2
    );
    expect(v).toHaveLength(2);
    expect(v[1].label).toBe('alternate_mobile');
    expect(v[1].payload.mobile_no).toBe('9876543210');
    expect(v[1].payload.first_name).toBe('BISWAJIT');
  });

  test('cap limits extra attempts (names first, then mobiles, then DOBs)', () => {
    const alternates = {
      names: ['Bishwajit Mukherjee'],
      mobiles: ['9876543210'],
      dobs: ['1981-05-30'],
    };
    const v = buildIdentityVariants(base, alternates, 2);
    expect(v.map((x) => x.label)).toEqual(['primary', 'alternate_name', 'alternate_mobile']);
    expect(buildIdentityVariants(base, alternates, 0)).toHaveLength(1);
    expect(buildIdentityVariants(base, alternates, 5)).toHaveLength(4);
  });

  test('parsePanCrXml reads the Person name/dob, not the Certificate title', () => {
    const xml =
      '<?xml version="1.0"?><Certificate language="99" name="PAN Verification Record" type="PANCR" number="APAAA1234P">' +
      '<IssuedTo><Person uid="" name="BISWAJIT MUKHERJEE" dob="30-04-1981" gender="M"/></IssuedTo></Certificate>';
    expect(parsePanCrXml(xml)).toEqual({
      name: 'BISWAJIT MUKHERJEE',
      dob: '1981-04-30',
      pan: 'APAAA1234P',
    });
    expect(parsePanCrXml('<Certificate name="PAN Verification Record"/>')).toBeNull();
  });

  test('buildRequestSnapshot masks PAN and mobile and trims the address', () => {
    const s = buildRequestSnapshot({
      ...base,
      date_of_birth: '30-04-1981',
      address: '#204, Radiant Reshan Apartment, 1st Floor, Near Dlf New Town',
      city: 'Bengaluru',
      state: 'KA',
      pincode: '560076',
    });
    expect(s.pan).toBe('AP******4P');
    expect(s.mobile_no).toBe('74******09');
    expect(s.address.length).toBeLessThanOrEqual(31);
    expect(s.city).toBe('Bengaluru');
  });
});
