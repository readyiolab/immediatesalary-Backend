/**
 * Map Vio / TransUnion TrueLink CIBIL JSON into a slim admin-facing report.
 */
const {
  normalizeAccountTypeCode,
  labelForAccountType,
} = require('./cibilAccountTypeMaster');
const {
  normalizeOwnershipCode,
  labelForOwnership,
  normalizePaymentFrequencyCode,
  labelForPaymentFrequency,
  normalizeAssetClassificationCode,
  labelForAssetClassification,
  normalizeCreditFacilityStatusCode,
  labelForCreditFacilityStatus,
} = require('./cibilTradelineFieldMasters');

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function pickSymbol(node) {
  if (node == null) return null;
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (
    node.symbol ||
    node.Symbol ||
    node.code ||
    node.Code ||
    node.description ||
    node.Description ||
    null
  );
}

function pickDescription(node) {
  if (node == null || typeof node !== 'object') return null;
  const d = node.description || node.Description;
  return d != null && String(d).trim() !== '' ? String(d).trim() : null;
}

/** Prefer catalogue label, then bureau description, then raw code. */
function labeledField(code, labelFn, description) {
  if (code == null || code === '') {
    return description || null;
  }
  const labeled = labelFn(code);
  if (labeled && labeled !== String(code).trim()) return labeled;
  return description || labeled || String(code).trim() || null;
}

function digTrueLink(root) {
  if (!root || typeof root !== 'object') return null;
  if (root.TrueLinkCreditReport) return root.TrueLinkCreditReport;
  const asset =
    root.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset ||
    root.cibilData?.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset ||
    root.data?.cibilData?.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset ||
    root.data?.data?.cibilData?.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset ||
    root.result?.cibilData?.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset ||
    root.result?.data?.cibilData?.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset ||
    root;
  return asset?.TrueLinkCreditReport || null;
}

/** Peel nested data/result until htmlUrl / cibilData / TrueLink envelope is visible. */
function unwrapReportEnvelope(root) {
  if (!root || typeof root !== 'object') return root || null;
  let cur = root;
  for (let i = 0; i < 5; i += 1) {
    if (
      cur.htmlUrl ||
      cur.html_url ||
      cur.cibilData ||
      cur.cibil_data ||
      cur.GetCustomerAssetsResponse ||
      cur.TrueLinkCreditReport
    ) {
      return cur;
    }
    const next = cur.data || cur.result;
    if (!next || typeof next !== 'object' || next === cur) break;
    cur = next;
  }
  return cur;
}

function parseDateLike(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') {
    const y = value.year || value.Year;
    const m = value.month || value.Month;
    const d = value.day || value.Day;
    if (y && m && d) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    if (value.date) return parseDateLike(value.date);
  }
  const s = String(value).trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return s.slice(0, 10) || null;
}

function money(value) {
  if (value == null || value === '') return null;
  const n = Number(String(value).replace(/,/g, '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Bureau sentinel (-1) means "not reported" — skip and try the next candidate. */
function firstMoney(...values) {
  for (const value of values) {
    if (value == null || value === '') continue;
    const n = money(value);
    if (n == null || n === -1) continue;
    return n;
  }
  return null;
}

function intOrNull(value) {
  if (value == null || value === '') return null;
  const n = parseInt(String(value).replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}

function mapBorrower(borrower) {
  if (!borrower || typeof borrower !== 'object') return null;

  const nameNode = borrower.BorrowerName?.Name || borrower.BorrowerName || {};
  const forename = nameNode.Forename || nameNode.forename || '';
  const surname = nameNode.Surname || nameNode.surname || '';
  const name = [forename, surname].filter(Boolean).join(' ').trim() || null;

  const phones = asArray(borrower.BorrowerTelephone)
    .map((p) => p?.PhoneNumber?.Number || p?.PhoneNumber || p?.number)
    .filter(Boolean)
    .map(String);

  const emails = asArray(borrower.EmailAddress)
    .map((e) => e?.Email || e?.email)
    .filter(Boolean)
    .map(String);

  const addresses = asArray(borrower.BorrowerAddress).map((a) => {
    const ca = a?.CreditAddress || {};
    return {
      street: ca.StreetAddress || ca.streetAddress || null,
      city: ca.City || ca.city || null,
      region: ca.Region || ca.region || null,
      postalCode: ca.PostalCode || ca.postalCode || null,
      reportedDate: parseDateLike(a?.dateReported),
      origin: pickSymbol(a?.Origin) || a?.Origin?.symbol || null,
    };
  });

  const identifiers = asArray(borrower.IdentifierPartition?.Identifier);
  let pan = null;
  for (const id of identifiers) {
    const nameKey = id?.ID?.IdentifierName || id?.IdentifierName || '';
    if (String(nameKey).toLowerCase() === 'taxid') {
      pan = id?.ID?.Id || id?.Id || null;
      break;
    }
  }

  const scoreNode = borrower.CreditScore || {};
  const factors = asArray(scoreNode.CreditScoreFactor).map((f) => {
    const texts = asArray(f?.FactorText).map(String);
    return {
      bureauCode: f?.bureauCode || pickSymbol(f?.Factor) || null,
      factor: texts.find((t) => t.startsWith('factor:')) || texts[0] || null,
      explain: texts.find((t) => t.startsWith('explain:')) || texts[1] || null,
    };
  });

  return {
    name,
    gender: borrower.Gender || null,
    dateOfBirth: parseDateLike(borrower.Birth?.BirthDate || borrower.Birth?.date || borrower.Birth),
    pan,
    phones,
    emails,
    addresses,
    score: intOrNull(scoreNode.riskScore),
    scoreName: scoreNode.scoreName || pickSymbol(scoreNode.CreditScoreModel) || null,
    populationRank: scoreNode.populationRank || null,
    scoreFactors: factors,
  };
}

function mapEnquiry(entry) {
  const inq = entry?.Inquiry || entry || {};
  return {
    subscriberName: inq.subscriberName || inq.SubscriberName || null,
    inquiryDate: parseDateLike(inq.inquiryDate || inq.InquiryDate),
    amount: money(inq.amount),
    inquiryType: inq.inquiryType || pickSymbol(inq.InquiryType) || null,
    enqControlNum: inq.enqControlNum || null,
  };
}

function mapTradeline(entry) {
  const tl = entry?.Tradeline || entry?.TradeLine || entry || {};
  const gt = tl.GrantedTrade || tl.grantedTrade || {};

  // TrueLink partition puts type on the entry + GrantedTrade; older samples use tl.AccountType.
  const accountTypeCode = normalizeAccountTypeCode(
    pickSymbol(entry?.accountTypeSymbol) ||
      entry?.accountTypeAbbreviation ||
      entry?.accountTypeDescription ||
      pickSymbol(gt.AccountType) ||
      pickSymbol(gt.CreditType) ||
      pickSymbol(tl.AccountType) ||
      tl.accountTypeSymbol ||
      tl.accountType ||
      tl.AccountTypeCode ||
      tl.accountTypeCode
  );

  const conditionNode = tl.AccountCondition || tl.accountCondition || null;
  const conditionSymbol = pickSymbol(conditionNode);
  const conditionDesc =
    (conditionNode &&
      typeof conditionNode === 'object' &&
      (conditionNode.description || conditionNode.Description)) ||
    null;
  const openClosedSymbol = pickSymbol(tl.OpenClosed || tl.openClosed);
  // Never assign OpenClosed / AccountCondition objects — UI would show [object Object].
  const condition =
    (conditionDesc && String(conditionDesc)) ||
    (conditionSymbol && String(conditionSymbol)) ||
    (openClosedSymbol && String(openClosedSymbol)) ||
    null;

  const dateOpened = parseDateLike(tl.dateOpened || tl.DateOpened || tl.dateAccountOpened);
  const dateClosed = parseDateLike(tl.dateClosed || tl.DateClosed || tl.dateAccountClosed);
  const currentBalance = money(tl.currentBalance || tl.CurrentBalance || tl.balance);

  const statusRaw = [conditionDesc, conditionSymbol, openClosedSymbol]
    .filter((v) => v != null && String(v).trim() !== '')
    .map((v) => String(v).toLowerCase())
    .join(' ');

  let status = 'unknown';
  if (dateClosed) {
    status = 'closed';
  } else if (
    /\b(close|closed|settled|written|wrtoff|charge.?off)\b/.test(statusRaw) ||
    statusRaw === 'c' ||
    statusRaw === 'cls'
  ) {
    status = 'closed';
  } else if (
    /\b(open|active|current|std|standard)\b/.test(statusRaw) ||
    statusRaw === 'a' ||
    statusRaw === 'o'
  ) {
    status = 'active';
  } else if (dateOpened != null || currentBalance != null) {
    // Empty OpenClosed is common on TrueLink; no close date ⇒ still open/active.
    status = 'active';
  }

  const dpd =
    intOrNull(tl.worstDelinquency || tl.WorstDelinquency) ??
    intOrNull(tl.daysPastDue || tl.DaysPastDue || tl.lateCount30) ??
    0;

  const amountPastDue = firstMoney(
    gt.amountPastDue,
    gt.AmountPastDue,
    tl.amountPastDue,
    tl.AmountPastDue,
    tl.pastDue
  );
  const emi = firstMoney(
    gt.EMIAmount,
    gt.emiAmount,
    tl.EMIAmount,
    tl.emiAmount,
    tl.scheduledPaymentAmount
  );

  const ownershipNode =
    tl.AccountDesignator ||
    gt.AccountDesignator ||
    tl.Ownership ||
    gt.Ownership ||
    null;
  const ownershipRaw = pickSymbol(ownershipNode);
  const ownershipCode = normalizeOwnershipCode(ownershipRaw);
  const ownership = labeledField(
    ownershipCode || ownershipRaw,
    labelForOwnership,
    pickDescription(ownershipNode)
  );

  const paymentFreqNode =
    gt.PaymentFrequency || tl.PaymentFrequency || tl.paymentFrequency || null;
  const paymentFrequencyRaw =
    pickSymbol(paymentFreqNode) ||
    (typeof tl.paymentFrequency === 'string' ? tl.paymentFrequency : null);
  const paymentFrequencyCode = normalizePaymentFrequencyCode(paymentFrequencyRaw);
  const paymentFrequency = labeledField(
    paymentFrequencyCode || paymentFrequencyRaw,
    labelForPaymentFrequency,
    pickDescription(paymentFreqNode)
  );

  const assetClassNode =
    gt.AssetClassification ||
    tl.AssetClassification ||
    tl.assetClassification ||
    null;
  const assetClassificationRaw = pickSymbol(assetClassNode);
  const assetClassificationCode = normalizeAssetClassificationCode(assetClassificationRaw);
  const assetClassification = labeledField(
    assetClassificationCode || assetClassificationRaw,
    labelForAssetClassification,
    pickDescription(assetClassNode)
  );

  const facilityNode =
    gt.CreditFacilityStatus ||
    tl.CreditFacilityStatus ||
    tl.creditFacilityStatus ||
    conditionNode ||
    null;
  const creditFacilityStatusRaw = pickSymbol(facilityNode);
  const creditFacilityStatusCode = normalizeCreditFacilityStatusCode(
    creditFacilityStatusRaw
  );
  const creditFacilityStatus = labeledField(
    creditFacilityStatusCode || creditFacilityStatusRaw,
    labelForCreditFacilityStatus,
    pickDescription(facilityNode) || conditionDesc
  );

  return {
    accountTypeCode,
    accountType: labelForAccountType(accountTypeCode) || accountTypeCode,
    creditorName:
      tl.creditorName ||
      tl.CreditorName ||
      tl.subscriberName ||
      tl.SubscriberName ||
      pickSymbol(tl.IndustryCode) ||
      null,
    accountNumber: tl.accountNumber || tl.AccountNumber || tl.maskedAccountNumber || null,
    status,
    accountCondition: condition,
    creditFacilityStatusCode: creditFacilityStatusCode || null,
    creditFacilityStatus,
    dateOpened,
    dateClosed,
    dateReported: parseDateLike(tl.dateReported || tl.DateReported),
    sanctionedAmount: firstMoney(
      tl.highCreditAmount,
      tl.HighCreditAmount,
      gt.CreditLimit,
      gt.creditLimit,
      tl.creditLimit,
      tl.CreditLimit,
      tl.highBalance,
      gt.highBalance
    ),
    currentBalance,
    amountPastDue,
    emi,
    ownershipCode: ownershipCode || null,
    ownership,
    assetClassificationCode: assetClassificationCode || null,
    assetClassification,
    dpd,
    paymentFrequencyCode: paymentFrequencyCode || null,
    paymentFrequency,
  };
}

/**
 * @param {object} vioResult — output of runCibilCheck or raw GET check body
 * @returns {{ score, htmlUrl, message, borrower, tradelines, enquiries, summary, rawTree }}
 */
function mapVioCibilReport(vioResult) {
  const envelope = unwrapReportEnvelope(vioResult);
  const htmlUrl =
    envelope?.htmlUrl ||
    envelope?.html_url ||
    vioResult?.htmlUrl ||
    vioResult?.html_url ||
    null;
  const message = envelope?.message || vioResult?.message || null;
  const cibilData =
    envelope?.cibilData ||
    envelope?.cibil_data ||
    envelope?.GetCustomerAssetsResponse ||
    vioResult?.cibilData ||
    vioResult?.cibil_data ||
    vioResult?.GetCustomerAssetsResponse ||
    envelope;

  const trueLink =
    digTrueLink({ cibilData }) || digTrueLink(cibilData) || digTrueLink(envelope) || digTrueLink(vioResult);
  const borrower = mapBorrower(trueLink?.Borrower);
  const tradelines = asArray(
    trueLink?.TradeLinePartition || trueLink?.TradelinePartition || trueLink?.TradeLines
  ).map(mapTradeline);

  const enquiries = asArray(trueLink?.InquiryPartition || trueLink?.EnquiryPartition).map(
    mapEnquiry
  );

  const score = borrower?.score ?? null;
  const active = tradelines.filter((t) => t.status === 'active').length;
  const closed = tradelines.filter((t) => t.status === 'closed').length;
  const overdue = tradelines.filter((t) => Number(t.amountPastDue) > 0 || Number(t.dpd) > 0).length;
  const maxDpd = tradelines.reduce((m, t) => Math.max(m, Number(t.dpd) || 0), 0);
  const totalOverdue = tradelines.reduce((s, t) => s + (Number(t.amountPastDue) || 0), 0);

  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
  const inquiries6m = enquiries.filter((e) => {
    if (!e.inquiryDate) return false;
    const d = new Date(e.inquiryDate);
    return !Number.isNaN(d.getTime()) && d >= sixMonthsAgo;
  }).length;

  return {
    score,
    scoreName: borrower?.scoreName || null,
    htmlUrl,
    message,
    borrower,
    tradelines,
    enquiries,
    summary: {
      totalAccounts: tradelines.length,
      activeAccounts: active,
      closedAccounts: closed,
      overdueAccounts: overdue,
      daysPastDue: maxDpd,
      totalOverdueAmount: totalOverdue,
      inquiries6m,
      inquiriesTotal: enquiries.length,
    },
    fraudIndicator: Boolean(trueLink?.FraudIndicator),
    referenceKey: trueLink?.ReferenceKey || null,
  };
}

module.exports = {
  mapVioCibilReport,
  digTrueLink,
  unwrapReportEnvelope,
  mapBorrower,
  mapTradeline,
  mapEnquiry,
  asArray,
  parseDateLike,
};
