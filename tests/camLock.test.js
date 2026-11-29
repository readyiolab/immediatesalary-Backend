const {
  getCamLockState,
  assertCamWritable,
  assertStatusIn,
  SUBMIT_FROM_STATUSES,
  RETURN_FROM_STATUSES,
} = require('../modules/admin/services/cam/camLock');

describe('camLock', () => {
  test('CM can edit before UW submit and after return', () => {
    expect(getCamLockState('under_review', 'credit_manager').locked).toBe(false);
    expect(getCamLockState('returned_to_credit_manager', 'credit_manager').canEdit).toBe(true);
  });

  test('Underwriter and Approver can edit an open CAM', () => {
    expect(getCamLockState('under_review', 'underwriter').locked).toBe(false);
    expect(getCamLockState('under_review', 'underwriter').canEdit).toBe(true);
    expect(getCamLockState('under_review', 'approver').canEdit).toBe(true);
    expect(assertCamWritable({ application_status: 'under_review' }, 'underwriter', {}).override).toBe(false);
    expect(assertCamWritable({ application_status: 'pending_pd' }, 'approver', {}).locked).toBe(false);
  });

  test('Underwriter and Approver cannot save a recommended CAM without override', () => {
    expect(() =>
      assertCamWritable({ application_status: 'recommended' }, 'underwriter', {})
    ).toThrow(/locked after submission/i);
    expect(() =>
      assertCamWritable({ application_status: 'recommended' }, 'approver', {})
    ).toThrow(/locked after submission/i);
  });

  test('CAM is locked after submit and after customer confirmation', () => {
    const submitted = getCamLockState('recommended', 'credit_manager');
    expect(submitted.locked).toBe(true);
    expect(submitted.lockKind).toBe('submitted');

    const confirmed = getCamLockState('offer_accepted', 'credit_manager');
    expect(confirmed.locked).toBe(true);
    expect(confirmed.lockKind).toBe('customer_confirmed');
    expect(confirmed.canOverride).toBe(false);
  });

  test('Super Admin override requires a remark', () => {
    expect(() =>
      assertCamWritable({ application_status: 'recommended' }, 'super_admin', {})
    ).toThrow(/override requires a remark/i);

    const ok = assertCamWritable(
      { application_status: 'offer_accepted' },
      'super_admin',
      { overrideRemark: 'Corrected sanctioned amount' }
    );
    expect(ok.override).toBe(true);
  });

  test('normal roles cannot save locked CAM', () => {
    expect(() =>
      assertCamWritable({ application_status: 'recommended' }, 'credit_manager', {})
    ).toThrow(/locked after submission/i);
  });

  test('offer_sent and offer_rejected can be returned to Credit Manager', () => {
    expect(RETURN_FROM_STATUSES.has('offer_sent')).toBe(true);
    expect(RETURN_FROM_STATUSES.has('offer_rejected')).toBe(true);
    expect(RETURN_FROM_STATUSES.has('recommended')).toBe(true);
    expect(RETURN_FROM_STATUSES.has('approved')).toBe(true);
    expect(() =>
      assertStatusIn({ application_status: 'offer_sent' }, RETURN_FROM_STATUSES, 'return CAM to Credit Manager')
    ).not.toThrow();
    expect(() =>
      assertStatusIn({ application_status: 'offer_rejected' }, RETURN_FROM_STATUSES, 'return CAM to Credit Manager')
    ).not.toThrow();
  });

  test('draft status is locked against CAM editing and cannot be submitted to UW', () => {
    const draftLock = getCamLockState('draft', 'credit_manager');
    expect(draftLock.locked).toBe(true);
    expect(draftLock.canEdit).toBe(false);
    expect(draftLock.lockKind).toBe('draft');

    expect(() =>
      assertCamWritable({ application_status: 'draft' }, 'credit_manager', {})
    ).toThrow(/Application is in draft status/i);

    expect(() =>
      assertCamWritable({ application_status: 'draft' }, 'super_admin', { overrideRemark: 'Testing' })
    ).toThrow(/Application is in draft status/i);

    expect(() =>
      assertStatusIn({ application_status: 'draft' }, SUBMIT_FROM_STATUSES, 'submit CAM to Underwriter')
    ).toThrow(/Cannot submit CAM/);
  });
});
