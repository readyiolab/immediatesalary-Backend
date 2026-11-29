const fs = require('fs');
const path = require('path');
const { resolveBucketFromFlags, BUCKET_CODES } = require('../modules/admin/services/allocation/creditBucketClassifier');
const { APPLICATION_STATUS } = require('../config/constants');
const { balancedDistribute, leastLoadedDistribute } = require('../modules/admin/services/allocation/allocationHelper');

describe('creditBucketClassifier', () => {
  test('resolveBucketFromFlags maps status and repeat flag', () => {
    expect(resolveBucketFromFlags('submitted', false)).toBe('fresh');
    expect(resolveBucketFromFlags('submitted', true)).toBe('repeat');
    expect(resolveBucketFromFlags(APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER, false)).toBe('sanctional');
    expect(resolveBucketFromFlags(APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER, true)).toBe('sanctional');
  });

  test('bucket codes are fresh repeat sanctional', () => {
    expect(BUCKET_CODES).toEqual(['fresh', 'repeat', 'sanctional']);
  });
});

describe('balancedDistribute per bucket', () => {
  test('distributes evenly within a bucket pool', () => {
    const staff = [{ id: 1 }, { id: 2 }];
    const ids = [10, 11, 12, 13, 14];
    const map = balancedDistribute(ids, staff);
    expect(map[1].length + map[2].length).toBe(5);
    expect(Math.abs(map[1].length - map[2].length)).toBeLessThanOrEqual(1);
  });
});

describe('leastLoadedDistribute', () => {
  test('fills the lighter queue first, then alternates', () => {
    const staff = [{ id: 1, current_load: 20 }, { id: 2, current_load: 17 }];
    const map = leastLoadedDistribute([10, 11, 12, 13, 14], staff);
    expect(map[2]).toEqual([10, 11, 12, 14]);
    expect(map[1]).toEqual([13]);
  });

  test('ties break on lower admin id', () => {
    const staff = [{ id: 7, current_load: 0 }, { id: 3, current_load: 0 }];
    const map = leastLoadedDistribute([1, 2, 3], staff);
    expect(map[3]).toEqual([1, 3]);
    expect(map[7]).toEqual([2]);
  });
});

describe('activeCreditManagersByBucket load', () => {
  test('uses eligible active CMs respecting bucket toggles', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/admin/services/allocation/allocationHelper.js'),
      'utf8'
    );
    const fnStart = src.indexOf('async function activeCreditManagersByBucket');
    const fnBody = src.slice(fnStart, src.indexOf('async function recordAssignmentsBatch', fnStart));
    expect(fnBody).toMatch(/CREDIT_MANAGER_BUCKETS/);
    expect(fnBody).toMatch(/GROUP BY la\.credit_assigned_to/);
  });

  test('orders by per-bucket load not global open caseload', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/admin/services/allocation/allocationHelper.js'),
      'utf8'
    );
    const fnStart = src.indexOf('async function activeCreditManagersByBucket');
    expect(fnStart).toBeGreaterThanOrEqual(0);
    const fnBody = src.slice(fnStart, src.indexOf('async function recordAssignmentsBatch', fnStart));
    expect(fnBody).toMatch(/COALESCE\(la\.credit_bucket,\s*'fresh'\)\s*=\s*\?/);
    expect(fnBody).toMatch(/\[bucketCode,\s*\.\.\.openStatuses\]/);
  });
});
