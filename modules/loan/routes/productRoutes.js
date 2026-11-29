const express = require('express');
const router = express.Router();
const { catalogRetiredError, calculateLoanDetails, getLoanTerms, getDefaultFees } = require('../../../config/loanTermsDefaults');

function retiredResponse(res, action) {
  const err = catalogRetiredError(action);
  return res.status(err.statusCode || 410).json({
    status: 0,
    message: err.message,
  });
}

// Catalog retired — CAM is SSOT. Keep calculate for internal/legacy callers; everything else 410.

router.get('/', (_req, res) => retiredResponse(res, 'list products'));
router.get('/default', (_req, res) => retiredResponse(res, 'fetch default product'));
router.get('/:id', (_req, res) => retiredResponse(res, 'fetch products'));

router.post('/calculate', async (req, res) => {
  try {
    const { principal, tenure_days, interest_rate_daily, fee_overrides } = req.body;
    if (!principal || !tenure_days) {
      return res.status(400).json({
        status: 0,
        message: 'Principal amount and tenure days are required',
      });
    }

    const terms = getLoanTerms();
    const rate = interest_rate_daily != null ? interest_rate_daily : terms.roi_pct_daily;
    const feeBreakdown = { ...getDefaultFees(), ...(fee_overrides || {}) };
    const calculation = calculateLoanDetails(
      parseFloat(principal),
      parseInt(tenure_days, 10),
      parseFloat(rate),
      feeBreakdown
    );

    res.json({
      status: 1,
      message: 'Loan calculated successfully',
      data: {
        scheme_name: terms.scheme_name,
        ...calculation,
      },
    });
  } catch (error) {
    console.error('Calculate loan error:', error);
    res.status(400).json({
      status: 0,
      message: error.message,
    });
  }
});

router.post('/', (_req, res) => retiredResponse(res, 'create products'));
router.put('/:id', (_req, res) => retiredResponse(res, 'update products'));
router.put('/:id/activate', (_req, res) => retiredResponse(res, 'activate products'));
router.put('/:id/deactivate', (_req, res) => retiredResponse(res, 'deactivate products'));
router.put('/:id/default', (_req, res) => retiredResponse(res, 'set default product'));
router.delete('/:id', (_req, res) => retiredResponse(res, 'delete products'));

module.exports = router;
