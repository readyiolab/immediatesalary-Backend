const XLSX = require('xlsx');

class ExcelTemplateService {
    /**
     * Generate an Excel template with sample data
     */
    generateTemplate() {
        const headers = [
            'consumerName',
            'dob',
            'gender',
            'idType',
            'idNumber',
            'address',
            'state',
            'pincode',
            'addressCategory',
            'phone',
            'email',
            'accountNumber',
            'accountType',
            'ownershipIndicator',
            'dateOpened',
            'dateLastPayment',
            'highCreditAmount',
            'currentBalance',
            'emiAmount',
            'tenure',
            'interestRate',
            'income',
            'occupationCode',
            'dpd',
            'overdueAmount'
        ];

        const sampleData = [
            {
                consumerName: 'JOHN DOE',
                dob: '01/01/1990',
                gender: '02',
                idType: '01',
                idNumber: 'ABCDE1234F',
                address: '123 STREET, MUMBAI',
                state: 'MAHARASHTRA',
                pincode: '400001',
                addressCategory: '01',
                phone: '9876543210',
                email: 'john@example.com',
                accountNumber: 'ACC123456',
                accountType: '001',
                ownershipIndicator: '1',
                dateOpened: '01/01/2023',
                dateLastPayment: '01/10/2023',
                highCreditAmount: 50000,
                currentBalance: 45000,
                emiAmount: 5000,
                tenure: 12,
                interestRate: 14.5,
                income: 600000,
                occupationCode: '01',
                dpd: '000',
                overdueAmount: 0
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(sampleData, { header: headers });
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'CIBIL_INPUT');

        // Return the buffer
        return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    }
}

module.exports = new ExcelTemplateService();
