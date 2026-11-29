const fs = require('fs');
const path = require('path');

describe('underwriting staff routes', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../modules/underwriting/routes/underwritingRoutes.js'),
    'utf8'
  );

  test('does not expose standalone decision or override endpoints', () => {
    expect(source).not.toMatch(/['"]\/decisions(?:\/|['"])/);
  });

  test('keeps rule-set management routes used by internal reloan underwriting', () => {
    expect(source).toContain("'/rule-sets'");
    expect(source).toContain("'/rule-sets/:id'");
  });
});
