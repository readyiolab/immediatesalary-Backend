const tudfGenerator = require('../service/tudfGenerator');
const excelTemplateService = require('../service/excelTemplate');
const db = require('../../../config/database');
const tables = require('../../../config/tables');
const reportingCycleService = require('../services/reportingCycleService');
const codeMappingService = require('../services/codeMappingService');
const excelReportService = require('../services/excelReportService');

class CibilController {
  async generateTudf(req, res) {
    try {
      const { data, config } = req.body;

      if (!data || !Array.isArray(data)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid data format. Expected an array of records.',
        });
      }

      if (!config || !config.memberCode || !config.shortName) {
        return res.status(400).json({
          success: false,
          message: 'Missing configuration (memberCode, shortName).',
        });
      }

      const errors = this.validateInputData(data);
      if (errors.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors,
        });
      }

      const fileContent = tudfGenerator.generateTudfFile(data, config);
      const fileName = tudfGenerator.generateFileName(config.memberCode);

      res.setHeader('Content-Disposition', `attachment; filename=${fileName}`);
      res.setHeader('Content-Type', 'text/plain');
      return res.send(fileContent);
    } catch (error) {
      console.error('TUDF Generation Error:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error during TUDF generation',
        error: error.message,
      });
    }
  }

  async generateFromDB(req, res) {
    try {
      const { startDate, endDate, config, statuses, state } = req.body;

      if (!startDate || !endDate) {
        return res.status(400).json({ success: false, message: 'Start and End dates are required.' });
      }

      const targetStatuses =
        statuses && statuses.length > 0
          ? statuses
          : ['disbursed', 'closed', 'settled', 'defaulted'];

      let whereClause = `
                l.application_status IN (?)
                AND l.disbursed_at BETWEEN ? AND ?
            `;
      const queryParams = [targetStatuses, `${startDate} 00:00:00`, `${endDate} 23:59:59`];

      if (state) {
        whereClause += ` AND p.state = ?`;
        queryParams.push(state);
      }

      const query = `
                SELECT 
                    p.full_name as consumerName,
                    p.dob,
                    p.gender,
                    p.pancard as idNumber,
                    COALESCE(p.current_address, p.address) as address,
                    p.state,
                    p.pincode,
                    p.personal_email as email,
                    COALESCE(u.mobile, p.mobile) as phone,
                    COALESCE(l.loan_account_number, l.lead_id) as accountNumber,
                    COALESCE(l.approved_amount, l.principal_amount) as highCreditAmount,
                    l.total_repayment_amount as currentBalance,
                    l.disbursed_at as dateOpened,
                    l.closed_at as dateClosed,
                    NOW() as dateReported,
                    l.application_status,
                    p.employment_type as occupationCode,
                    p.net_monthly_income as income
                FROM ${tables.LOAN_APPLICATIONS} l
                JOIN ${tables.USER_PROFILES} p ON l.user_id = p.user_id
                JOIN ${tables.USERS} u ON u.id = l.user_id
                WHERE ${whereClause}
            `;

      const records = await db.queryAll(query, queryParams);

      if (records.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No records found for the selected filters.',
        });
      }

      const fileContent = tudfGenerator.generateTudfFile(records, config);
      const fileName = tudfGenerator.generateFileName(config.memberCode);

      res.setHeader('Content-Disposition', `attachment; filename=${fileName}`);
      res.setHeader('Content-Type', 'text/plain');
      return res.send(fileContent);
    } catch (error) {
      console.error('DB Report Generation Error:', error);
      return res.status(500).json({
        success: false,
        message: 'Failed to generate report from database',
        error: error.message,
      });
    }
  }

  async validateDBData(req, res) {
    try {
      const { startDate, endDate } = req.body;

      const query = `
                SELECT 
                    COUNT(*) as total,
                    COALESCE(SUM(CASE WHEN p.pancard IS NULL OR p.pancard = '' THEN 1 ELSE 0 END), 0) as missingPan,
                    COALESCE(SUM(CASE WHEN p.dob IS NULL THEN 1 ELSE 0 END), 0) as missingDob,
                    COALESCE(SUM(CASE WHEN p.pincode IS NULL OR p.pincode = '' THEN 1 ELSE 0 END), 0) as missingPincode,
                    COALESCE(SUM(CASE WHEN COALESCE(u.mobile, p.mobile) IS NULL OR COALESCE(u.mobile, p.mobile) = '' THEN 1 ELSE 0 END), 0) as missingPhone
                FROM ${tables.LOAN_APPLICATIONS} l
                JOIN ${tables.USER_PROFILES} p ON l.user_id = p.user_id
                JOIN ${tables.USERS} u ON u.id = l.user_id
                WHERE l.application_status IN ('disbursed', 'closed', 'settled', 'defaulted')
                AND l.disbursed_at BETWEEN ? AND ?
            `;

      const start = `${startDate} 00:00:00`;
      const end = `${endDate} 23:59:59`;
      const stats = await db.query(query, [start, end]);

      return res.json({
        success: true,
        stats: {
          total: parseInt(stats.total, 10) || 0,
          missingPan: parseInt(stats.missingPan, 10) || 0,
          missingDob: parseInt(stats.missingDob, 10) || 0,
          missingPincode: parseInt(stats.missingPincode, 10) || 0,
          missingPhone: parseInt(stats.missingPhone, 10) || 0,
        },
      });
    } catch (error) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  async downloadTemplate(req, res) {
    try {
      const buffer = excelTemplateService.generateTemplate();
      res.setHeader('Content-Disposition', 'attachment; filename=CIBIL_Input_Template.xlsx');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.end(buffer);
    } catch (error) {
      console.error('Template Download Error:', error);
      return res.status(500).json({
        success: false,
        message: 'Failed to generate template',
      });
    }
  }

  // ---------- Reporting cycles ----------

  async createCycle(req, res) {
    try {
      const adminId = req.admin?.id || req.user?.id;
      const cycle = await reportingCycleService.createCycle(req.body || {}, adminId);
      return res.status(201).json({ success: true, data: cycle });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async listCycles(req, res) {
    try {
      const cycles = await reportingCycleService.listCycles({
        limit: parseInt(req.query.limit, 10) || 50,
        offset: parseInt(req.query.offset, 10) || 0,
      });
      return res.json({ success: true, data: cycles });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async getCycle(req, res) {
    try {
      const cycle = await reportingCycleService.getCycle(req.params.id);
      if (!cycle) return res.status(404).json({ success: false, message: 'Cycle not found' });
      return res.json({ success: true, data: cycle });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async loadCycleAccounts(req, res) {
    try {
      const adminId = req.admin?.id || req.user?.id;
      const cycle = await reportingCycleService.loadAccountsIntoCycle(req.params.id, adminId);
      return res.json({ success: true, data: cycle });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async getCycleGrid(req, res) {
    try {
      const maskSensitive = req.query.mask !== '0';
      const data = await reportingCycleService.getCycleGrid(req.params.id, {
        page: parseInt(req.query.page, 10) || 1,
        pageSize: parseInt(req.query.pageSize, 10) || 50,
        onlyInvalid: req.query.onlyInvalid === '1',
        maskSensitive,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async getValidationErrors(req, res) {
    try {
      const errors = await reportingCycleService.getValidationErrors(req.params.id, {
        limit: parseInt(req.query.limit, 10) || 200,
        offset: parseInt(req.query.offset, 10) || 0,
      });
      return res.json({ success: true, data: errors });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async generateCycle(req, res) {
    try {
      const adminId = req.admin?.id || req.user?.id;
      const result = await reportingCycleService.generateForCycle(req.params.id, adminId);
      return res.json({
        success: true,
        data: {
          cycle: result.cycle,
          submissionId: result.submissionId,
          fileName: result.fileName,
          fileHash: result.fileHash,
          fileSize: result.fileSize,
          recordCount: result.recordCount,
          reconciliation: result.reconciliation,
          specPending: result.specPending,
        },
      });
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async downloadCycle(req, res) {
    try {
      const adminId = req.admin?.id || req.user?.id;
      const file = await excelReportService.buildExcelForCycle(req.params.id, adminId, {
        autoLoad: true,
      });
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=${file.fileName}`
      );
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('X-File-Hash', file.fileHash);
      res.setHeader('X-Record-Count', String(file.recordCount));
      return res.send(file.buffer);
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async submitCycle(req, res) {
    try {
      const adminId = req.admin?.id || req.user?.id;
      const cycle = await reportingCycleService.markSubmitted(req.params.id, adminId, {
        referenceNumber: req.body?.referenceNumber,
      });
      return res.json({ success: true, data: cycle });
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async getHeaderDefaults(req, res) {
    try {
      return res.json({
        success: true,
        data: {
          memberId: process.env.CIBIL_MEMBER_ID || '',
          shortName: process.env.CIBIL_SHORT_NAME || '',
          cycleCode: process.env.CIBIL_CYCLE_IDENT || 'NB',
          authenticationMethod: process.env.CIBIL_AUTH_METHOD || 'A',
          reportingPasswordSet: Boolean(process.env.CIBIL_REPORTING_PASSWORD),
          tudfVersion: process.env.CIBIL_TUDF_VERSION || '3.0',
          specLoaded: process.env.CIBIL_SPEC_LOADED === 'true',
        },
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  async listGenderMappings(req, res) {
    try {
      const map = await codeMappingService.listByType('gender');
      return res.json({ success: true, data: map });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  validateInputData(data) {
    const errors = [];
    data.forEach((record, index) => {
      if (!record.consumerName) errors.push(`Row ${index + 1}: Missing consumerName`);
      if (!record.accountNumber) errors.push(`Row ${index + 1}: Missing accountNumber`);
      if (record.dob && !this.isValidDate(record.dob)) {
        errors.push(`Row ${index + 1}: Invalid DOB format`);
      }
      if (
        record.idType === '01' &&
        record.idNumber &&
        !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(record.idNumber)
      ) {
        errors.push(`Row ${index + 1}: Invalid PAN format`);
      }
    });
    return errors;
  }

  isValidDate(date) {
    return !isNaN(Date.parse(date)) || /^\d{2}\d{2}\d{4}$/.test(date);
  }
}

module.exports = new CibilController();
