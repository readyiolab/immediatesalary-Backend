const {
  flattenEmploymentHistory,
  detectMoonlighting,
  isActiveEmployment,
  resultCodeMessage,
  isEmploymentCircuitFailure,
  resolveEmploymentApiBase,
  throwIfCircuitOpen,
  employmentCircuit,
  buildUanAdvancedV3Body,
  RESULT_NO_RECORD,
  RESULT_TOO_MANY,
} = require('../services/kyc/digitapEmploymentService');

describe('digitapEmploymentService — UAN-Advanced V3 mapper', () => {
  test('flattenEmploymentHistory maps history rows with basic name and uan', () => {
    const result = {
      uan: ['101911839218'],
      summary: { matching_uan: '101911839218' },
      uan_details: {
        '101911839218': {
          basic_details: { name: 'GANAVEERI SUBBARAYAN NARENDRAKUMAR' },
          employment_details: {
            member_id: 'PYKRP24601000000010056',
            establishment_name: 'DIGITAP.AI ENTERPRISE SOLUTIONS PRIVATE LIMITED',
            date_of_joining: '2023-01-02',
            date_of_exit: '',
          },
          employment_history: [
            {
              establishment_name: 'DIGITAP.AI ENTERPRISE SOLUTIONS PRIVATE LIMITED',
              establishment_id: 'PYKRP2460100000',
              member_id: 'PYKRP24601000000010056',
              date_of_exit: '',
              date_of_joining: '2023-01-02',
              employment_period_in_months: 18,
            },
          ],
        },
      },
    };

    const rows = flattenEmploymentHistory(result);
    expect(rows).toHaveLength(1);
    expect(rows[0].uan).toBe('101911839218');
    expect(rows[0].name).toBe('GANAVEERI SUBBARAYAN NARENDRAKUMAR');
    expect(rows[0].establishment_name).toContain('DIGITAP.AI');
    expect(rows[0].member_id).toBe('PYKRP24601000000010056');
    expect(rows[0].date_of_joining).toBe('2023-01-02');
    expect(rows[0].date_of_exit).toBe('');
  });

  test('flattenEmploymentHistory falls back to employment_details when history is missing', () => {
    const result = {
      uan_details: {
        '100000000001': {
          basic_details: { name: 'TEST USER' },
          employment_details: {
            establishment_name: 'ACME PVT LTD',
            member_id: 'MEM1',
            date_of_joining: '2022-01-01',
            date_of_exit: '2023-01-01',
          },
        },
      },
    };
    const rows = flattenEmploymentHistory(result);
    expect(rows).toHaveLength(1);
    expect(rows[0].establishment_name).toBe('ACME PVT LTD');
    expect(detectMoonlighting(rows)).toBe(0);
  });

  test('isActiveEmployment treats empty and 1800 exit dates as active', () => {
    expect(isActiveEmployment({ date_of_exit: '' })).toBe(true);
    expect(isActiveEmployment({ date_of_exit: '1800-01-01' })).toBe(true);
    expect(isActiveEmployment({ date_of_exit: '2023-10-12' })).toBe(false);
  });

  test('detectMoonlighting is 1 when a single UAN has two open jobs', () => {
    const rows = flattenEmploymentHistory({
      uan_details: {
        '101000000001': {
          basic_details: { name: 'A' },
          employment_history: [
            { establishment_name: 'CO A', date_of_exit: '', date_of_joining: '2023-01-01' },
            { establishment_name: 'CO B', date_of_exit: '', date_of_joining: '2024-01-01' },
          ],
        },
      },
    });
    expect(rows).toHaveLength(2);
    expect(detectMoonlighting(rows)).toBe(1);
  });

  test('detectMoonlighting is 1 when two UANs each have an open job', () => {
    const rows = flattenEmploymentHistory({
      uan_details: {
        '101000000001': {
          basic_details: { name: 'A' },
          employment_history: [
            { establishment_name: 'CO A', date_of_exit: '', date_of_joining: '2022-01-01' },
          ],
        },
        '101000000002': {
          basic_details: { name: 'A' },
          employment_history: [
            { establishment_name: 'CO B', date_of_exit: '', date_of_joining: '2024-01-01' },
          ],
        },
      },
    });
    expect(rows).toHaveLength(2);
    expect(detectMoonlighting(rows)).toBe(1);
  });

  test('detectMoonlighting is 0 when only one job is open', () => {
    const rows = flattenEmploymentHistory({
      uan_details: {
        '101000000001': {
          basic_details: { name: 'A' },
          employment_history: [
            { establishment_name: 'CO A', date_of_exit: '2022-06-30', date_of_joining: '2018-01-01' },
            { establishment_name: 'CO B', date_of_exit: '', date_of_joining: '2022-07-01' },
          ],
        },
      },
    });
    expect(detectMoonlighting(rows)).toBe(0);
  });

  test('flattenEmploymentHistory maps Basic_details PascalCase and leave_reason', () => {
    const result = {
      uan: ['100722102001'],
      summary: {
        is_employed: false,
        uan_count: 1,
        date_of_exit_marked: true,
        recent_employer_data: {
          matching_uan: '100722102001',
          establishment_name: 'DELTA CORP LTD',
          date_of_exit: '10-06-2017',
          date_of_joining: '05-05-2016',
        },
      },
      uan_details: {
        '100722102001': {
          Basic_details: {
            gender: 'MALE',
            date_of_birth: '17-SEP-1987',
            name: 'RAMESH PREMCHAND BARAD',
            mobile: '',
            aadhaar_verification_status: -1,
          },
          employment_details: {
            member_id: 'GAGOA00134350000002084',
            establishment_id: 'GAGOA0013435000',
            date_of_exit: '10-06-2017',
            date_of_joining: '05-05-2016',
            leave_reason: 'CESSATION (SHORT SERVICE) - Any other reason',
            establishment_name: 'DELTA CORP LTD',
          },
        },
      },
    };
    const rows = flattenEmploymentHistory(result);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('RAMESH PREMCHAND BARAD');
    expect(rows[0].leave_reason).toContain('CESSATION');
    expect(rows[0].establishment_id).toBe('GAGOA0013435000');

    const { extractEmploymentExtras, buildEmploymentFromVerificationRow } = require('../services/kyc/digitapEmploymentService');
    const extras = extractEmploymentExtras({ result, input_data: { uan: '100722102001' } });
    expect(extras.summary.is_employed).toBe(false);
    expect(extras.basic_details_by_uan['100722102001'].name).toBe('RAMESH PREMCHAND BARAD');
    expect(extras.uan_list).toEqual(['100722102001']);

    const shaped = buildEmploymentFromVerificationRow({
      uan: '100722102001',
      uan_status: 'success',
      moonlighting_detected: 0,
      employment_history: JSON.stringify([{ establishment_name: 'DELTA CORP LTD', uan: '100722102001' }]),
      verification_response: JSON.stringify({ result, input_data: { uan: '100722102001' } }),
    });
    expect(shaped.summary.is_employed).toBe(false);
    expect(shaped.basic_details_by_uan['100722102001'].gender).toBe('MALE');
    expect(shaped.employment_history[0].name).toBe('RAMESH PREMCHAND BARAD');
  });

  test('resultCodeMessage maps 103 and 104', () => {
    expect(resultCodeMessage(RESULT_NO_RECORD)).toBe('No record(s) found');
    expect(resultCodeMessage(RESULT_TOO_MANY)).toBe('Too many responses');
    expect(resultCodeMessage(RESULT_NO_RECORD, 'No record(s) found')).toBe('No record(s) found');
  });

  test('flattenEmploymentHistory maps UAN-Advanced V3 payload (employment_details + epfo)', () => {
    const result = {
      uan: ['100548426001'],
      summary: {
        recent_employer_data: {
          matching_uan: '100548426001',
          establishment_id: 'MHBAN00468XXXXX',
          establishment_name: 'ABP NETWORK PRIVATE LIMITED',
          date_of_joining: '2015-04-01',
          date_of_exit: '',
          epfo: { is_recent: true, has_pf_filings_details: true },
        },
      },
      uan_details: {
        '100548426001': {
          basic_details: { name: 'Subhashish Nayak' },
          employment_details: {
            member_id: 'MHBAN00468XXXXX0002521',
            establishment_id: 'MHBAN00468XXXXX',
            date_of_exit: '',
            date_of_joining: '2015-04-01',
            establishment_name: 'ABP NETWORK PRIVATE LIMITED',
          },
        },
      },
    };
    const rows = flattenEmploymentHistory(result);
    expect(rows).toHaveLength(1);
    expect(rows[0].establishment_name).toContain('ABP');
    expect(rows[0].epfo).toEqual({ is_recent: true, has_pf_filings_details: true });
  });

  test('buildUanAdvancedV3Body sends only client_ref_num and uan (ignores extra fields)', () => {
    const body = buildUanAdvancedV3Body({
      uan: '100548426001',
      clientRefNum: 'UAN_LM000001_1',
      pan: 'ABCPE1234F',
      mobile: '919540611111',
      dob: '26-07-1987',
      employeeName: 'Amit Chaurasia',
      employerName: 'Amazon',
    });
    expect(body).toEqual({
      client_ref_num: 'UAN_LM000001_1',
      uan: '100548426001',
    });
    expect(body.pan).toBeUndefined();
    expect(body.mobile).toBeUndefined();
    expect(body.dob).toBeUndefined();
    expect(body.employee_name).toBeUndefined();
    expect(body.employer_name).toBeUndefined();
    expect(body.name_match_method).toBeUndefined();
    expect(body.run_alternate_pan_flow).toBeUndefined();
  });

  test('buildUanAdvancedV3Body sends mobile-only when UAN absent', () => {
    const body = buildUanAdvancedV3Body({
      mobile: '919848771234',
      clientRefNum: 'UAN_MOBILE_1',
      pan: 'ABCPE1234F',
    });
    expect(body).toEqual({
      client_ref_num: 'UAN_MOBILE_1',
      mobile: '9848771234',
    });
    expect(body.uan).toBeUndefined();
    expect(body.pan).toBeUndefined();
  });

  test('buildUanAdvancedV3Body prefers UAN over mobile when both present', () => {
    const body = buildUanAdvancedV3Body({
      uan: '101341774001',
      mobile: '9848771234',
      clientRefNum: 'UAN_BOTH_1',
    });
    expect(body).toEqual({
      client_ref_num: 'UAN_BOTH_1',
      uan: '101341774001',
    });
    expect(body.mobile).toBeUndefined();
  });

  test('normalizeMobile10 and Date_of_birth casing', () => {
    const { normalizeMobile10, normalizeBasicDetails } = require('../services/kyc/digitapEmploymentService');
    expect(normalizeMobile10('+91-9848771234')).toBe('9848771234');
    expect(normalizeMobile10('9848771234')).toBe('9848771234');
    const basic = normalizeBasicDetails({
      basic_details: {
        name: 'Santosh Kumar N',
        Date_of_birth: '1985-05-09',
        gender: 'MALE',
      },
    });
    expect(basic.date_of_birth).toBe('1985-05-09');
  });

  test('flattenEmploymentHistory maps mobile-lookup multi-UAN sample', () => {
    const result = {
      uan: ['100624501001', '100757518001', '101114719001', '101341774001'],
      summary: {
        recent_employer_data: {
          member_id: 'APHYD13887700000010568',
          establishment_id: 'APHYD1388770000',
          date_of_exit: '',
          date_of_joining: '2020-06-01',
          establishment_name: 'SABOO AUTO ZONE',
          matching_uan: '101341774001',
        },
        is_employed: true,
        uan_count: 4,
        date_of_exit_marked: false,
      },
      uan_details: {
        '100624501001': {
          basic_details: {
            gender: 'MALE',
            date_of_birth: '1985-05-09',
            name: 'NACHARAM SANTOSH KUMAR',
          },
          employment_details: {
            member_id: 'APHYD00735480000000202',
            establishment_id: 'APHYD0073548000',
            date_of_exit: '2015-12-09',
            date_of_joining: '2014-10-01',
            leave_reason: 'CESSATION (SHORT SERVICE) - Any other reason',
            establishment_name: 'SRI HARSHA TRUCKING PVT LTD',
          },
        },
        '100757518001': {
          basic_details: {
            gender: 'MALE',
            Date_of_birth: '1985-05-09',
            name: 'Santosh Kumar N',
          },
          employment_details: {
            member_id: 'APHYD00240350000004531',
            establishment_id: 'APHYD0024035000',
            date_of_exit: '2016-09-14',
            date_of_joining: '2015-12-16',
            establishment_name: 'JASPER INDUSTRIES PVT LIMITED',
          },
        },
        '101114719001': {
          basic_details: {
            gender: 'MALE',
            date_of_birth: '1985-05-09',
            name: 'NACHARAM SANTOSH KUMAR',
          },
          employment_details: {
            member_id: 'APHYD13887700000010193',
            establishment_id: 'APHYD1388770000',
            date_of_exit: '',
            date_of_joining: '2017-05-02',
            establishment_name: 'SABOO AUTO ZONE',
          },
        },
        '101341774001': {
          basic_details: {
            gender: 'MALE',
            date_of_birth: '1985-05-09',
            name: 'Nacharam Santosh Kumar',
          },
          employment_details: {
            member_id: 'APHYD13887700000010568',
            establishment_id: 'APHYD1388770000',
            date_of_exit: '',
            date_of_joining: '2020-06-01',
            establishment_name: 'SABOO AUTO ZONE',
          },
        },
      },
    };

    const rows = flattenEmploymentHistory(result);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(detectMoonlighting(rows)).toBe(1);

    const { extractEmploymentExtras } = require('../services/kyc/digitapEmploymentService');
    const extras = extractEmploymentExtras({
      result,
      input_data: { mobile: '9848771234', request_id: 'dg152671' },
    });
    expect(extras.uan_list).toHaveLength(4);
    expect(extras.summary.recent_employer_data.matching_uan).toBe('101341774001');
    expect(extras.basic_details_by_uan['100757518001'].date_of_birth).toBe('1985-05-09');
    expect(extras.input_data.mobile).toBe('9848771234');
  });
});

describe('digitapEmploymentService — CV host and circuit', () => {
  beforeEach(() => {
    employmentCircuit.reset();
  });

  test('apiBase in production is svc.digitap.ai/cv without inheriting DIGITAP_BASE_URL', () => {
    expect(resolveEmploymentApiBase({ employmentBaseUrl: '', nodeEnv: 'production' })).toBe(
      'https://svc.digitap.ai/cv'
    );
    expect(resolveEmploymentApiBase({ employmentBaseUrl: '', nodeEnv: 'development' })).toBe(
      'https://svcdemo.digitap.work/cv'
    );
  });

  test('does not append /cv onto api.digitap.ai', () => {
    expect(
      resolveEmploymentApiBase({ employmentBaseUrl: 'https://api.digitap.ai', nodeEnv: 'production' })
    ).toBe('https://svc.digitap.ai/cv');
  });

  test('explicit /cv override is kept', () => {
    expect(
      resolveEmploymentApiBase({
        employmentBaseUrl: 'https://svcdemo.digitap.work/cv',
        nodeEnv: 'production',
      })
    ).toBe('https://svcdemo.digitap.work/cv');
  });

  test('400/401/506 do not count as circuit failures', () => {
    expect(isEmploymentCircuitFailure(400)).toBe(false);
    expect(isEmploymentCircuitFailure(401)).toBe(false);
    expect(isEmploymentCircuitFailure(404)).toBe(false);
    expect(isEmploymentCircuitFailure(506)).toBe(false);
    expect(isEmploymentCircuitFailure(500)).toBe(true);
    expect(isEmploymentCircuitFailure(505)).toBe(true);

    for (let i = 0; i < 8; i += 1) {
      if (isEmploymentCircuitFailure(400)) employmentCircuit.recordFailure();
      else employmentCircuit.recordSuccess();
    }
    expect(employmentCircuit.getState().state).toBe('CLOSED');
  });

  test('circuit-open error has status 503', () => {
    for (let i = 0; i < 4; i += 1) {
      employmentCircuit.recordFailure();
    }
    expect(employmentCircuit.getState().state).toBe('OPEN');
    expect(() => throwIfCircuitOpen()).toThrow(/temporarily unavailable/);
    try {
      throwIfCircuitOpen();
    } catch (err) {
      expect(err.status).toBe(503);
      expect(err.code).toBe('DIGITAP_EMPLOYMENT_CIRCUIT_OPEN');
    }
  });
});
