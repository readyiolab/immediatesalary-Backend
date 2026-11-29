jest.mock('../config/database', () => ({
  queryAll: jest.fn(),
  query: jest.fn(),
}));

const db = require('../config/database');
const { searchEvents } = require('../modules/admin/services/auth/staffAuditQuery');

describe('staff audit event search', () => {
  beforeEach(() => {
    db.queryAll.mockResolvedValue([{ id: 21 }]);
    db.query.mockResolvedValue({ total: 26 });
  });

  test('uses bounded server-side pages and returns total metadata', async () => {
    const result = await searchEvents({ page: '2', limit: '10', sort: 'oldest' });

    expect(db.queryAll).toHaveBeenCalledWith(
      expect.stringContaining('ORDER BY e.created_at ASC, e.id ASC\n       LIMIT 10 OFFSET 10'),
      []
    );
    expect(result).toEqual({
      events: [{ id: 21 }],
      pagination: { page: 2, limit: 10, total: 26, totalPages: 3 },
    });
  });

  test('keeps date and numeric admin filters parameterized and index-friendly', async () => {
    await searchEvents({
      from: '2026-10-01',
      to: '2026-10-21',
      search: '123',
      ip: '192.0.2.1',
    });

    const [sql, params] = db.queryAll.mock.calls[0];
    expect(sql).toContain('e.created_at >= ?');
    expect(sql).toContain('e.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
    expect(sql).toContain('e.admin_id = ?');
    expect(sql).not.toContain('CAST(e.admin_id AS CHAR)');
    expect(params).toEqual([
      '2026-10-01',
      '2026-10-21',
      '192.0.2.1',
      '%123%',
      '%123%',
      123,
    ]);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('SELECT COUNT(*) AS total'),
      params
    );
  });

  test('caps page size and normalizes invalid pagination values', async () => {
    const result = await searchEvents({ page: '-1', limit: '500' });

    expect(db.queryAll).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT 100 OFFSET 0'),
      []
    );
    expect(result.pagination).toEqual({ page: 1, limit: 100, total: 26, totalPages: 1 });
  });
});
