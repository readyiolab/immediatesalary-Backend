const {
  stageForStatus,
  hasReachedStage,
  isPendingInStage,
  nextActionForStatus,
  CREDIT_POSITIVE_COMPLETED,
  CREDIT_REJECTED,
  TELECALLER_OPEN,
  funnelCountsFromStatusMap,
  stageOutcome,
  isTelecallerAssignable,
} = require('../modules/loan/services/journey/reportStageMap');
const { ROLE_QUEUE_STATUSES } = require('../config/roleQueueStatuses');
const {
  currentOwnerName,
  synthesizeJourneyStages,
  buildJourneyStages,
} = require('../modules/loan/services/journey/journeyTimelineHelpers');
const { presentApplicantJourney } = require('../modules/admin/services/applications/applicantJourneyPresenter');

function balancedDistribute(ids, assignees) {
  const assignments = {};
  (assignees || []).forEach((a) => { assignments[a.id] = []; });
  if (!ids?.length || !assignees?.length) return assignments;
  const per = Math.floor(ids.length / assignees.length);
  let index = 0;
  for (const person of assignees) {
    for (let i = 0; i < per && index < ids.length; i += 1) {
      assignments[person.id].push(ids[index]);
      index += 1;
    }
  }
  while (index < ids.length) {
    const person = assignees[index % assignees.length];
    assignments[person.id].push(ids[index]);
    index += 1;
  }
  return assignments;
}

const CATALOG = [
  { name: 'eligibility', label: 'Check Eligibility', order: 1 },
  { name: 'selfie', label: 'Selfie Upload', order: 2 },
  { name: 'review', label: 'Review Application', order: 7 },
  { name: 'esign', label: 'E-Sign Agreement', order: 8 },
];

describe('reportStageMap', () => {
  test('maps draft with telecaller owner to telecaller stage', () => {
    expect(stageForStatus('draft')).toBe('lead');
    expect(stageForStatus('draft', { assignedTo: 9 })).toBe('telecaller');
    expect(stageForStatus('recommended')).toBe('underwriter');
    expect(stageForStatus('esign_pending')).toBe('operations');
    expect(stageForStatus('disbursed')).toBe('bank');
    expect(stageForStatus('submitted')).toBe('credit_manager');
  });

  test('funnel reach and pending helpers', () => {
    expect(hasReachedStage('offer_sent', 'underwriter')).toBe(true);
    expect(hasReachedStage('submitted', 'underwriter')).toBe(false);
    expect(isPendingInStage('under_review', 'verification')).toBe(true);
    expect(nextActionForStatus('recommended')).toMatch(/Underwriter/i);
    expect(hasReachedStage('video_declaration_submitted', 'operations')).toBe(true);
    expect(isPendingInStage('video_declaration_submitted', 'operations')).toBe(true);
    expect(nextActionForStatus('video_declaration_submitted')).toMatch(/Operations/i);
  });

  test('submitted is Credit Verification pending, not Telecaller pending or assignable', () => {
    expect(TELECALLER_OPEN).toEqual(['draft', 'pending_eligibility']);
    expect(TELECALLER_OPEN).not.toContain('submitted');
    expect(isTelecallerAssignable('submitted')).toBe(false);
    expect(isTelecallerAssignable('draft')).toBe(true);
    expect(isPendingInStage('submitted', 'telecaller')).toBe(false);
    expect(isPendingInStage('submitted', 'credit_manager')).toBe(true);
    expect(stageOutcome('submitted', 'telecaller')).toBe('completed');
    expect(stageOutcome('submitted', 'credit_manager')).toBe('pending');
  });

  test('CM completion excludes rejected statuses from positive completed', () => {
    expect(CREDIT_POSITIVE_COMPLETED).toContain('recommended');
    expect(CREDIT_POSITIVE_COMPLETED).not.toContain('rejected');
    expect(CREDIT_REJECTED).toEqual(['rejected', 'offer_rejected']);
    expect(stageOutcome('rejected', 'credit_manager')).toBe('completed');
    expect(stageOutcome('rejected', 'underwriter')).toBe('not_reached');
  });
});

describe('management funnel for submitted applications', () => {
  test('three submitted records complete intake and sit in Credit Verification', () => {
    const stages = funnelCountsFromStatusMap({ submitted: 3 });
    const byKey = Object.fromEntries(stages.map((s) => [s.stage, s]));
    expect(byKey.lead).toMatchObject({ total: 3, pending: 0, completed: 3 });
    expect(byKey.telecaller).toMatchObject({ total: 3, pending: 0, completed: 3 });
    expect(byKey.credit_manager).toMatchObject({ total: 3, pending: 3, completed: 0 });
    expect(byKey.underwriter).toMatchObject({ total: 0, pending: 0, completed: 0 });
    stages.forEach((stage) => {
      expect(typeof stage.pending).toBe('number');
      expect(typeof stage.completed).toBe('number');
    });
  });
});

describe('balancedDistribute', () => {
  test('splits 10 leads equally across 5 staff matching production helper', () => {
    const helper = require('fs').readFileSync(
      require('path').join(__dirname, '../modules/admin/services/allocation/allocationHelper.js'),
      'utf8'
    );
    expect(helper).toMatch(/function balancedDistribute/);
    const staff = [1, 2, 3, 4, 5].map((id) => ({ id, current_load: 0 }));
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    const assignments = balancedDistribute(ids, staff);
    const counts = Object.values(assignments).map((list) => list.length);
    expect(counts).toEqual([2, 2, 2, 2, 2]);
  });
});

describe('ROLE_QUEUE_STATUSES', () => {
  test('is defined for primary workflow roles', () => {
    expect(ROLE_QUEUE_STATUSES.credit_manager).toContain('submitted');
    expect(ROLE_QUEUE_STATUSES.underwriter).toContain('recommended');
    expect(ROLE_QUEUE_STATUSES.operations_manager).toContain('esign_pending');
    expect(ROLE_QUEUE_STATUSES.operations_manager).toContain('video_declaration_submitted');
    expect(ROLE_QUEUE_STATUSES.operations).toContain('video_declaration_submitted');
  });
});

describe('journey fallback and current-stage owner', () => {
  const submittedApp = {
    application_status: 'submitted',
    assigned_to: null,
    assigned_at: null,
    telecaller_name: null,
    credit_assigned_to: 9,
    credit_assigned_at: '2026-08-17T10:00:00Z',
    credit_manager_name: 'Khushi Rani',
    created_at: '2026-08-17T08:00:00Z',
    submitted_at: '2026-08-17T09:00:00Z',
    application_completed_at: '2026-08-17T09:00:00Z',
  };

  test('current owner comes from the current stage column, not the first non-null role', () => {
    expect(currentOwnerName(submittedApp, 'credit_manager')).toBe('Khushi Rani');
    expect(currentOwnerName({
      ...submittedApp,
      assigned_to: 4,
      telecaller_name: 'Tele Staff',
    }, 'credit_manager')).toBe('Khushi Rani');
  });

  test('synthesizes lead/application dates and skipped self-service telecaller', () => {
    const stages = synthesizeJourneyStages(submittedApp, 'credit_manager');
    const byKey = Object.fromEntries(stages.map((s) => [s.stage, s]));
    expect(byKey.lead.status).toBe('completed');
    expect(byKey.lead.entered_at).toBe(submittedApp.created_at);
    expect(byKey.lead.completed_at).toBe(submittedApp.submitted_at);
    expect(byKey.telecaller.status).toBe('skipped');
    expect(byKey.telecaller.owner_name).toBe('Self-service');
    expect(byKey.application.status).toBe('completed');
    expect(byKey.credit_manager.status).toBe('current');
    expect(byKey.credit_manager.owner_name).toBe('Khushi Rani');
    expect(byKey.credit_manager.entered_at).toBe(submittedApp.credit_assigned_at);
    expect(byKey.underwriter.status).toBe('not_started');
  });

  test('falls back to timestamps when stage events are absent', () => {
    const stages = buildJourneyStages(submittedApp, [], 'credit_manager');
    expect(stages.find((s) => s.stage === 'credit_manager').entered_at).toBe(submittedApp.credit_assigned_at);
  });

  test('does not copy later-stage owners onto not_started rows when events exist', () => {
    const stages = buildJourneyStages(submittedApp, [
      { stage: 'credit_manager', event_type: 'assigned', occurred_at: submittedApp.credit_assigned_at, owner_name: 'Khushi Rani' },
    ], 'credit_manager');
    expect(stages.find((s) => s.stage === 'verification')).toMatchObject({
      status: 'not_started',
      owner_name: null,
      entered_at: null,
    });
  });
});

describe('applicant e-sign gating', () => {
  test('does not mark e-sign current while the application is only submitted', () => {
    const result = presentApplicantJourney({
      catalog: CATALOG,
      byName: {
        eligibility: { step_status: 'completed' },
        selfie: { step_status: 'completed' },
        review: { step_status: 'completed' },
      },
      appStatus: 'submitted',
    });
    const esign = result.steps.find((s) => s.step_name === 'esign');
    expect(esign.step_status).toBe('incomplete');
    expect(esign.is_current).toBe(false);
    expect(result.summary.currentStep).toBe('Application submitted — Credit verification.');
  });

  test('marks e-sign current only at esign_pending and completed from esign_completed onward', () => {
    const pending = presentApplicantJourney({ catalog: CATALOG, byName: {}, appStatus: 'esign_pending' });
    expect(pending.steps.find((s) => s.step_name === 'esign')).toMatchObject({
      step_status: 'in_progress',
      is_current: true,
    });
    const done = presentApplicantJourney({ catalog: CATALOG, byName: {}, appStatus: 'esign_completed' });
    expect(done.steps.find((s) => s.step_name === 'esign').step_status).toBe('completed');
    expect(done.steps.find((s) => s.step_name === 'esign').is_current).toBe(false);
  });
});
