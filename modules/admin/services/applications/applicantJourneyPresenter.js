const INTAKE_COMPLETE_STATUSES = new Set([
  'submitted',
  'under_review',
  'pending_pd',
  'recommended',
  'approved',
  'rejected',
  'offer_sent',
  'offer_accepted',
  'offer_rejected',
  'video_declaration_pending',
  'video_declaration_submitted',
  'video_declaration_rejected',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
  'disbursed',
  'closed',
  'defaulted',
  'settled',
]);

const ESIGN_DONE_STATUSES = new Set([
  'esign_completed',
  'mandate_pending',
  'payment_pending',
  'disbursed',
  'closed',
  'defaulted',
  'settled',
]);

function presentApplicantJourney({ catalog, byName = {}, appStatus, esignCompletedAt = null, applicationId = null }) {
  const status = String(appStatus || '').toLowerCase();
  const intakeDone = INTAKE_COMPLETE_STATUSES.has(status);
  const esignDone = ESIGN_DONE_STATUSES.has(status);
  const esignCurrent = status === 'esign_pending';

  const steps = catalog.map((item) => {
    const row = byName[item.name];
    let raw = String(row?.step_status || '').toLowerCase();
    if (item.name === 'esign') {
      if (esignDone || raw === 'completed' || raw === 'complete') raw = 'completed';
      else if (esignCurrent) raw = 'in_progress';
      else raw = 'incomplete';
    } else if (intakeDone && raw !== 'failed') {
      raw = 'completed';
    }

    let step_status = 'incomplete';
    if (raw === 'completed' || raw === 'complete') step_status = 'completed';
    else if (raw === 'failed') step_status = 'failed';
    else if (raw === 'in_progress') step_status = 'in_progress';

    return {
      id: row?.id || null,
      step_name: item.name,
      step_label: item.label,
      step_order: item.order,
      step_status,
      completed_at: row?.completed_at || (item.name === 'esign' && esignDone ? esignCompletedAt : null),
      loan_application_id: applicationId,
      is_current: false,
    };
  });

  steps.forEach((step) => { step.is_current = false; });
  if (esignCurrent) {
    const esign = steps.find((s) => s.step_name === 'esign');
    if (esign) esign.is_current = true;
  } else if (!intakeDone) {
    const firstIncompleteIdx = steps.findIndex((s) => s.step_name !== 'esign' && s.step_status !== 'completed');
    if (firstIncompleteIdx >= 0) steps[firstIncompleteIdx].is_current = true;
  }

  let currentStep = steps.find((s) => s.is_current)?.step_label || null;
  if (intakeDone && !esignCurrent && !esignDone) {
    currentStep = 'Application submitted — Credit verification.';
  } else if (esignDone) {
    currentStep = steps[steps.length - 1]?.step_label || currentStep;
  }

  return {
    steps,
    summary: {
      total: steps.length,
      completed: steps.filter((s) => s.step_status === 'completed').length,
      currentStep,
    },
  };
}

module.exports = {
  presentApplicantJourney,
  INTAKE_COMPLETE_STATUSES,
  ESIGN_DONE_STATUSES,
};
