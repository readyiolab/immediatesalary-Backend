/**
 * Digitap CRIF v2 request field sanitizers (no I/O).
 * Production validates state codes and plain city names; village/district strings HTTP 400.
 */

function isoDob(dob) {
  if (!dob) return null;
  if (dob instanceof Date) {
    if (Number.isNaN(dob.getTime())) return null;
    const y = dob.getFullYear();
    const m = String(dob.getMonth() + 1).padStart(2, '0');
    const d = String(dob.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(dob).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmyMatch = s.match(/^(\d{2})[/\-](\d{2})[/\-](\d{4})$/);
  if (dmyMatch) return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  return null;
}

/** Digitap CRIF request DOB — DD-MM-YYYY per API Doc v1.1 §1.4.1 */
function formatDigitapDobForApi(dob) {
  const iso = isoDob(dob);
  if (!iso) return null;
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return null;
  return `${d}-${m}-${y}`;
}

/** Digitap CRIF Doc v1.1: "Male" or "Female" only. */
function formatDigitapGenderForApi(g) {
  const v = String(g || '').toLowerCase();
  if (v === 'm' || v === 'male') return 'Male';
  if (v === 'f' || v === 'female') return 'Female';
  return null;
}

const INDIA_STATE_CODES = {
  'andaman and nicobar islands': 'AN',
  'andaman & nicobar islands': 'AN',
  'andhra pradesh': 'AP',
  'arunachal pradesh': 'AR',
  assam: 'AS',
  bihar: 'BR',
  chandigarh: 'CH',
  chhattisgarh: 'CG',
  'dadra and nagar haveli and daman and diu': 'DH',
  'dadra and nagar haveli': 'DN',
  'daman and diu': 'DD',
  delhi: 'DL',
  'nct of delhi': 'DL',
  'national capital territory of delhi': 'DL',
  goa: 'GA',
  gujarat: 'GJ',
  haryana: 'HR',
  'himachal pradesh': 'HP',
  'jammu and kashmir': 'JK',
  'jammu & kashmir': 'JK',
  jharkhand: 'JH',
  karnataka: 'KA',
  kerala: 'KL',
  ladakh: 'LA',
  lakshadweep: 'LD',
  'madhya pradesh': 'MP',
  maharashtra: 'MH',
  manipur: 'MN',
  meghalaya: 'ML',
  mizoram: 'MZ',
  nagaland: 'NL',
  odisha: 'OR',
  orissa: 'OR',
  puducherry: 'PY',
  pondicherry: 'PY',
  punjab: 'PB',
  rajasthan: 'RJ',
  sikkim: 'SK',
  'tamil nadu': 'TN',
  telangana: 'TS',
  tripura: 'TR',
  'uttar pradesh': 'UP',
  uttarakhand: 'UK',
  uttaranchal: 'UK',
  'west bengal': 'WB',
};

function formatDigitapStateForApi(state) {
  const raw = String(state || '').trim();
  if (!raw) return null;
  if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
  const key = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  return INDIA_STATE_CODES[key] || raw;
}

function titleCaseWords(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .trim();
}

const VILLAGE_CITY_RE =
  /\burf\b|\btehsil\b|\bteh\.?\b|\bdistrict\b|\brural\b|\burban\b|\bnagar panchayat\b|\bcensus\b|\bblock\b|\btola\b|\bgali\b|\blane\b|\bcolony\b|\bmohalla\b|\bbasti\b/i;

/** Digitap rejects house-only lines like "#43" — enrich when shorter than this. */
const MIN_DIGITAP_ADDRESS_LEN = 10;

const PIN_PREFIX_CITY = {
  110: 'Delhi',
  201: 'Noida',
  273: 'Gorakhpur',
  400: 'Mumbai',
  500: 'Hyderabad', // K.V. Rangareddy / Hyderabad metro PIN
  560: 'Bengaluru',
  561: 'Bengaluru', // Bangalore Rural
  562: 'Bengaluru',
};

function looksLikeDigitapCity(city) {
  const raw = String(city || '').trim();
  if (!raw) return false;
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  if (VILLAGE_CITY_RE.test(key)) return false;
  if (key.split(' ').length > 3) return false;
  if (raw.length > 32) return false;
  return /^[A-Za-z][A-Za-z .'-]{0,31}$/.test(raw);
}

function mapDelhiCity(key) {
  if (
    key === 'delhi' ||
    key === 'new delhi' ||
    key === 'delhi ncr' ||
    key === 'nct of delhi' ||
    key === 'national capital territory of delhi' ||
    /^(south|north|east|west|central|new|north west|south west|north east|south east|nw|sw|ne|se)\s+delhi$/.test(
      key
    )
  ) {
    return 'Delhi';
  }
  return null;
}

/** District-style metros Digitaap rejects (e.g. "Bangalore Rural" → 400). */
function mapMetroDistrictCity(key) {
  if (
    key === 'bangalore' ||
    key === 'bengaluru' ||
    /^bangalore\s+(rural|urban)$/.test(key) ||
    /^bengaluru\s+(rural|urban)$/.test(key)
  ) {
    return 'Bengaluru';
  }
  if (key === 'mumbai' || /^mumbai\s+(suburban|city)$/.test(key)) {
    return 'Mumbai';
  }
  if (key === 'chennai' || key === 'madras') {
    return 'Chennai';
  }
  if (key === 'hyderabad' || /^hyderabad\s+(rural|urban)$/.test(key)) {
    return 'Hyderabad';
  }
  // Telangana districts Digitap rejects as city (e.g. "K.V. Rangareddy" → HTTP 400)
  const compact = key.replace(/\./g, '').replace(/\s+/g, ' ').trim();
  if (
    compact === 'rangareddy' ||
    compact === 'ranga reddy' ||
    compact === 'kv rangareddy' ||
    compact === 'k v rangareddy' ||
    /^ranga\s*reddy(\s+district)?$/.test(compact) ||
    /^rangareddy(\s+district)?$/.test(compact) ||
    /^k\.?\s*v\.?\s*ranga\s*reddy(\s+district)?$/.test(key) ||
    /^k\.?\s*v\.?\s*rangareddy(\s+district)?$/.test(key)
  ) {
    return 'Hyderabad';
  }
  return null;
}

function extractCityFromAddress(address) {
  const parts = String(address || '')
    .split(/[,|/]/)
    .map((p) => p.replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (looksLikeDigitapCity(parts[i])) return titleCaseWords(parts[i]);
  }
  return null;
}

/**
 * Digitap rejects district/village-style city names (e.g. "South Delhi", "Bangalore Rural" → 400).
 * Prefer metro alias, plain city, address token, then PIN prefix.
 */
function formatDigitapCityForApi(city, { address, pincode } = {}) {
  const raw = String(city || '').trim();
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  const delhi = mapDelhiCity(key);
  if (delhi) return delhi;
  const metro = mapMetroDistrictCity(key);
  if (metro) return metro;
  if (looksLikeDigitapCity(raw)) return titleCaseWords(raw);

  const fromAddr = extractCityFromAddress(address);
  if (fromAddr) {
    const fromAddrMetro = mapMetroDistrictCity(fromAddr.toLowerCase().replace(/\s+/g, ' '));
    return fromAddrMetro || fromAddr;
  }

  const pin = String(pincode || '').replace(/\D/g, '');
  if (pin.length >= 3 && PIN_PREFIX_CITY[pin.slice(0, 3)]) {
    return PIN_PREFIX_CITY[pin.slice(0, 3)];
  }

  const beforeUrf = raw.split(/\burf\b/i)[0].trim();
  if (looksLikeDigitapCity(beforeUrf)) return titleCaseWords(beforeUrf);
  const first = raw.split(/\s+/)[0];
  if (looksLikeDigitapCity(first)) return titleCaseWords(first);
  return raw ? titleCaseWords(raw) : null;
}

function dedupeAddressParts(s) {
  const parts = String(s || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.join(', ');
}

function sanitizeDigitapAddress(address, { city, originalCity, state, pincode } = {}) {
  let s = String(address || '')
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s,.\-\/()#]/gi, ' ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*/g, ', ')
    .trim();
  s = dedupeAddressParts(s);
  const stripOnce = (value) => {
    if (!value) return;
    const esc = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`,?\\s*${esc}\\s*$`, 'i'), '').trim();
  };
  for (let i = 0; i < 4; i += 1) {
    const before = s;
    stripOnce(pincode);
    stripOnce(state);
    stripOnce(formatDigitapStateForApi(state));
    stripOnce(city);
    stripOnce(originalCity);
    stripOnce(formatDigitapCityForApi(originalCity || city));
    s = s
      .replace(
        /,?\s*(south|north|east|west|central|new)?\s*delhi\s*$/i,
        ''
      )
      .replace(/,?\s*nct of delhi\s*$/i, '')
      .trim();
    if (s === before) break;
  }
  s = s.replace(/,\s*,/g, ',').replace(/^,\s*|,\s*$/g, '').trim();
  s = titleCaseWords(s);
  if (s.length > 120) s = s.slice(0, 120).replace(/,\s*[^,]*$/, '').trim();

  // House-only lines ("#43") fail Digitaap format checks — append locality.
  if (!s || s.length < MIN_DIGITAP_ADDRESS_LEN) {
    const stateCode = formatDigitapStateForApi(state) || state;
    const locality = [city || originalCity, stateCode, pincode].filter(Boolean).join(', ');
    s = dedupeAddressParts([s, locality].filter(Boolean).join(', '));
  }

  return s || null;
}

function buildDigitapCrifBody({ payloadBase, clientRefNum }) {
  const prefill = String(payloadBase.prefill_lookup ?? payloadBase.name_lookup ?? '0');
  const stateCode = formatDigitapStateForApi(payloadBase.state);
  const cityName = formatDigitapCityForApi(payloadBase.city, {
    address: payloadBase.address,
    pincode: payloadBase.pincode,
  });
  const body = {
    client_ref_num: clientRefNum,
    mobile_no: payloadBase.mobile_no,
    prefill_lookup: prefill,
    pan: payloadBase.pan,
    address: sanitizeDigitapAddress(payloadBase.address, {
      city: cityName,
      originalCity: payloadBase.city,
      state: payloadBase.state,
      pincode: payloadBase.pincode,
    }),
    city: cityName,
    state: stateCode,
    pincode: payloadBase.pincode,
    date_of_birth: formatDigitapDobForApi(payloadBase.date_of_birth),
    email: payloadBase.email,
    gender: formatDigitapGenderForApi(payloadBase.gender),
    report_type: '0',
  };

  if (prefill === '1') {
    delete body.pan;
    delete body.address;
    delete body.city;
    delete body.state;
    delete body.pincode;
    delete body.date_of_birth;
    delete body.email;
    delete body.gender;
  } else {
    body.first_name = payloadBase.first_name;
    body.last_name = payloadBase.last_name;
  }

  return body;
}

function parseAadhaarAddress(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s.startsWith('{')) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/**
 * UIDAI split: vtc = village, dist/loc = city Digitap CRIF accepts.
 * Existing profiles may still have city = vtc; always prefer dist from stored KYC JSON.
 */
function demographicsFromAadhaarKyc(raw) {
  const a = parseAadhaarAddress(raw);
  if (!a) return null;
  const dist = a.dist || a.district || a.district_or_city || null;
  const loc = a.loc || null;
  const pincode = String(a.pc || a.pincode || a.pin || '').replace(/\D/g, '') || null;
  const city = formatDigitapCityForApi(dist || loc || a.city || a.vtc, {
    address: [a.street, a.landmark, loc, dist].filter(Boolean).join(', '),
    pincode,
  });
  const address =
    [a.house, a.street, a.landmark]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(', ') || null;
  return {
    city,
    state: a.state || null,
    pincode,
    address,
  };
}

function splitIdentityName(fullName) {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return { first_name: null, last_name: null };
  if (parts.length === 1) return { first_name: parts[0], last_name: parts[0] };
  return { first_name: parts[0], last_name: parts.slice(1).join(' ') };
}

function normalizeIdentityName(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameKeyFromPayload(payload) {
  const first = normalizeIdentityName(payload?.first_name);
  const last = normalizeIdentityName(payload?.last_name);
  return first === last ? first : normalizeIdentityName(`${first} ${last}`);
}

function normalizeMobile10(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function decodeXmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * DigiLocker PANCR ("PAN Verification Record") XML: the Income Tax name and DOB live on
 * <IssuedTo><Person name=".." dob="DD-MM-YYYY">. The root <Certificate name=".."> is the
 * document title, so only the Person tag is read.
 */
function parsePanCrXml(text) {
  const s = String(text || '');
  const person = s.match(/<Person\b[^>]*>/i);
  if (!person) return null;
  const attr = (key) => {
    const m = person[0].match(new RegExp(`\\b${key}\\s*=\\s*"([^"]*)"`, 'i'))
      || person[0].match(new RegExp(`\\b${key}\\s*=\\s*'([^']*)'`, 'i'));
    return m ? decodeXmlEntities(m[1]).trim() : null;
  };
  const name = attr('name');
  const dob = isoDob(attr('dob'));
  const certNumber = s.match(/<Certificate\b[^>]*\bnumber\s*=\s*"([A-Z]{5}\d{4}[A-Z])"/i);
  if (!name && !dob) return null;
  return {
    name: name || null,
    dob: dob || null,
    pan: certNumber ? certNumber[1].toUpperCase() : null,
  };
}

/**
 * Attempt list for one CRIF pull: the primary payload, then one attempt per alternate
 * (names, then mobiles, then DOBs), each changing a single field. Capped at maxExtra.
 */
function buildIdentityVariants(payloadBase, alternates = {}, maxExtra = 2) {
  const variants = [{ label: 'primary', changed: null, payload: payloadBase }];
  const extra = [];

  const seenNames = new Set([nameKeyFromPayload(payloadBase)]);
  for (const n of alternates.names || []) {
    const key = normalizeIdentityName(n);
    if (!key || seenNames.has(key)) continue;
    seenNames.add(key);
    const { first_name, last_name } = splitIdentityName(String(n).trim());
    extra.push({
      label: 'alternate_name',
      changed: 'name',
      payload: { ...payloadBase, first_name, last_name },
    });
  }

  const seenMobiles = new Set([normalizeMobile10(payloadBase.mobile_no)]);
  for (const m of alternates.mobiles || []) {
    const mobile = normalizeMobile10(m);
    if (!/^[6-9]\d{9}$/.test(mobile) || seenMobiles.has(mobile)) continue;
    seenMobiles.add(mobile);
    extra.push({
      label: 'alternate_mobile',
      changed: 'mobile_no',
      payload: { ...payloadBase, mobile_no: mobile },
    });
  }

  const seenDobs = new Set([isoDob(payloadBase.date_of_birth)]);
  for (const d of alternates.dobs || []) {
    const dob = isoDob(d);
    if (!dob || seenDobs.has(dob)) continue;
    seenDobs.add(dob);
    extra.push({
      label: 'alternate_dob',
      changed: 'date_of_birth',
      payload: { ...payloadBase, date_of_birth: dob },
    });
  }

  return variants.concat(extra.slice(0, Math.max(0, Number(maxExtra) || 0)));
}

/** Uppercase alphanumeric PAN; empty → null. */
function normalizePan(pan) {
  const p = String(pan || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return p || null;
}

/**
 * Collect normalized PANs from variation lists / scalar values.
 * @param {...(string|object|Array|null|undefined)} sources
 */
function collectBureauPans(...sources) {
  const out = new Set();
  const push = (raw) => {
    const p = normalizePan(raw);
    if (p) out.add(p);
  };
  for (const src of sources) {
    if (src == null || src === '') continue;
    if (typeof src === 'string' || typeof src === 'number') {
      push(src);
      continue;
    }
    if (Array.isArray(src)) {
      for (const item of src) {
        push(item?.value ?? item?.VALUE ?? item);
      }
      continue;
    }
    if (typeof src === 'object') {
      push(src.value ?? src.VALUE ?? src.pan ?? src.PAN);
    }
  }
  return [...out];
}

/**
 * Live-pull fail-closed: true only when both sides have PANs and none match.
 * Missing data is not treated as a mismatch (bureau may omit PAN variations).
 */
function isBureauPanMismatch(sentPan, bureauPans) {
  const sent = normalizePan(sentPan);
  const pans = Array.isArray(bureauPans)
    ? collectBureauPans(...bureauPans)
    : collectBureauPans(bureauPans);
  if (!sent || pans.length === 0) return false;
  return !pans.includes(sent);
}

/**
 * Reuse / display safety: applicant PAN must appear in bureau PANs.
 * When requireKnown is true (reuse), unknown either side → incompatible.
 * When requireKnown is false (display fallback), unknown → allow (cannot prove wrong file).
 */
function reportPanCompatible(applicantPan, bureauPans, { requireKnown = false } = {}) {
  const sent = normalizePan(applicantPan);
  const pans = Array.isArray(bureauPans)
    ? collectBureauPans(...bureauPans)
    : collectBureauPans(bureauPans);
  if (!sent || pans.length === 0) return !requireKnown;
  return pans.includes(sent);
}

function maskPanForSnapshot(pan) {
  const p = normalizePan(pan) || String(pan || '').toUpperCase();
  if (p.length < 4) return p ? '****' : null;
  return `${p.slice(0, 2)}******${p.slice(-2)}`;
}

function maskMobileForSnapshot(mobile) {
  const m = String(mobile || '').replace(/\D/g, '');
  if (m.length < 4) return m ? '****' : null;
  return `${m.slice(0, 2)}******${m.slice(-2)}`;
}

/** Masked copy of the Digitap request body, stored with the report so staff can see what was sent. */
function buildRequestSnapshot(body) {
  if (!body) return null;
  const address = body.address ? String(body.address) : null;
  return {
    first_name: body.first_name || null,
    last_name: body.last_name || null,
    date_of_birth: body.date_of_birth || null,
    gender: body.gender || null,
    pan: maskPanForSnapshot(body.pan),
    mobile_no: maskMobileForSnapshot(body.mobile_no),
    address: address ? (address.length > 30 ? `${address.slice(0, 30)}…` : address) : null,
    city: body.city || null,
    state: body.state || null,
    pincode: body.pincode || null,
  };
}

module.exports = {
  isoDob,
  splitIdentityName,
  normalizeIdentityName,
  normalizePan,
  collectBureauPans,
  isBureauPanMismatch,
  reportPanCompatible,
  parsePanCrXml,
  buildIdentityVariants,
  buildRequestSnapshot,
  maskPanForSnapshot,
  maskMobileForSnapshot,
  formatDigitapDobForApi,
  formatDigitapGenderForApi,
  formatDigitapStateForApi,
  formatDigitapCityForApi,
  sanitizeDigitapAddress,
  buildDigitapCrifBody,
  demographicsFromAadhaarKyc,
};
