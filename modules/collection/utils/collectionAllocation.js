/**
 * Pure bucket assignment. Callers persist collection_assigned_to only.
 * daily_workload_limit is a cap. Agents with the fewest cases so far are picked first (round-robin).
 */
function planBucketAllocation(loans = [], agents = [], buckets = []) {
  const pools = new Map();
  for (const agent of agents) {
    const bucketId = Number(agent.bucket_id);
    if (!pools.has(bucketId)) pools.set(bucketId, []);
    const limit = Math.max(1, parseInt(agent.daily_workload_limit, 10) || 50);
    pools.get(bucketId).push({
      adminId: Number(agent.admin_id),
      limit,
      assigned: 0,
    });
  }

  const updatesByAgent = new Map();
  const skippedByBucket = new Map();
  let unmatched = 0;

  for (const loan of loans) {
    const dpd = Number(loan.dpd);
    const bucket = (buckets || []).find((b) => dpd >= Number(b.min_dpd) && dpd <= Number(b.max_dpd));
    const loanId = loan.loan_application_id;
    if (!bucket) {
      unmatched += 1;
      continue;
    }
    const pool = pools.get(Number(bucket.id)) || [];
    const available = pool.filter((agent) => agent.assigned < agent.limit);
    if (!available.length) {
      const label = bucket.bucket_name || bucket.bucket_code || String(bucket.id);
      skippedByBucket.set(label, (skippedByBucket.get(label) || 0) + 1);
      continue;
    }
    available.sort((a, b) => a.assigned - b.assigned || a.adminId - b.adminId);
    const chosen = available[0];
    chosen.assigned += 1;
    if (!updatesByAgent.has(chosen.adminId)) updatesByAgent.set(chosen.adminId, []);
    updatesByAgent.get(chosen.adminId).push(loanId);
  }

  const covered = new Set((agents || []).map((agent) => Number(agent.bucket_id)));
  const emptyBuckets = (buckets || [])
    .filter((bucket) => !covered.has(Number(bucket.id)))
    .map((bucket) => bucket.bucket_name || bucket.bucket_code || String(bucket.id));

  let assignedCount = 0;
  for (const ids of updatesByAgent.values()) assignedCount += ids.length;

  return {
    updatesByAgent,
    assignedCount,
    unmatched,
    skipped: [...skippedByBucket.entries()].map(([bucket, count]) => ({ bucket, count })),
    emptyBuckets,
  };
}

module.exports = { planBucketAllocation };
