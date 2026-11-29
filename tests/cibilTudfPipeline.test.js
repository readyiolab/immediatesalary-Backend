/**
 * Unit tests for CIBIL mapping, validation, empty-field TUDF preservation, gender 01/02.
 */
const {
  mapLosRowToCanonical,
  flattenCanonicalForGrid,
} = require('../modules/cibil/services/accountMapperService');
const { validateCanonical } = require('../modules/cibil/services/validationService');
const {
  buildConsumerRow,
  buildID,
  countPipes,
  generateTudfFromCanonicals,
  joinFields,
} = require('../modules/cibil/services/tudf/tudfBuilder');
const N = require('../modules/cibil/services/normalizerService');
const defaultMappings = require('../modules/cibil/config/defaultCodeMappings');

describe('CIBIL gender mapping', () => {
  test('Female → 01, Male → 02', () => {
    expect(defaultMappings.gender.female).toBe('01');
    expect(defaultMappings.gender.male).toBe('02');
  });
});

describe('CIBIL normalizer', () => {
  test('strips HTML br tags from address', () => {
    expect(N.sanitizeField('Mumbai<br>Maharashtra')).toBe('Mumbai Maharashtra');
  });

  test('does not treat empty as zero', () => {
    expect(N.toAmountInt('')).toBe('');
    expect(N.toAmountInt(0)).toBe('0');
  });

  test('PAN validation and mask', () => {
    expect(N.isValidPan('APWPK3296H')).toBe(true);
    expect(N.maskPan('APWPK3296H')).toBe('XXXXX3296H');
  });
});

describe('Sample record 1 — MANJU (Female)', () => {
  const raw = {
    loan_application_id: 1,
    user_id: 10,
    full_name: 'MANJU SURESH KRIPLANI',
    dob: '1985-07-19',
    gender: 'female',
    pancard: 'APWPK3296H',
    user_mobile: '9987191284',
    personal_email: 'manju.kriplani@gmail.com',
    current_address:
      'A-7/8, Balratna Housing Society, Mahesh Nagar, SV Road, Goregaon West, Mumbai',
    state: 'Maharashtra',
    pincode: '400079',
    loan_account_number: 'IR202608250001',
    product_code: 'PERSONAL_LOAN',
    approved_amount: 10000,
    principal_amount: 10000,
    disbursed_at: '2026-08-25',
    employment_type: 'salaried',
    net_monthly_income: 70000,
    repayment_type: 'one_time',
  };

  test('maps gender 01 and validates', async () => {
    const canon = await mapLosRowToCanonical(raw, {
      repayment: { outstanding_amount: 10000, overdue_amount: 0, max_dpd: 0 },
    }, { reportingDate: '2026-09-14', memberId: 'TEST', shortName: 'TEST' });

    expect(canon.consumer.gender).toBe('01');
    expect(canon.consumer.dob).toBe('19071985');
    expect(canon.identification.pan).toBe('APWPK3296H');
    expect(canon.address.state_code_1).toBe('13');
    expect(canon.account.account_type).toBe('05');

    const v = validateCanonical(canon);
    expect(v.valid).toBe(true);
  });
});

describe('Sample record 2 — PRAFULLAKUMAR (Male)', () => {
  const raw = {
    loan_application_id: 2,
    user_id: 11,
    full_name: 'PRAFULLAKUMAR BALKRISHNA LOLAGE',
    dob: '1991-10-31',
    gender: 'male',
    pancard: 'AMTPL0990K',
    user_mobile: '8806186283',
    personal_email: 'pra31ful@gmail.com',
    current_address: 'Plot number 55A/C Gokul park phase 1 Bakori Road Lonikand Pune 412216',
    state: 'Maharashtra',
    pincode: '412216',
    loan_account_number: 'IR202608260001',
    product_code: 'SALARY_ADVANCE',
    approved_amount: 25000,
    principal_amount: 25000,
    disbursed_at: '2026-08-26',
    employment_type: 'salaried',
    net_monthly_income: 70000,
    repayment_type: 'one_time',
  };

  test('maps gender 02', async () => {
    const canon = await mapLosRowToCanonical(raw, {
      repayment: { outstanding_amount: 25000, overdue_amount: 0, max_dpd: 0 },
    }, { reportingDate: '2026-09-14' });
    expect(canon.consumer.gender).toBe('02');
    const v = validateCanonical(canon);
    expect(v.valid).toBe(true);
  });
});

describe('Empty field position preservation', () => {
  test('ID segment keeps empty passport/voter slots', () => {
    const canon = {
      identification: {
        pan: 'APWPK3296H',
        passport_number: '',
        passport_issue_date: '',
        passport_expiry_date: '',
        voter_id: '',
        driving_license: '',
        dl_issue_date: '',
        dl_expiry_date: '',
        ration_card: '',
        universal_id: '',
        additional_id_1: '',
        additional_id_2: '',
      },
    };
    const line = buildID(canon);
    // ID|01|PAN||||||||||||  — empty fields must not collapse
    const parts = line.split('|');
    expect(parts[0]).toBe('ID');
    expect(parts[2]).toBe('APWPK3296H');
    expect(parts[3]).toBe('');
    expect(parts[4]).toBe('');
    expect(parts.length).toBe(14);
    expect(countPipes(line)).toBe(13);
  });

  test('A||B||C style joinFields', () => {
    expect(joinFields(['A', '', 'B', '', 'C'])).toBe('A||B||C');
  });
});

describe('Negative validation', () => {
  test('invalid PAN fails', async () => {
    const canon = await mapLosRowToCanonical({
      loan_application_id: 9,
      user_id: 9,
      full_name: 'TEST USER',
      dob: '1990-01-01',
      gender: 'male',
      pancard: 'BADPAN',
      user_mobile: '9999999999',
      personal_email: 'a@b.com',
      current_address: 'Addr',
      state: 'Maharashtra',
      pincode: '400001',
      loan_account_number: 'LAN000001',
      product_code: 'PERSONAL_LOAN',
      approved_amount: 1000,
      disbursed_at: '2026-01-01',
      employment_type: 'salaried',
      net_monthly_income: 10000,
    }, { repayment: { outstanding_amount: 1000, overdue_amount: 0, max_dpd: 0 } });

    const v = validateCanonical(canon);
    expect(v.valid).toBe(false);
    expect(v.errors.some((e) => e.error_code === 'ID_PAN_FORMAT')).toBe(true);
  });
});

describe('TUDF file generation', () => {
  test('generates header + row with hash', async () => {
    const canon = await mapLosRowToCanonical({
      loan_application_id: 1,
      user_id: 1,
      full_name: 'MANJU SURESH KRIPLANI',
      dob: '1985-07-19',
      gender: 'female',
      pancard: 'APWPK3296H',
      user_mobile: '9987191284',
      personal_email: 'manju.kriplani@gmail.com',
      current_address: 'Addr',
      state: 'Maharashtra',
      pincode: '400079',
      loan_account_number: 'IR202608250001',
      product_code: 'PERSONAL_LOAN',
      approved_amount: 10000,
      disbursed_at: '2026-08-25',
      employment_type: 'salaried',
      net_monthly_income: 70000,
    }, { repayment: { outstanding_amount: 10000, overdue_amount: 0, max_dpd: 0 } }, {
      memberId: 'NBTEST',
      shortName: 'TEST',
      reportingDate: '2026-09-14',
    });

    const row = buildConsumerRow(canon);
    expect(row.startsWith('PN|')).toBe(true);
    expect(row).toContain('|01|'); // gender female in PN segment area

    const file = generateTudfFromCanonicals([canon], {
      memberId: 'NBTEST',
      shortName: 'TEST',
      cycleCode: 'NB',
      reportingDateDdmmyyyy: '14092026',
    });
    expect(file.recordCount).toBe(1);
    expect(file.fileHash).toHaveLength(64);
    expect(file.content.split('\n').length).toBe(2);
  });

  test('flatten masks PAN when requested', async () => {
    const canon = await mapLosRowToCanonical({
      loan_application_id: 1,
      user_id: 1,
      full_name: 'MANJU SURESH KRIPLANI',
      dob: '1985-07-19',
      gender: 'female',
      pancard: 'APWPK3296H',
      user_mobile: '9987191284',
      personal_email: 'x@y.com',
      current_address: 'Addr',
      state: 'Maharashtra',
      pincode: '400079',
      loan_account_number: 'LAN000099',
      product_code: 'PERSONAL_LOAN',
      approved_amount: 10000,
      disbursed_at: '2026-08-25',
      employment_type: 'salaried',
      net_monthly_income: 70000,
    }, { repayment: { outstanding_amount: 10000 } });
    const flat = flattenCanonicalForGrid(canon, { maskSensitive: true });
    expect(flat.pan).toBe('XXXXX3296H');
  });
});
