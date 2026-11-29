/**
 * Filter loans by collection_assigned_to.
 * null = no filter (whole book). [] = no rows. one or many ids = equality / IN.
 */
function collectionAssignSql(column, assignedTo) {
  if (assignedTo == null) return { sql: '', params: [] };
  const ids = (Array.isArray(assignedTo) ? assignedTo : [assignedTo])
    .map((id) => parseInt(id, 10))
    .filter((id) => Number.isFinite(id));
  if (!ids.length) return { sql: ' AND 1 = 0', params: [] };
  if (ids.length === 1) return { sql: ` AND ${column} = ?`, params: ids };
  return { sql: ` AND ${column} IN (${ids.map(() => '?').join(',')})`, params: ids };
}

function canAllocateCollectors(roleCode) {
  return roleCode === 'super_admin' || roleCode === 'org_admin' || roleCode === 'collection_manager';
}

module.exports = { collectionAssignSql, canAllocateCollectors };
