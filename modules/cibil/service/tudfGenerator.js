const moment = require('moment');

class TudfGenerator {
    constructor() {
        // TUDF Segment Tags
        this.TAGS = {
            HEADER: 'TUDF',
            NAME: 'PN',
            ID: 'ID',
            ADDRESS: 'PA',
            ACCOUNT: 'TL',
            TELEPHONE: 'PT',
            EMAIL: 'EC'
        };

        // State Codes Mapping (Standard CIBIL State Codes)
        this.STATE_CODES = {
            'ANDHRA PRADESH': '01',
            'ARUNACHAL PRADESH': '02',
            'ASSAM': '03',
            'BIHAR': '04',
            'CHHATTISGARH': '33',
            'GOA': '05',
            'GUJARAT': '06',
            'HARYANA': '07',
            'HIMACHAL PRADESH': '08',
            'JAMMU AND KASHMIR': '09',
            'JHARKHAND': '35',
            'KARNATAKA': '10',
            'KERALA': '11',
            'MADHYA PRADESH': '12',
            'MAHARASHTRA': '13',
            'MANIPUR': '14',
            'MEGHALAYA': '15',
            'MIZORAM': '16',
            'NAGALAND': '17',
            'ODISHA': '18',
            'PUNJAB': '19',
            'RAJASTHAN': '20',
            'SIKKIM': '21',
            'TAMIL NADU': '22',
            'TELANGANA': '36',
            'TRIPURA': '23',
            'UTTAR PRADESH': '24',
            'UTTARAKHAND': '37',
            'WEST BENGAL': '25',
            'ANDAMAN AND NICOBAR ISLANDS': '26',
            'CHANDIGARH': '27',
            'DADRA AND NAGAR HAVELI AND DAMAN AND DIU': '28',
            'DELHI': '30',
            'LAKSHADWEEP': '31',
            'PUDUCHERRY': '32',
            'LADAKH': '38'
        };
    }

    /**
     * Formats a date to DDMMYYYY
     */
    formatDate(date) {
        if (!date) return '';
        // If it's already a Date object
        if (date instanceof Date) {
            return moment(date).format('DDMMYYYY');
        }
        // Handle various string formats
        const m = moment(date, ['DDMMYYYY', 'YYYY-MM-DD', 'DD/MM/YYYY', 'YYYY/MM/DD'], true);
        return m.isValid() ? m.format('DDMMYYYY') : '';
    }

    /**
     * Sanitizes strings (removes pipes and trims)
     */
    sanitize(str) {
        if (str === null || str === undefined || String(str) === 'undefined' || String(str) === 'null') return '';
        return String(str).replace(/\|/g, ' ').trim();
    }

    /**
     * Pads a string or number to fixed length
     */
    pad(val, length, char = ' ') {
        const cleanVal = this.sanitize(val);
        return cleanVal.substring(0, length).padEnd(length, char);
    }

    /**
     * Generate Header Segment (TUDF)
     * Format: TAG|MemberCode|ShortName|ReportingDate|ReportingTime|Cycle|Version...
     */
    generateHeader(memberCode, shortName, cycle = '01') {
        const reportingDate = moment().format('DDMMYYYY');
        const reportingTime = moment().format('HHmmss');
        
        // NB09690001|HMTFINPL|NB|30112025|...
        // Based on user sample: MemberCode|ShortName|ReportingType|ReportingDate|...
        return [
            memberCode,
            shortName,
            'NB', // Reporting Type (Non-Banking)
            reportingDate,
            reportingTime,
            cycle,
            '3.0' // TUDF Version
        ].join('|');
    }

    /**
     * PN Segment (Name)
     */
    generatePNSegment(data) {
        // Tag + Name + DOB + Gender
        let genderCode = '02'; // Default Male per org mapping
        const g = String(data.gender ?? '').toLowerCase().trim();
        if (g === 'female' || g === 'f' || g === '1' || g === '01') genderCode = '01';
        if (g === 'male' || g === 'm' || g === '2' || g === '02') genderCode = '02';

        return [
            this.TAGS.NAME,
            this.pad(data.consumerName, 100),
            this.formatDate(data.dob),
            genderCode
        ].join('|');
    }

    /**
     * ID Segment (Identification)
     */
    generateIDSegment(data) {
        return [
            this.TAGS.ID,
            data.idType || '01', // 01=PAN, 02=Passport, etc.
            this.pad(data.idNumber, 20),
        ].join('|');
    }

    /**
     * PA Segment (Address)
     */
    generatePASegment(data) {
        const stateStr = (data.state || '').trim().toUpperCase();
        const stateCode = this.STATE_CODES[stateStr] || data.stateCode || '00';
        return [
            this.TAGS.PA,
            this.pad(data.address, 100),
            stateCode,
            this.pad(data.pincode, 10),
            data.addressCategory || '01' // 01=Permanent, 02=Residence, etc.
        ].join('|');
    }

    /**
     * TL Segment (Account/Loan)
     */
    generateTLSegment(data) {
        let occCode = data.occupationCode || '01';
        if (String(occCode).toLowerCase() === 'salaried') occCode = '01';
        if (String(occCode).toLowerCase() === 'self-employed' || String(occCode).toLowerCase() === 'business') occCode = '02';
        const overdueAmount = Number.isFinite(Number(data.overdueAmount))
            ? Math.round(Number(data.overdueAmount))
            : 0;

        return [
            this.TAGS.TL,
            this.pad(data.accountNumber, 30),
            data.accountType || '001', // 001=Personal Loan, etc.
            data.ownershipIndicator || '1', // 1=Individual, 2=Joint, etc.
            this.formatDate(data.dateOpened),
            this.formatDate(data.dateLastPayment),
            this.formatDate(data.dateReported || new Date()),
            Math.round(data.highCreditAmount || 0),
            Math.round(data.currentBalance || 0),
            Math.round(data.emiAmount || 0),
            data.tenure || '0',
            data.interestRate || '0.00',
            data.income || '0',
            occCode,
            data.dpd || '000',
            overdueAmount
        ].join('|');
    }

    /**
     * Generate Combined Row for one borrower
     */
    generateCombinedRow(record) {
        const pn = this.generatePNSegment(record);
        const id = this.generateIDSegment(record);
        const pa = this.generatePASegment(record);
        const tl = this.generateTLSegment(record);

        // PT and EC are optional but good to have
        let row = `${pn}|${id}|${pa}|${tl}`;
        
        if (record.phone) {
            row += `|${this.TAGS.TELEPHONE}|${this.pad(record.phone, 15)}`;
        }
        if (record.email) {
            row += `|${this.TAGS.EMAIL}|${this.pad(record.email, 50)}`;
        }

        return row;
    }

    /**
     * Main Function to generate the whole TUDF file content
     */
    generateTudfFile(data, config) {
        const { memberCode, shortName } = config;
        let fileContent = this.generateHeader(memberCode, shortName);

        // 2. Data Rows - Process one by one to save memory
        let successCount = 0;
        let skipCount = 0;

        for (const record of data) {
            try {
                // Skip if no consumer name or account number
                if (!record.consumerName || !record.accountNumber) {
                    skipCount++;
                    continue;
                }

                // Handle multiple borrowers (co-applicants)
                if (record.borrowers && Array.isArray(record.borrowers)) {
                    record.borrowers.forEach(borrower => {
                        const combined = { ...record, ...borrower };
                        fileContent += '\n' + this.generateCombinedRow(combined);
                    });
                } else {
                    fileContent += '\n' + this.generateCombinedRow(record);
                }
                successCount++;
            } catch (err) {
                console.warn(`[CIBIL] Skipping record ${record.accountNumber}:`, err.message);
                skipCount++;
            }
        }

        console.log(`[CIBIL] Export Complete: ${successCount} successful, ${skipCount} skipped.`);
        return fileContent;
    }

    /**
     * Generate File Name
     * <ReportingMemberID>-Consumerdata_<UploadDate>*<CreationDate>*<Time>.txt
     */
    generateFileName(memberId) {
        const now = moment();
        const uploadDate = now.format('DDMMYYYY');
        const creationDate = now.format('DDMMYYYY');
        const time = now.format('HHmmss');
        return `${memberId}-Consumerdata_${uploadDate}_${creationDate}_${time}.txt`;
    }
}

module.exports = new TudfGenerator();
