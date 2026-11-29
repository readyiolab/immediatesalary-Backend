/**
 * Built-in staff workflow presets — single source for role cards, seeding, and API metadata.
 * Runtime authority still uses role_code gates in adminLoanService / adminController.
 */

const CRUD_VIEW = { can_view: 1, can_create: 0, can_edit: 0, can_delete: 0 };
const CRUD_EDIT = { can_view: 1, can_create: 1, can_edit: 1, can_delete: 0 };
const CRUD_FULL = { can_view: 1, can_create: 1, can_edit: 1, can_delete: 1 };

function perm(code, access) {
  return { permission_code: code, ...access };
}

function expandCodes(codes, access) {
  return codes.map((code) => perm(code, access));
}

const CASE_CREDIT = [
  'case.overview', 'case.user', 'case.journey', 'case.documents', 'case.digio_kyc',
  'case.verification', 'case.bre', 'case.call_logs', 'case.history', 'case.actions',
];

const CASE_UNDERWRITER = [
  'case.overview', 'case.user', 'case.journey', 'case.documents', 'case.digio_kyc',
  'case.verification', 'case.bre', 'case.call_logs', 'case.history', 'case.breakdown',
  'case.actions',
];

const CASE_OPS = [
  'case.overview', 'case.user', 'case.journey', 'case.documents', 'case.history',
  'case.repayments', 'case.breakdown', 'case.disbursement', 'case.loan_account',
];

/** Ops may view CM evidence tabs; credit writes stay blocked in controllers / CamTab. */
const CASE_OPS_VIEW_EXTRA = [
  'case.digio_kyc', 'case.verification', 'case.bre', 'case.actions',
];

/** Sidebar items these roles already see. View on keeps the menu after Role Management drives it. */
const MENU_CREDIT_VIEW = ['risk.bre', 'risk.credit_policy'];
const MENU_UNDERWRITER_VIEW = [
  'reports.credit_manager', 'reports.telecaller', 'reports.underwriter', 'reports.operations',
  'reports.funnel', 'reports.collection', 'approval.settlements',
  'collections.dashboard', 'collections.overdue', 'collections.ptp',
];
const MENU_OPS_VIEW = [
  'reports.collection', 'collections.dashboard', 'collections.overdue', 'collections.ptp',
];
const MENU_OPS_MANAGER_VIEW = [
  'reports.credit_manager', 'reports.telecaller', 'reports.underwriter', 'reports.operations',
  'reports.funnel', 'reports.analytics', 'reports.portfolio', 'reports.cibil', 'reports.collection',
  'approval.online_payment', 'approval.settlements', 'approval.reconciliation',
  'collections.dashboard', 'collections.overdue', 'collections.ptp',
  'risk.credit_policy',
];
const MENU_COLLECTION_VIEW = [
  'reports.collection', 'approval.settlements',
  'collections.dashboard', 'collections.overdue', 'collections.ptp',
  'collections.punch', 'collections.approve', 'collections.targets',
  'collections.risk',
];
const MENU_COLLECTION_EXEC_VIEW = [
  'reports.collection',
  'collections.dashboard', 'collections.overdue', 'collections.ptp',
  'collections.punch', 'collections.risk',
];

const WORKFLOW_ROLE_PRESETS = {
  super_admin: {
    role_code: 'super_admin',
    display_name: 'Super Admin',
    stage: 'system',
    sort_order: 99,
    primary_flow: false,
    summary: 'Full system access — all stages and staff management.',
    receives: 'All applications and admin settings',
    can_do: ['Manage users and roles', 'Override incomplete checklist', 'Act at any loan stage'],
    cannot_do: [],
    next_handoff: null,
    permissions: 'ALL_FULL',
  },

  telecaller: {
    role_code: 'telecaller',
    display_name: 'Telecaller',
    stage: 'intake',
    sort_order: 10,
    primary_flow: false,
    summary: 'Application intake and quality check before credit review.',
    receives: 'Draft and newly submitted applications',
    can_do: [
      'Open fresh leads',
      'Complete intake details',
      'Move cases into eligibility check',
      'View disbursed loans and download documents',
    ],
    cannot_do: ['Recommend or approve', 'Send offers', 'Verify video or disburse', 'Open Digitap KYC from the case page (fill-stage only)'],
    next_handoff: 'Credit Manager',
    // Runtime: application fill — telecaller, Super Admin, Org Admin, Admin (canFillApplication).
    // DigiO initiate / PAN / bank for telecaller is fill-stage only (draft / pending_eligibility)
    // on locked or assigned applications. Do not grant case.digio_kyc.
    permissions: [
      ...expandCodes(['leads.fresh', 'leads.drafts', 'leads.all', 'leads.assigned', 'leads.repeat'], CRUD_EDIT),
      ...expandCodes(['case.overview', 'case.user', 'case.journey', 'case.documents', 'case.call_logs', 'case.actions'], CRUD_EDIT),
      perm('system.change_password', CRUD_VIEW),
    ],
    status_access: [
      { status_code: 'draft', can_view: 1, can_update: 1 },
      { status_code: 'submitted', can_view: 1, can_update: 1 },
      { status_code: 'pending_eligibility', can_view: 1, can_update: 1 },
      { status_code: 'pending_pd', can_view: 1, can_update: 1 },
      { status_code: 'rejected', can_view: 1, can_update: 1 },
      { status_code: 'disbursed', can_view: 1, can_update: 0 },
    ],
  },

  credit_manager: {
    role_code: 'credit_manager',
    display_name: 'Credit Manager',
    stage: 'credit',
    sort_order: 20,
    primary_flow: true,
    summary: 'Verify KYC, documents, and BRE — then recommend or reject. Cannot approve or disburse.',
    receives: 'Drafts plus own cases through disbursal (view-only after Recommended)',
    can_do: [
      'Verify PAN, eKYC, bank, selfie, and documents',
      'Run / review BRE and credit checks',
      'Recommend or reject applications (including drafts)',
      'Browse all draft applications',
    ],
    cannot_do: ['Approve limits', 'Send offers', 'Verify video / e-sign / mandate', 'Disburse', 'Download MIS', 'Fill customer application'],
    next_handoff: 'Underwriter',
    // Runtime: sees credit_assigned_to leads (including documents), plus all drafts.
    // Reference mobiles stay visible for verification. DigiO tab is allowed on assigned cases.
    permissions: [
      ...expandCodes(['leads.fresh', 'leads.all', 'leads.repeat', 'leads.blacklist'], CRUD_EDIT),
      ...expandCodes(['sanction.under_review', 'sanction.recommended', 'sanction.rejected'], CRUD_EDIT),
      ...expandCodes(CASE_CREDIT, CRUD_EDIT),
      perm('case.breakdown', CRUD_VIEW),
      perm('system.change_password', CRUD_VIEW),
      perm('system.export_pdf', CRUD_VIEW),
      perm('risk.uw_rules', CRUD_EDIT),
      ...expandCodes(MENU_CREDIT_VIEW, CRUD_VIEW),
    ],
    status_access: [
      { status_code: 'draft', can_view: 1, can_update: 0 },
      { status_code: 'submitted', can_view: 1, can_update: 1 },
      { status_code: 'under_review', can_view: 1, can_update: 1 },
      { status_code: 'pending_eligibility', can_view: 1, can_update: 1 },
      { status_code: 'pending_pd', can_view: 1, can_update: 1 },
      { status_code: 'returned_to_credit_manager', can_view: 1, can_update: 1 },
      { status_code: 'recommended', can_view: 1, can_update: 1 },
      { status_code: 'rejected', can_view: 1, can_update: 1 },
      { status_code: 'approved', can_view: 1, can_update: 0 },
      { status_code: 'offer_sent', can_view: 1, can_update: 0 },
      { status_code: 'offer_accepted', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_pending', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_submitted', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_rejected', can_view: 1, can_update: 0 },
      { status_code: 'esign_pending', can_view: 1, can_update: 0 },
      { status_code: 'esign_completed', can_view: 1, can_update: 0 },
      { status_code: 'mandate_pending', can_view: 1, can_update: 0 },
      { status_code: 'payment_pending', can_view: 1, can_update: 0 },
      { status_code: 'disbursed', can_view: 1, can_update: 0 },
    ],
  },

  underwriter: {
    role_code: 'underwriter',
    display_name: 'Underwriter / Approver',
    stage: 'underwriting',
    sort_order: 30,
    primary_flow: true,
    summary: 'Works the credit case — fill CAM, recommend, then approve, reject, or send the offer.',
    receives: 'Credit cases through recommended, approved, and offer sent',
    can_do: [
      'Fill and save CAM on an open credit case',
      'Recommend, mark personal discussion, or reject',
      'Approve or reject after the case is recommended',
      'Confirm amount / tenure / rate on CAM and send offer',
      'Browse all applications including collection (view)',
      'Open management reports',
      'Punch disbursal UTR on ready cases / disbursal sheet',
      'Export disbursal sheet for bank',
    ],
    cannot_do: ['Verify video / e-sign / mandate'],
    next_handoff: 'Customer (accept offer) → Operations Manager',
    permissions: [
      ...expandCodes(['leads.fresh', 'leads.drafts', 'leads.all', 'leads.repeat'], CRUD_EDIT),
      ...expandCodes(['sanction.under_review', 'sanction.recommended', 'sanction.approved', 'sanction.rejected'], CRUD_EDIT),
      ...expandCodes(CASE_UNDERWRITER, CRUD_EDIT),
      ...expandCodes(
        [
          'case.repayments',
          'case.loan_account',
          'payment.payout',
          'payment.repayments',
          'payment.video',
        ],
        CRUD_VIEW
      ),
      ...expandCodes(['case.disbursement', 'payment.disbursal_sheet'], CRUD_EDIT),
      perm('system.change_password', CRUD_VIEW),
      perm('system.export_pdf', CRUD_VIEW),
      perm('system.unmask_pii', CRUD_VIEW),
      perm('admin.reports', CRUD_VIEW),
      perm('risk.uw_rules', CRUD_VIEW),
      perm('risk.uw_rules_approve', CRUD_EDIT),
      ...expandCodes(MENU_UNDERWRITER_VIEW, CRUD_VIEW),
    ],
    status_access: [
      { status_code: 'draft', can_view: 1, can_update: 1 },
      { status_code: 'submitted', can_view: 1, can_update: 1 },
      { status_code: 'under_review', can_view: 1, can_update: 1 },
      { status_code: 'pending_eligibility', can_view: 1, can_update: 1 },
      { status_code: 'pending_pd', can_view: 1, can_update: 1 },
      { status_code: 'returned_to_credit_manager', can_view: 1, can_update: 1 },
      { status_code: 'recommended', can_view: 1, can_update: 1 },
      { status_code: 'approved', can_view: 1, can_update: 1 },
      { status_code: 'rejected', can_view: 1, can_update: 1 },
      { status_code: 'offer_sent', can_view: 1, can_update: 1 },
      { status_code: 'offer_accepted', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_pending', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_submitted', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_rejected', can_view: 1, can_update: 0 },
      { status_code: 'esign_pending', can_view: 1, can_update: 0 },
      { status_code: 'esign_completed', can_view: 1, can_update: 0 },
      { status_code: 'mandate_pending', can_view: 1, can_update: 0 },
      { status_code: 'payment_pending', can_view: 1, can_update: 0 },
      { status_code: 'disbursed', can_view: 1, can_update: 0 },
      { status_code: 'defaulted', can_view: 1, can_update: 0 },
      { status_code: 'closed', can_view: 1, can_update: 0 },
      { status_code: 'settled', can_view: 1, can_update: 0 },
    ],
  },

  operations: {
    role_code: 'operations',
    display_name: 'Operations (legacy)',
    stage: 'operations',
    sort_order: 40,
    primary_flow: false,
    selectable: false,
    summary: 'Legacy role — use Operations Manager for new staff. Existing accounts keep working.',
    receives: 'Offer-accepted through payment-pending cases',
    can_do: [
      'Verify or reject video declarations',
      'Track e-sign and mandate / eNACH',
      'Queue disbursal sheet and complete payout',
    ],
    cannot_do: ['Recommend credit', 'Approve / send offer'],
    next_handoff: null,
    permissions: [
      ...expandCodes(['leads.all'], CRUD_VIEW),
      ...expandCodes(['sanction.approved'], CRUD_VIEW),
      ...expandCodes(['payment.payout', 'payment.disbursal_sheet', 'payment.video', 'payment.repayments'], CRUD_EDIT),
      ...expandCodes(CASE_OPS, CRUD_EDIT),
      ...expandCodes(CASE_OPS_VIEW_EXTRA, CRUD_VIEW),
      perm('system.change_password', CRUD_VIEW),
      perm('system.export_pdf', CRUD_VIEW),
      perm('system.bucket_access', CRUD_VIEW),
      ...expandCodes(MENU_OPS_VIEW, CRUD_VIEW),
    ],
    status_access: [
      { status_code: 'approved', can_view: 1, can_update: 0 },
      { status_code: 'offer_sent', can_view: 1, can_update: 0 },
      { status_code: 'offer_accepted', can_view: 1, can_update: 1 },
      { status_code: 'rejected', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_pending', can_view: 1, can_update: 1 },
      { status_code: 'video_declaration_submitted', can_view: 1, can_update: 1 },
      { status_code: 'video_declaration_rejected', can_view: 1, can_update: 1 },
      { status_code: 'esign_pending', can_view: 1, can_update: 1 },
      { status_code: 'esign_completed', can_view: 1, can_update: 1 },
      { status_code: 'mandate_pending', can_view: 1, can_update: 1 },
      { status_code: 'payment_pending', can_view: 1, can_update: 1 },
      { status_code: 'disbursed', can_view: 1, can_update: 1 },
      { status_code: 'defaulted', can_view: 1, can_update: 0 },
      { status_code: 'closed', can_view: 1, can_update: 0 },
      { status_code: 'settled', can_view: 1, can_update: 0 },
    ],
  },

  operations_manager: {
    role_code: 'operations_manager',
    display_name: 'Operations Manager',
    stage: 'operations',
    sort_order: 40,
    primary_flow: true,
    selectable: true,
    summary: 'After customer accepts — verify video, track e-sign & mandate, then disburse.',
    receives: 'Offer-accepted through payment-pending cases',
    can_do: [
      'Verify or reject video declarations',
      'Track e-sign and mandate / eNACH',
      'Queue disbursal sheet and export / complete payout',
      'Oversee repayments where allowed',
    ],
    cannot_do: ['Recommend credit', 'Approve / send offer'],
    next_handoff: null,
    permissions: [
      ...expandCodes(['leads.all'], CRUD_VIEW),
      ...expandCodes(['sanction.approved'], CRUD_VIEW),
      ...expandCodes(['payment.payout', 'payment.disbursal_sheet', 'payment.video', 'payment.repayments'], CRUD_EDIT),
      ...expandCodes(CASE_OPS, CRUD_EDIT),
      ...expandCodes(CASE_OPS_VIEW_EXTRA, CRUD_VIEW),
      perm('system.change_password', CRUD_VIEW),
      perm('system.export_pdf', CRUD_VIEW),
      perm('system.bucket_access', CRUD_VIEW),
      perm('system.unmask_pii', CRUD_VIEW),
      perm('admin.reports', CRUD_VIEW),
      ...expandCodes(MENU_OPS_MANAGER_VIEW, CRUD_VIEW),
    ],
    status_access: [
      { status_code: 'approved', can_view: 1, can_update: 0 },
      { status_code: 'offer_sent', can_view: 1, can_update: 0 },
      { status_code: 'offer_accepted', can_view: 1, can_update: 1 },
      { status_code: 'rejected', can_view: 1, can_update: 0 },
      { status_code: 'video_declaration_pending', can_view: 1, can_update: 1 },
      { status_code: 'video_declaration_submitted', can_view: 1, can_update: 1 },
      { status_code: 'video_declaration_rejected', can_view: 1, can_update: 1 },
      { status_code: 'esign_pending', can_view: 1, can_update: 1 },
      { status_code: 'esign_completed', can_view: 1, can_update: 1 },
      { status_code: 'mandate_pending', can_view: 1, can_update: 1 },
      { status_code: 'payment_pending', can_view: 1, can_update: 1 },
      { status_code: 'disbursed', can_view: 1, can_update: 1 },
      { status_code: 'defaulted', can_view: 1, can_update: 0 },
      { status_code: 'closed', can_view: 1, can_update: 0 },
      { status_code: 'settled', can_view: 1, can_update: 0 },
    ],
  },

  collection_manager: {
    role_code: 'collection_manager',
    display_name: 'Collection Manager',
    stage: 'collection',
    sort_order: 50,
    primary_flow: false,
    summary: 'Post-disbursement collections and repayment follow-up.',
    receives: 'Disbursed loans',
    can_do: [
      'View disbursed accounts',
      'Track repayments and collections',
      'View KYC, video declaration, and sanction letter on the case',
      'Manage eNACH mandates, presentments, and Auto-Debit Center',
    ],
    cannot_do: ['Recommend, approve, or send offers', 'Disburse new loans'],
    next_handoff: null,
    permissions: [
      ...expandCodes(['leads.all'], CRUD_VIEW),
      ...expandCodes(['payment.repayments'], CRUD_EDIT),
      ...expandCodes(
        ['payment.enach', 'payment.enach_present', 'payment.enach_settings'],
        CRUD_EDIT
      ),
      ...expandCodes(['case.overview', 'case.user', 'case.repayments', 'case.loan_account', 'case.history'], CRUD_EDIT),
      ...expandCodes(['case.digio_kyc', 'case.verification', 'case.documents'], CRUD_VIEW),
      perm('system.change_password', CRUD_VIEW),
      ...expandCodes(MENU_COLLECTION_VIEW, CRUD_EDIT),
      ...expandCodes(['collections.approve', 'collections.targets'], CRUD_EDIT),
    ],
    status_access: [
      { status_code: 'disbursed', can_view: 1, can_update: 1 },
      { status_code: 'closed', can_view: 1, can_update: 0 },
      { status_code: 'defaulted', can_view: 1, can_update: 1 },
      { status_code: 'settled', can_view: 1, can_update: 1 },
    ],
  },

  collection_executive: {
    role_code: 'collection_executive',
    display_name: 'Collection Executive',
    stage: 'collection',
    sort_order: 51,
    primary_flow: false,
    summary: 'Works today’s collection queue for one collection manager.',
    receives: 'Overdue loans assigned by a collection manager',
    can_do: [
      'Log a call, promise, follow-up, or visit',
      'Record a payment that waits for approval',
      'See only loans assigned to them',
      'Manage eNACH mandates, presentments, and Auto-Debit Center',
    ],
    cannot_do: [
      'Assign buckets or other executives',
      'Approve payments',
      'Recommend, approve, or disburse loans',
    ],
    next_handoff: null,
    permissions: [
      ...expandCodes(['leads.all'], CRUD_VIEW),
      ...expandCodes(['payment.repayments'], CRUD_VIEW),
      ...expandCodes(
        ['payment.enach', 'payment.enach_present', 'payment.enach_settings'],
        CRUD_EDIT
      ),
      ...expandCodes(['case.overview', 'case.user', 'case.repayments', 'case.loan_account', 'case.history'], CRUD_VIEW),
      ...expandCodes(MENU_COLLECTION_EXEC_VIEW, CRUD_VIEW),
      ...expandCodes(['collections.punch'], CRUD_EDIT),
      perm('system.change_password', CRUD_VIEW),
    ],
    status_access: [
      { status_code: 'disbursed', can_view: 1, can_update: 0 },
      { status_code: 'closed', can_view: 1, can_update: 0 },
      { status_code: 'defaulted', can_view: 1, can_update: 0 },
      { status_code: 'settled', can_view: 1, can_update: 0 },
    ],
  },

  org_admin: {
    role_code: 'org_admin',
    display_name: 'Admin',
    stage: 'system',
    sort_order: 98,
    primary_flow: false,
    summary: 'Works like Super Admin. Can manage roles except Super Admin; staff users are view-only.',
    receives: 'All applications and admin settings',
    can_do: [
      'Open every screen Super Admin can open',
      'Act at any loan stage',
      'Create, edit, or delete roles (except Super Admin)',
    ],
    cannot_do: [
      'Create, edit, or delete staff users',
      'Edit or delete the Super Admin role',
      'Create another Super Admin role',
      'Change status types',
    ],
    next_handoff: null,
    permissions: 'ALL_FULL',
    /** Locks staff-user matrix to view-only; role CRUD is allowed (Super Admin role locked in routes). */
    lock_role_management: true,
    status_access: [],
  },
};

const { getAllPermissionCodes } = require('./permissionCatalog');

function resolvePermissions(preset) {
  let rows;
  if (preset.permissions === 'ALL_FULL') {
    rows = getAllPermissionCodes().map((code) => perm(code, CRUD_FULL));
  } else if (typeof preset.permissions === 'string' && preset.permissions.startsWith('COPY:')) {
    const sourceCode = preset.permissions.slice(5);
    const source = WORKFLOW_ROLE_PRESETS[sourceCode];
    const base = resolvePermissions(source);
    rows = [...base, ...(preset.extra_permissions || [])];
  } else {
    rows = [...(preset.permissions || []), ...(preset.extra_permissions || [])];
  }
  if (preset.lock_role_management) {
    rows = rows.map((row) => {
      // Staff users stay Super Admin–only; roles may be managed by org_admin (API still blocks Super Admin role).
      if (row.permission_code === 'admin.users') {
        return perm(row.permission_code, CRUD_VIEW);
      }
      return row;
    });
  }
  return rows;
}

function resolveStatusAccess(preset) {
  if (typeof preset.status_access === 'string' && preset.status_access.startsWith('COPY:')) {
    const sourceCode = preset.status_access.slice(5);
    return resolveStatusAccess(WORKFLOW_ROLE_PRESETS[sourceCode]);
  }
  return preset.status_access || [];
}

function getWorkflowPreset(roleCode) {
  return WORKFLOW_ROLE_PRESETS[roleCode] || null;
}

function getAllWorkflowPresets() {
  return Object.values(WORKFLOW_ROLE_PRESETS).sort((a, b) => a.sort_order - b.sort_order);
}

function getWorkflowMetadata(roleCode) {
  const preset = getWorkflowPreset(roleCode);
  if (!preset) {
    return {
      role_code: roleCode,
      stage: 'custom',
      primary_flow: false,
      selectable: true,
      summary: 'Custom role — configure module access and loan stages in Role Management.',
      receives: null,
      can_do: [],
      cannot_do: [],
      next_handoff: null,
      is_builtin: false,
    };
  }
  return {
    role_code: preset.role_code,
    display_name: preset.display_name,
    stage: preset.stage,
    sort_order: preset.sort_order,
    primary_flow: !!preset.primary_flow,
    selectable: preset.selectable !== false,
    summary: preset.summary,
    receives: preset.receives,
    can_do: preset.can_do,
    cannot_do: preset.cannot_do,
    next_handoff: preset.next_handoff,
    is_builtin: true,
  };
}

function getSeedPayloadForRole(roleCode) {
  const preset = getWorkflowPreset(roleCode);
  if (!preset) return null;
  return {
    role_code: roleCode,
    display_name: preset.display_name,
    permissions: resolvePermissions(preset),
    status_access: resolveStatusAccess(preset),
  };
}

module.exports = {
  WORKFLOW_ROLE_PRESETS,
  getWorkflowPreset,
  getAllWorkflowPresets,
  getWorkflowMetadata,
  getSeedPayloadForRole,
  resolvePermissions,
  resolveStatusAccess,
};
