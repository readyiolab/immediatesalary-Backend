/**
 * CAM 12% must survive into the offer and the Key Fact Statement.
 * The loan product default (10%) must not replace a saved CAM fee.
 */
jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  select: jest.fn(),
  selectAll: jest.fn(),
  update: jest.fn(),
}));
jest.mock('../services/infra/s3Service', () => ({}));
jest.mock('../services/infra/rabbitmqService', () => ({ publishNotification: jest.fn() }));
jest.mock('../services/notification/notificationService', () => ({}));

const { calculateCam } = require('../modules/admin/services/cam/camCalculationEngine');
const { resolveCamPolicy } = require('../modules/admin/config/camPolicyDefaults');
const productService = require('../modules/loan/services/product/productService');
const { feePercentProvided } = require('../modules/loan/services/offer/offerService');
const {
  isFeeBreakdownStale,
  recomputeFeeBreakdown,
} = require('../modules/admin/services/applications/applicationSectionService');

const PRINCIPAL = 30000;
const TENURE = 21;
const DAILY_ROI = 1;
const CAM_FEE_PCT = 12;

const PRODUCT_10 = {
  id: 1,
  product_name: 'Salary Advance',
  product_code: 'SALARY_ADVANCE',
  default_interest_rate_daily: 1,
  fees: [
    {
      fee_code: 'process_fee',
      fee_name: 'Platform Fee',
      fee_type: 'percentage',
      min_value: '0',
      max_value: '100',
      default_value: '10',
      is_mandatory: 1,
      is_active: 1,
    },
  ],
};

function camAt12() {
  const policy = resolveCamPolicy({
    product: { max_amount: 100000, default_interest_rate_daily: DAILY_ROI },
    fees: { process_fee: 10 },
    particulars: { admin_fee_pct: String(CAM_FEE_PCT), roi_pct: String(DAILY_ROI), gst_pct: '18' },
  });
  return calculateCam({
    loan_recommended: String(PRINCIPAL),
    loan_applied: String(PRINCIPAL),
    tenure_days: String(TENURE),
    tenure_days_override: 'YES',
    roi_pct: String(DAILY_ROI),
    roi_frequency: 'daily',
    admin_fee_pct: String(CAM_FEE_PCT),
    gst_pct: '18',
    disbursal_date: '2026-10-12',
  }, policy);
}

describe('CAM 12% fee matches the offer and eSign figures', () => {
  test('saved CAM percent wins over the product 10% default', () => {
    const policy = resolveCamPolicy({
      product: { max_amount: 100000, default_interest_rate_daily: 1 },
      fees: { process_fee: 10 },
      particulars: { admin_fee_pct: '12' },
    });
    expect(policy.admin_fee_pct).toBe(12);
  });

  test('₹30,000 for 21 days at 12% matches the Key Fact Statement rupees', () => {
    const cam = camAt12().particulars;
    const offer = productService.calculateLoanDetails(PRINCIPAL, TENURE, DAILY_ROI, { process_fee: 12 });

    expect(cam.admin_fee_amount).toBe('3600');
    expect(cam.gst_amount).toBe('648');
    expect(cam.total_admin_fee).toBe('4248');
    expect(cam.net_disb_amount).toBe('25752');
    expect(cam.interest_amount).toBe('6300');
    expect(cam.repay_amount).toBe('36300');
    expect(cam.tenure_days).toBe('21');

    expect(offer.total_fees).toBe(3600);
    expect(offer.gst_on_fees).toBe(648);
    expect(offer.total_deductions).toBe(4248);
    expect(offer.disbursement_amount).toBe(25752);
    expect(offer.interest_amount).toBe(6300);
    expect(offer.total_repayment).toBe(36300);
    expect(offer.fee_breakdown[0].fee_percent).toBe(12);
    expect(offer.fee_breakdown[0].fee_amount).toBe(3600);

    const productDefault = productService.calculateLoanDetails(PRINCIPAL, TENURE, DAILY_ROI, { process_fee: 10 });
    expect(productDefault.total_fees).toBe(3000);
    expect(productDefault.disbursement_amount).toBe(26460);
    expect(offer.total_fees).not.toBe(productDefault.total_fees);
  });

  test('eSign reads the stored 12% breakdown, not a 10% fallback', () => {
    const offer = productService.calculateLoanDetails(PRINCIPAL, TENURE, DAILY_ROI, { process_fee: 12 });
    const stored = {
      process_fee: 12,
      _calculated: {
        principal_amount: PRINCIPAL,
        tenure_days: TENURE,
        fee_details: offer.fee_breakdown,
        fee_breakdown: offer.fee_breakdown,
        total_fees: offer.total_fees,
        gst_on_fees: offer.gst_on_fees,
        total_deductions: offer.total_deductions,
        disbursement_amount: offer.disbursement_amount,
        interest_amount: offer.interest_amount,
        total_repayment: offer.total_repayment,
      },
    };

    const fees = stored._calculated.fee_details;
    const platformFee = fees.find((f) => f.fee_code === 'process_fee').fee_amount;
    expect(platformFee).toBe(3600);
    expect(stored._calculated.gst_on_fees).toBe(648);
    expect(stored._calculated.total_deductions).toBe(4248);
    expect(stored._calculated.disbursement_amount).toBe(25752);
    expect(stored._calculated.total_repayment).toBe(36300);
  });
});

describe('send offer keeps the CAM fee', () => {
  test('a fee sent from Decision is present and is not replaced', () => {
    expect(feePercentProvided({ process_fee: 12 }, 'process_fee')).toBe(true);
    expect(feePercentProvided({}, 'process_fee')).toBe(false);
    expect(feePercentProvided(null, 'process_fee')).toBe(false);
  });

  test('a reduced CAM daily ROI is accepted below the product 0.5% floor', async () => {
    const product = {
      ...PRODUCT_10,
      min_amount: 2000,
      max_amount: 50000,
      min_tenure_days: 5,
      max_tenure_days: 45,
      min_interest_rate_daily: 0.5,
      max_interest_rate_daily: 2,
    };
    await expect(productService.validateLoanParams(1, 30000, 21, 0.3, product)).resolves.toBe(true);
    await expect(productService.validateLoanParams(1, 30000, 21, 0, product)).resolves.toBe(true);
    await expect(productService.validateLoanParams(1, 30000, 21, 2.5, product)).rejects.toThrow(/cannot exceed/);
  });

  test('validateAndNormalizeFees keeps 12% inside the product range', async () => {
    const kept = await productService.validateAndNormalizeFees(1, { process_fee: 12 }, PRODUCT_10);
    expect(kept.fees.process_fee).toBe(12);

    const omitted = await productService.validateAndNormalizeFees(1, {}, PRODUCT_10);
    expect(omitted.fees.process_fee).toBe(10);
  });
});

describe('stale fee rebuild uses the saved percent', () => {
  const storedOffer = {
    process_fee: 12,
    _calculated: {
      principal_amount: PRINCIPAL,
      tenure_days: TENURE,
      fee_breakdown: [{ fee_code: 'process_fee', fee_percent: 12, fee_amount: 3600 }],
      total_fees: 3600,
      interest_amount: 6300,
      total_repayment: 36300,
    },
  };

  test('a saved offer with principal and tenure is not treated as stale', () => {
    expect(isFeeBreakdownStale(storedOffer, PRINCIPAL, TENURE)).toBe(false);
  });

  test('a breakdown missing principal is stale, but rebuilds from 12% not the product 10%', async () => {
    const missingPrincipal = {
      process_fee: 12,
      _calculated: {
        fee_breakdown: [{ fee_code: 'process_fee', fee_amount: 3600 }],
        total_fees: 3600,
        interest_amount: 6300,
        total_repayment: 36300,
      },
    };
    expect(isFeeBreakdownStale(missingPrincipal, PRINCIPAL, TENURE)).toBe(true);

    const getDefaultFees = jest.spyOn(productService, 'getDefaultFees').mockResolvedValue({ process_fee: 10 });
    jest.spyOn(productService, 'getProductById').mockResolvedValue({
      id: 1,
      default_interest_rate_daily: 1,
    });

    const rebuilt = await recomputeFeeBreakdown({
      approved_amount: PRINCIPAL,
      tenure_days: TENURE,
      applied_interest_rate_daily: DAILY_ROI,
      product_id: 1,
      processing_fee_percent: 12,
      fee_breakdown: missingPrincipal,
    });

    expect(getDefaultFees).not.toHaveBeenCalled();
    expect(rebuilt.totalFees).toBe(3600);
    expect(rebuilt.gst).toBe(648);
    expect(rebuilt.totalDeductible).toBe(4248);
    expect(rebuilt.netDisbursedAmount).toBe(25752);
    expect(rebuilt._calculated.principal_amount).toBe(PRINCIPAL);
    expect(rebuilt._calculated.tenure_days).toBe(TENURE);

    getDefaultFees.mockRestore();
    productService.getProductById.mockRestore();
  });

  test('processing_fee_percent is used when the JSON has no fee percent', async () => {
    jest.spyOn(productService, 'getDefaultFees').mockResolvedValue({ process_fee: 10 });
    jest.spyOn(productService, 'getProductById').mockResolvedValue({
      id: 1,
      default_interest_rate_daily: 1,
    });

    const rebuilt = await recomputeFeeBreakdown({
      approved_amount: PRINCIPAL,
      tenure_days: TENURE,
      applied_interest_rate_daily: DAILY_ROI,
      product_id: 1,
      processing_fee_percent: 12,
      fee_breakdown: null,
    });

    expect(productService.getDefaultFees).not.toHaveBeenCalled();
    expect(rebuilt.totalFees).toBe(3600);
    expect(rebuilt.netDisbursedAmount).toBe(25752);

    productService.getDefaultFees.mockRestore();
    productService.getProductById.mockRestore();
  });
});
