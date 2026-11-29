function canReadStaffDirectory(roleCode) {
  return roleCode === 'super_admin' || roleCode === 'org_admin';
}

function canMutateStaffDirectory(roleCode) {
  return roleCode === 'super_admin';
}

module.exports = { canReadStaffDirectory, canMutateStaffDirectory };
