# Business Rules Engine (BRE) - Complete Implementation Guide

## 📋 Overview

This is a comprehensive, flexible Business Rules Engine (BRE) for automated loan approval/rejection decisions. The system evaluates loan applications against configurable business rules and automatically approves, rejects, or flags applications for manual review.

## 🎯 Key Features

### ✅ **Automated Decision Making**
- **Auto-Approve**: Applications meeting all criteria are automatically approved
- **Auto-Reject**: Applications failing critical rules are automatically rejected
- **Manual Review**: Applications with warnings are flagged for human review

### ✅ **Flexible Rule Management**
- Add/Edit/Delete rules on the fly (no code changes required)
- Activate/Deactivate rules without deletion
- Categorize rules for better organization
- Set rule priorities and conditions

### ✅ **Comprehensive Rule Types**
- **Eligibility Rules**: Age, income, employment type, location
- **Approval Rules**: CIBIL score, job vintage, experience
- **Risk Assessment**: Previous defaults, active loans count
- **Amount/Tenure Limits**: Dynamic loan amount restrictions

### ✅ **Advanced Rule Capabilities**
- Multiple operators: `=`, `!=`, `>`, `<`, `>=`, `<=`, `IN`, `NOT_IN`, `BETWEEN`, `CONTAINS`, `REGEX`
- Conditional rules (If X, then check Y)
- Mandatory vs Warning rules
- Custom failure messages

### ✅ **Complete Audit Trail**
- Every rule change is logged
- Full evaluation history per application
- Manual decision tracking

## 📁 File Structure

```
/services/
  ├── breService.js              # Core BRE evaluation engine
  ├── breAdminService.js         # Rule management service
  └── loanService_updated.js     # Updated loan service with BRE integration

/routes/
  ├── breAdminRoutes.js          # Admin API routes
  └── breEvaluationRoutes.js     # Evaluation API routes

/migrations/
  └── bre_tables_migration.sql   # Database schema
```

## 🗄️ Database Schema

### Core Tables

#### `tbl_bre_rule_categories`
Organizes rules into logical groups (Age, Income, Employment, etc.)

#### `tbl_bre_rules`
Stores individual business rules with complete configuration:
- Rule logic (field, operator, expected value)
- Conditional logic (secondary conditions)
- Failure actions and messages
- Priority and mandatory flags

#### `tbl_bre_evaluations`
Logs every application evaluation:
- Overall decision (auto_approved/manual_review/auto_rejected)
- Detailed results per rule
- Approval and risk scores
- Manual review status and decisions

#### `tbl_bre_rule_history`
Complete audit trail of all rule changes

## 🚀 Quick Start

### 1. Database Setup

```bash
# Run the migration script
mysql -u your_user -p your_database < bre_tables_migration.sql
```

This creates:
- 4 core tables
- 10+ default rule categories
- 15+ pre-configured business rules
- Sample data for immediate testing

### 2. Update Loan Applications Table

Add BRE-related columns to your loan applications table:

```sql
ALTER TABLE tbl_loan_applications 
ADD COLUMN bre_decision ENUM('auto_approved', 'manual_review', 'auto_rejected') DEFAULT NULL,
ADD COLUMN bre_approval_score DECIMAL(5,2) DEFAULT 0.00,
ADD COLUMN bre_risk_score DECIMAL(5,2) DEFAULT 0.00,
ADD COLUMN rejection_reason TEXT DEFAULT NULL,
ADD COLUMN approved_at TIMESTAMP NULL,
ADD COLUMN submitted_at TIMESTAMP NULL;
```

### 3. Integration with Loan Service

Replace your existing `loanService.js` with `loanService_updated.js`:

```javascript
// The updated service automatically:
// 1. Runs BRE check during eligibility
// 2. Runs full BRE evaluation on submission
// 3. Updates application status based on BRE decision
```

### 4. Add API Routes

```javascript
// In your main routes file (e.g., app.js or routes/index.js)

const breAdminRoutes = require('./routes/breAdminRoutes');
const breEvaluationRoutes = require('./routes/breEvaluationRoutes');

app.use('/api/admin/bre', breAdminRoutes);
app.use('/api/bre', breEvaluationRoutes);
```

## 📖 API Documentation

### Admin APIs

#### **Manage Rules**

```http
# Get all rules
GET /api/admin/bre/rules
Query: ?category_id=1&rule_type=eligibility&is_active=1&search=age

# Create new rule
POST /api/admin/bre/rules
Body:
{
  "rule_code": "MIN_SALARY_CUSTOM",
  "rule_name": "Minimum Salary for Private Limited Companies",
  "category_id": 2,
  "field_name": "net_monthly_income",
  "operator": ">=",
  "value_type": "number",
  "expected_value": "25000",
  "conditional_field": "company_type",
  "conditional_operator": "=",
  "conditional_value": "Private Limited",
  "priority": 25,
  "is_mandatory": 1,
  "failure_action": "reject",
  "failure_message": "Minimum salary for Pvt Ltd employees is ₹25,000"
}

# Update rule
PUT /api/admin/bre/rules/:id
Body:
{
  "expected_value": "30000",
  "change_reason": "Updated minimum salary requirement"
}

# Activate/Deactivate rule
PATCH /api/admin/bre/rules/:id/activate
PATCH /api/admin/bre/rules/:id/deactivate
Body: { "reason": "Seasonal adjustment" }

# Delete rule
DELETE /api/admin/bre/rules/:id
Body: { "reason": "Rule no longer applicable" }
```

#### **Bulk Operations**

```http
# Bulk activate/deactivate
POST /api/admin/bre/rules/bulk-status
Body:
{
  "rule_ids": [1, 2, 3],
  "is_active": false,
  "reason": "Temporary suspension for review"
}

# Reorder rules (update priorities)
POST /api/admin/bre/rules/reorder
Body:
{
  "rule_orders": [
    { "id": 1, "priority": 10 },
    { "id": 2, "priority": 20 },
    { "id": 3, "priority": 30 }
  ]
}
```

#### **Manual Reviews**

```http
# Get pending manual reviews
GET /api/admin/bre/manual-reviews?page=1&limit=20

# Update manual decision
POST /api/admin/bre/manual-decision
Body:
{
  "evaluation_id": 123,
  "decision": "approved",
  "notes": "Exceptional case - verified employment manually"
}

# Re-evaluate application
POST /api/admin/bre/re-evaluate
Body:
{
  "user_id": 456,
  "application_id": 789
}
```

#### **Statistics & History**

```http
# Get rules statistics
GET /api/admin/bre/statistics

# Get rule change history
GET /api/admin/bre/rules/:id/history?limit=50
GET /api/admin/bre/history?limit=100
```

### User APIs

```http
# Evaluate application
POST /api/bre/evaluate
Body:
{
  "application_id": 123,
  "rule_type": "eligibility"  // Optional
}

# Get evaluation by ID
GET /api/bre/evaluation/:id

# Get user's evaluation history
GET /api/bre/my-evaluations?limit=10

# Get evaluations for specific application
GET /api/bre/application/:applicationId/evaluations
```

## 🎨 Example Use Cases

### Example 1: Add Rule for Private Limited Companies Only

**Requirement**: "Only employees of Private Limited companies should be eligible"

```javascript
POST /api/admin/bre/rules

{
  "rule_code": "COMPANY_TYPE_PVT_LTD",
  "rule_name": "Private Limited Company Requirement",
  "rule_description": "Applicant must work in Private Limited company",
  "category_id": 10,  // Company & Employer category
  "rule_type": "eligibility",
  "field_name": "company_type",
  "operator": "IN",
  "value_type": "array",
  "expected_value": ["Private Limited", "Pvt Ltd", "PVT LTD"],
  "priority": 35,
  "is_mandatory": 1,
  "failure_action": "reject",
  "failure_message": "Only employees of Private Limited companies are eligible",
  "is_active": 1
}
```

### Example 2: Conditional Salary Rule

**Requirement**: "If city is metro (Category A), minimum salary should be ₹30,000, else ₹21,000"

```javascript
// Rule 1: Metro cities
POST /api/admin/bre/rules
{
  "rule_code": "SALARY_METRO_CITY",
  "rule_name": "Minimum Salary for Metro Cities",
  "category_id": 2,
  "field_name": "net_monthly_income",
  "operator": ">=",
  "value_type": "number",
  "expected_value": "30000",
  "conditional_field": "city_category",
  "conditional_operator": "=",
  "conditional_value": "A",
  "priority": 21,
  "is_mandatory": 1,
  "failure_action": "reject",
  "failure_message": "Minimum salary for metro cities is ₹30,000"
}
```

### Example 3: Complex CIBIL Rule

**Requirement**: "No CIBIL overdue > ₹3L if salary < ₹50K"

```javascript
POST /api/admin/bre/rules
{
  "rule_code": "CIBIL_OVERDUE_LOW_SALARY",
  "rule_name": "CIBIL Overdue Limit for Low Income",
  "category_id": 5,
  "field_name": "cibil_overdue_amount",
  "operator": "<=",
  "value_type": "number",
  "expected_value": "300000",
  "conditional_field": "net_monthly_income",
  "conditional_operator": "<",
  "conditional_value": "50000",
  "priority": 42,
  "is_mandatory": 1,
  "failure_action": "manual_review",
  "failure_message": "CIBIL overdue exceeds limit for your income bracket"
}
```

### Example 4: Age Range Rule

**Requirement**: "Age must be between 21-58 years"

```javascript
POST /api/admin/bre/rules
{
  "rule_code": "AGE_RANGE",
  "rule_name": "Applicant Age Range",
  "category_id": 1,
  "field_name": "applicant_age",
  "operator": "BETWEEN",
  "value_type": "number",
  "expected_value": "{\"min\": 21, \"max\": 58}",
  "priority": 10,
  "is_mandatory": 1,
  "failure_action": "reject",
  "failure_message": "Age must be between 21 and 58 years"
}
```

## 🔍 How It Works

### Evaluation Flow

```
1. User submits loan application
   ↓
2. LoanService.submitLoanApplication() is called
   ↓
3. BREService.evaluateAndSave() is triggered
   ↓
4. System fetches all active rules
   ↓
5. Prepares application data with calculated fields
   ↓
6. Evaluates each rule:
   - Check if conditional criteria applies
   - Compare actual vs expected value
   - Record pass/fail with reasons
   ↓
7. Calculate overall decision:
   - Any critical failure → AUTO_REJECTED
   - Mandatory rules failed → MANUAL_REVIEW
   - All passed → AUTO_APPROVED
   ↓
8. Update application status accordingly
   ↓
9. Save evaluation results to database
   ↓
10. Return decision to user
```

### Decision Matrix

| Condition | Decision | Application Status |
|-----------|----------|-------------------|
| All mandatory rules passed | `auto_approved` | `approved` |
| Critical rule failed | `auto_rejected` | `rejected` |
| Mandatory rule failed (non-critical) | `manual_review` | `under_review` |
| Only warning rules failed | `auto_approved` | `approved` |

## 🎯 Default Rules Reference

The system comes pre-configured with these rules:

### Age & Demographics
- `AGE_MIN_MAX`: Age between 21-58
- `AGE_INCOME_CONDITIONAL`: Age 21-56 if income ≤ ₹50K

### Income & Salary
- `MIN_SALARY`: Minimum ₹21,000
- `SALARY_CITY_CAT_A`: ₹25,000 for Category A cities
- `SALARY_MODE_BANK`: Salary via bank account

### Employment
- `EMPLOYMENT_TYPE_SALARIED`: Only salaried
- `JOB_VINTAGE_CURRENT`: ≥3 months in current company
- `TOTAL_EXPERIENCE`: ≥2 years total experience
- `COMPANY_TYPE_PVT_LTD`: Private Limited only (disabled by default)

### CIBIL & Credit
- `MIN_CIBIL_SCORE`: ≥550
- `CIBIL_OVERDUE_LIMIT`: ≤₹3L if salary < ₹50K

### Location
- `BLACKLISTED_PINCODE`: Not in blacklist
- `CITY_SOURCING`: City serviceable
- `PINCODE_SOURCING`: Pincode serviceable

### Documentation
- `MOBILE_OTP_VERIFIED`: Mobile verified
- `PERSONAL_EMAIL_VERIFIED`: Email verified
- `OFFICE_EMAIL_VERIFIED`: Office email (warning only)

### Risk Assessment
- `MAX_ACTIVE_LOANS`: ≤3 active loans
- `PREVIOUS_DEFAULT`: No previous defaults

## 📊 Available Data Fields

These fields are available for rule evaluation:

```javascript
// User Profile
user_id, applicant_age, pancard, dob, gender, personal_email
employment_type, company_name, company_type, net_monthly_income
pincode, state, city

// Calculated Employment
current_job_vintage_months, total_experience_years, salary_mode

// KYC
kyc_verified, aadhaar_verified

// CIBIL
cibil_score, cibil_overdue_amount

// Location
is_pincode_blacklisted, is_city_serviceable, is_pincode_serviceable

// Verification
mobile_verified, personal_email_verified, office_email_verified

// Risk
active_loans_count, has_previous_default, total_previous_loans

// Application
application_id, principal_amount, tenure_days
```

## 🛠️ Customization Guide

### Adding New Fields

1. **Update Data Preparation**:
```javascript
// In breService.js -> prepareApplicationData()
const applicationData = {
  // ... existing fields ...
  your_new_field: someCalculation(),
};
```

2. **Create Rule Using New Field**:
```javascript
POST /api/admin/bre/rules
{
  "field_name": "your_new_field",
  // ... rest of rule config
}
```

### Creating Custom Categories

```javascript
POST /api/admin/bre/categories
{
  "category_name": "Custom Category",
  "category_description": "Description here",
  "display_order": 100,
  "is_active": 1
}
```

### Operators Reference

| Operator | Usage | Example |
|----------|-------|---------|
| `=` | Equals | age = 25 |
| `!=` | Not equals | status != 'pending' |
| `>` | Greater than | income > 25000 |
| `<` | Less than | age < 60 |
| `>=` | Greater or equal | score >= 550 |
| `<=` | Less or equal | overdue <= 300000 |
| `IN` | In array | type IN ['A','B'] |
| `NOT_IN` | Not in array | city NOT_IN ['X','Y'] |
| `BETWEEN` | Between range | age BETWEEN {min:21, max:58} |
| `CONTAINS` | String contains | email CONTAINS '@company.com' |
| `NOT_CONTAINS` | String not contains | name NOT_CONTAINS 'test' |
| `IS_NULL` | Is null/undefined | field IS_NULL |
| `IS_NOT_NULL` | Is not null | field IS_NOT_NULL |
| `REGEX` | Regex match | pan REGEX '^[A-Z]{5}[0-9]{4}[A-Z]$' |

## 🧪 Testing

### Test Evaluation

```javascript
// Test with sample data
const testResult = await breService.evaluateApplication(userId, applicationId);

console.log('Decision:', testResult.overall_decision);
console.log('Score:', testResult.approval_score);
console.log('Failed Rules:', testResult.failed_rules);
```

### Mock Data for Testing

```javascript
// Create test profile with specific values
await db.upsert('tbl_user_profiles', {
  user_id: testUserId,
  applicant_age: 25,
  net_monthly_income: 30000,
  employment_type: 'salaried',
  company_type: 'Private Limited',
  // ... other fields
});

// Run evaluation
const result = await breService.evaluateApplication(testUserId);
```

## 📈 Monitoring & Analytics

### Key Metrics to Track

1. **Approval Rate**: % of auto-approved applications
2. **Manual Review Rate**: % sent to manual review
3. **Rejection Rate**: % auto-rejected
4. **Rule Performance**: Which rules fail most often
5. **Processing Time**: Time for BRE evaluation

### Query Examples

```sql
-- Approval rates by decision
SELECT 
  overall_decision,
  COUNT(*) as count,
  ROUND(COUNT(*) * 100.0 / SUM(COUNT(*)) OVER(), 2) as percentage
FROM tbl_bre_evaluations
WHERE evaluated_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
GROUP BY overall_decision;

-- Most failed rules
SELECT 
  JSON_UNQUOTE(JSON_EXTRACT(failed_rules, '$[*].rule_code')) as rule_codes,
  COUNT(*) as failure_count
FROM tbl_bre_evaluations
WHERE JSON_LENGTH(failed_rules) > 0
GROUP BY rule_codes
ORDER BY failure_count DESC
LIMIT 10;

-- Average approval score by employment type
SELECT 
  p.employment_type,
  AVG(e.approval_score) as avg_score,
  COUNT(*) as total_evaluations
FROM tbl_bre_evaluations e
JOIN tbl_user_profiles p ON e.user_id = p.user_id
GROUP BY p.employment_type;
```

## 🔐 Security Considerations

- All admin APIs require authentication and admin role
- Rule changes are logged with user ID and timestamp
- Evaluation results are immutable (can't be modified, only new decisions)
- Sensitive data is never exposed in rule failure messages

## 🚨 Troubleshooting

### Common Issues

**Issue**: Rules not being evaluated
- **Check**: Are rules active? (`is_active = 1`)
- **Check**: Is category active?
- **Check**: Are required fields present in application data?

**Issue**: Always going to manual review
- **Check**: Are any mandatory rules failing?
- **Check**: Review failed_rules array in evaluation results

**Issue**: BRE evaluation failing
- **Check**: Database connection
- **Check**: Required tables exist
- **Check**: User profile data is complete

## 📝 Best Practices

1. **Test Rules Before Activating**: Create rules as inactive, test thoroughly, then activate
2. **Use Descriptive Names**: Clear rule_code and rule_name help maintenance
3. **Set Proper Priorities**: Lower number = higher priority
4. **Log Rule Changes**: Always provide change_reason when modifying rules
5. **Monitor Regularly**: Review manual review queue daily
6. **Start Conservative**: Use manual_review instead of auto_reject for new rules
7. **Document Conditional Logic**: Add detailed descriptions for complex rules

## 🎓 Advanced Topics

### Dynamic Rule Loading
Rules are loaded from database on each evaluation, so changes take effect immediately without server restart.

### Rule Caching (Optional Enhancement)
For high-volume systems, consider caching active rules with invalidation on updates.

### Webhook Integration (Future)
Trigger webhooks when applications are auto-approved/rejected for external system integration.

### Machine Learning Integration (Future)
Use historical BRE data to train ML models for risk scoring.

## 📞 Support

For issues or questions:
1. Check evaluation logs in `tbl_bre_evaluations`
2. Review rule history in `tbl_bre_rule_history`
3. Enable debug logging in breService.js

---

**Version**: 1.0.0  
**Last Updated**: January 2026  
**Author**: Loan Management System Team