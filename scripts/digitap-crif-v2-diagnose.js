/**
 * Digitap CRIF v2 payload A/B diagnostics.
 * Run on the production server (IP must be whitelisted):
 *   node scripts/digitap-crif-v2-diagnose.js
 */
const https = require('https');

const CLIENT_ID = process.env.DIGITAP_CLIENT_ID || '45792864';
const CLIENT_SECRET = process.env.DIGITAP_CLIENT_SECRET || '';
const BASE = (process.env.DIGITAP_BASE_URL || 'https://svc.digitap.ai').replace(/\/$/, '');

if (!CLIENT_SECRET) {
  console.error('Set DIGITAP_CLIENT_SECRET (or run with env loaded).');
  process.exit(1);
}

const auth = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
const ts = Date.now();

const basePerson = {
  mobile_no: '8299109467',
  first_name: 'Alok',
  last_name: 'Kumar',
  pan: 'KBLPK5536F',
  address: 'Kudhaghat jharna tola',
  city: 'Gorakhpur',
  state: 'Uttar Pradesh',
  pincode: '273008',
  date_of_birth: '30-11-2001',
  email: 'psurya162@gmail.com',
  gender: 'Male',
};

const variants = [
  {
    name: 'A_v2_prefill0_report0',
    path: '/credit_analytics/v2/cf',
    body: { client_ref_num: `diag-A-${ts}`, ...basePerson, prefill_lookup: '0', report_type: '0' },
  },
  {
    name: 'B_v2_omit_report_type',
    path: '/credit_analytics/v2/cf',
    body: { client_ref_num: `diag-B-${ts}`, ...basePerson, prefill_lookup: '0' },
  },
  {
    name: 'C_v2_report1',
    path: '/credit_analytics/v2/cf',
    body: { client_ref_num: `diag-C-${ts}`, ...basePerson, prefill_lookup: '0', report_type: '1' },
  },
  {
    name: 'D_v2_state_UP',
    path: '/credit_analytics/v2/cf',
    body: {
      client_ref_num: `diag-D-${ts}`,
      ...basePerson,
      state: 'UP',
      prefill_lookup: '0',
      report_type: '0',
    },
  },
  {
    name: 'D2_v2_state_code_via_mapper_sim',
    path: '/credit_analytics/v2/cf',
    body: {
      client_ref_num: `diag-D2-${ts}`,
      ...basePerson,
      state: 'UP', // confirmed working — full name "Uttar Pradesh" fails
      prefill_lookup: '0',
      report_type: '0',
    },
  },
  {
    name: 'E_v2_gender_male_lower',
    path: '/credit_analytics/v2/cf',
    body: {
      client_ref_num: `diag-E-${ts}`,
      ...basePerson,
      gender: 'male',
      prefill_lookup: '0',
      report_type: '0',
    },
  },
  {
    name: 'F_v2_dob_iso',
    path: '/credit_analytics/v2/cf',
    body: {
      client_ref_num: `diag-F-${ts}`,
      ...basePerson,
      date_of_birth: '2001-11-30',
      prefill_lookup: '0',
      report_type: '0',
    },
  },
  {
    name: 'G_v1_name_lookup_no_otp',
    path: '/credit_analytics/cf',
    body: {
      client_ref_num: `diag-G-${ts}`,
      ...basePerson,
      name_lookup: '0',
      report_type: '0',
    },
  },
  {
    name: 'H_v2_numeric_prefill_report',
    path: '/credit_analytics/v2/cf',
    body: {
      client_ref_num: `diag-H-${ts}`,
      ...basePerson,
      prefill_lookup: 0,
      report_type: 0,
    },
  },
  {
    name: 'I_v2_uat_hardik_shape',
    path: '/credit_analytics/v2/cf',
    body: {
      client_ref_num: `diag-I-${ts}`,
      mobile_no: '9191923456',
      prefill_lookup: '0',
      first_name: 'Hardik',
      last_name: 'Kumar',
      pan: 'DEFPM1234H',
      address: 'Test Address Line',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400001',
      date_of_birth: '22-03-1993',
      email: 'hardik@example.com',
      gender: 'Male',
      report_type: '0',
    },
  },
];

function post(path, body) {
  const raw = JSON.stringify(body);
  const url = new URL(BASE + path);
  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname,
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Content-Length': Buffer.byteLength(raw),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let parsed = data;
          try {
            parsed = JSON.parse(data);
          } catch (_) {
            /* keep string */
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on('error', (err) => resolve({ status: 0, body: { message: err.message } }));
    req.write(raw);
    req.end();
  });
}

(async () => {
  console.log(`Base=${BASE} client_id=${CLIENT_ID}`);
  for (const v of variants) {
    const res = await post(v.path, v.body);
    const msg =
      typeof res.body === 'object'
        ? `${res.body.message || ''} result_code=${res.body.result_code ?? '-'} request_id=${res.body.request_id || '-'}`
        : String(res.body).slice(0, 120);
    console.log(`[${v.name}] HTTP ${res.status} → ${msg}`);
  }
})();
