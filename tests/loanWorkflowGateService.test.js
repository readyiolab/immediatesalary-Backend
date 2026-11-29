const {
  isDraftStatus,
  assertApplicationSubmitted,
  assertCanSendOffer,
  assertCanApprove,
  assertCanSubmitToUnderwriter,
  assertValidTransitionFromDraft,
  getWorkflowActionState,
} = require('../modules/admin/services/workflow/loanWorkflowGateService');

describe('loanWorkflowGateService', () => {
  describe('isDraftStatus', () => {
    test('identifies draft status from string or object', () => {
      expect(isDraftStatus('draft')).toBe(true);
      expect(isDraftStatus('DRAFT')).toBe(true);
      expect(isDraftStatus({ application_status: 'draft' })).toBe(true);
      expect(isDraftStatus('submitted')).toBe(false);
      expect(isDraftStatus({ application_status: 'under_review' })).toBe(false);
    });
  });

  describe('assertApplicationSubmitted', () => {
    test('throws when application is in draft status', () => {
      expect(() =>
        assertApplicationSubmitted({ application_status: 'draft' }, 'process application')
      ).toThrow(/Application is in draft status/i);
    });

    test('does not throw when application is submitted or post-submission', () => {
      expect(() =>
        assertApplicationSubmitted({ application_status: 'submitted' })
      ).not.toThrow();
      expect(() =>
        assertApplicationSubmitted({ application_status: 'under_review' })
      ).not.toThrow();
      expect(() =>
        assertApplicationSubmitted({ application_status: 'approved' })
      ).not.toThrow();
    });
  });

  describe('assertCanSendOffer', () => {
    test('blocks sending offer on draft application regardless of role', () => {
      expect(() =>
        assertCanSendOffer({ application_status: 'draft' }, 'credit_manager')
      ).toThrow(/Cannot send offer to customer: Application is in draft status/i);

      expect(() =>
        assertCanSendOffer({ application_status: 'draft' }, 'admin')
      ).toThrow(/Cannot send offer to customer: Application is in draft status/i);

      expect(() =>
        assertCanSendOffer({ application_status: 'draft' }, 'super_admin')
      ).toThrow(/Cannot send offer to customer: Application is in draft status/i);
    });

    test('blocks sending offer on submitted but unrecommended/unapproved applications', () => {
      expect(() =>
        assertCanSendOffer({ application_status: 'submitted' })
      ).toThrow(/Application status is 'submitted'/i);

      expect(() =>
        assertCanSendOffer({ application_status: 'under_review' })
      ).toThrow(/Application status is 'under_review'/i);
    });

    test('permits sending offer on recommended/approved/offer_sent applications', () => {
      expect(() =>
        assertCanSendOffer({ application_status: 'approved' })
      ).not.toThrow();

      expect(() =>
        assertCanSendOffer({ application_status: 'recommended' })
      ).not.toThrow();

      expect(() =>
        assertCanSendOffer({ application_status: 'offer_sent' })
      ).not.toThrow();
    });
  });

  describe('assertCanApprove', () => {
    test('blocks approval on draft application', () => {
      expect(() =>
        assertCanApprove({ application_status: 'draft' }, 'underwriter')
      ).toThrow(/Cannot approve application: Application is in draft status/i);
    });

    test('blocks approval on submitted application before recommendation', () => {
      expect(() =>
        assertCanApprove({ application_status: 'submitted' })
      ).toThrow(/Application must be recommended by Credit Manager before approval/i);
    });

    test('permits approval on recommended application', () => {
      expect(() =>
        assertCanApprove({ application_status: 'recommended' })
      ).not.toThrow();
    });
  });

  describe('assertCanSubmitToUnderwriter', () => {
    test('blocks submit to underwriter on draft application', () => {
      expect(() =>
        assertCanSubmitToUnderwriter({ application_status: 'draft' }, 'credit_manager')
      ).toThrow(/Cannot submit CAM to Underwriter: Application is in draft status/i);
    });

    test('permits submit to underwriter on submitted application', () => {
      expect(() =>
        assertCanSubmitToUnderwriter({ application_status: 'submitted' }, 'credit_manager')
      ).not.toThrow();
    });
  });

  describe('assertValidTransitionFromDraft', () => {
    test('blocks transitioning draft to submitted or processing states by staff', () => {
      expect(() =>
        assertValidTransitionFromDraft('submitted', 'credit_manager')
      ).toThrow(/Cannot move application from 'draft' to 'submitted'/i);

      expect(() =>
        assertValidTransitionFromDraft('under_review', 'admin')
      ).toThrow(/Cannot move application from 'draft' to 'under_review'/i);

      expect(() =>
        assertValidTransitionFromDraft('approved', 'super_admin')
      ).toThrow(/Cannot move application from 'draft' to 'approved'/i);

      expect(() =>
        assertValidTransitionFromDraft('offer_sent', 'underwriter')
      ).toThrow(/Cannot move application from 'draft' to 'offer_sent'/i);
    });

    test('permits rejection or cancellation of draft', () => {
      expect(() => assertValidTransitionFromDraft('rejected')).not.toThrow();
      expect(() => assertValidTransitionFromDraft('cancelled')).not.toThrow();
    });
  });

  describe('getWorkflowActionState', () => {
    test('returns false for all processing and offer actions on draft', () => {
      const state = getWorkflowActionState({ application_status: 'draft' });
      expect(state.isDraft).toBe(true);
      expect(state.canProcess).toBe(false);
      expect(state.canSendOffer).toBe(false);
      expect(state.canApprove).toBe(false);
      expect(state.canSubmitToUnderwriter).toBe(false);
    });

    test('returns appropriate permissions for approved application', () => {
      const state = getWorkflowActionState({ application_status: 'approved' });
      expect(state.isDraft).toBe(false);
      expect(state.canProcess).toBe(true);
      expect(state.canSendOffer).toBe(true);
      expect(state.canApprove).toBe(true);
    });
  });
});
