"""
Generates Loan_Book_MIS.xlsx: a standalone, formula-driven Loan Book MIS workbook.

Sheets: Loan Book (tblLoanBook), Payments (tblPayments), MIS Dashboard, Masters.
Requires Excel 2019 / Microsoft 365 (MAXIFS, ISFORMULA).

Usage:  python build_loan_book_mis.py [output_path]
"""

import sys
from datetime import date
from pathlib import Path

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.filters import AutoFilter
from openpyxl.worksheet.table import Table, TableColumn, TableFormula, TableStyleInfo

OUTPUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("Loan_Book_MIS.xlsx")

LB = "tblLoanBook"
PM = "tblPayments"
VALIDATION_ROWS = 20000  # validation / conditional-format reach below the header

# ---------------------------------------------------------------------------
# Styles
# ---------------------------------------------------------------------------
WHITE_BOLD = Font(bold=True, color="FFFFFF")
DARK_BOLD = Font(bold=True, color="1F1F1F")
TITLE_FONT = Font(bold=True, size=16, color="1F3864")
SECTION_FONT = Font(bold=True, size=12, color="FFFFFF")
FILL_INPUT = PatternFill("solid", fgColor="1F4E79")     # blue  - input columns
FILL_FORMULA = PatternFill("solid", fgColor="808080")   # grey  - formula columns
FILL_MANUAL = PatternFill("solid", fgColor="C65911")    # amber - manual (approved) input inside formula block
FILL_SECTION = PatternFill("solid", fgColor="1F3864")
FILL_PARAM = PatternFill("solid", fgColor="FFF2CC")
FILL_LABEL = PatternFill("solid", fgColor="D9E1F2")
FILL_BAD = PatternFill("solid", fgColor="F8CBAD")
FILL_OVERDUE = PatternFill("solid", fgColor="FCE4D6")
THIN = Side(style="thin", color="BFBFBF")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
CENTER_WRAP = Alignment(horizontal="center", vertical="center", wrap_text=True)

FMT_DATE = "dd-mm-yyyy"
FMT_MONTH = "mmm-yyyy"
FMT_AMT = "#,##0"
FMT_PCT = "0%"
FMT_PCT2 = "0.00%"


def esc(name):
    """Escape a column name for use inside a structured reference."""
    out = name.replace("'", "''")
    for ch in "#[]":
        out = out.replace(ch, "'" + ch)
    return out


def r(col, table=LB):
    """This-row structured reference."""
    return f"{table}[[#This Row],[{esc(col)}]]"


def c(col, table=LB):
    """Whole-column structured reference."""
    return f"{table}[[{esc(col)}]]"


def add_name(wb, name, ref):
    wb.defined_names[name] = DefinedName(name, attr_text=ref)


def abs_range(sheet, col, first_row, last_row):
    return f"'{sheet}'!${col}${first_row}:${col}${last_row}"


def style_header(cell, fill, font=WHITE_BOLD):
    cell.fill = fill
    cell.font = font
    cell.alignment = CENTER_WRAP
    cell.border = BOX


def section(ws, ref, text):
    ws[ref] = text
    ws[ref].font = SECTION_FONT
    ws[ref].fill = FILL_SECTION


def add_list_validation(ws, sqref, source, allow_blank=True, strict=True, prompt=None):
    dv = DataValidation(type="list", formula1=source, allow_blank=allow_blank)
    dv.showErrorMessage = strict
    if prompt:
        dv.promptTitle, dv.prompt = prompt
        dv.showInputMessage = True
    dv.add(sqref)
    ws.add_data_validation(dv)


def add_validation(ws, sqref, vtype, operator=None, f1=None, f2=None, title=None, msg=None):
    dv = DataValidation(type=vtype, operator=operator, formula1=f1, formula2=f2, allow_blank=True)
    dv.showErrorMessage = True
    dv.errorStyle = "warning"
    if title:
        dv.errorTitle, dv.error = title, msg
    dv.add(sqref)
    ws.add_data_validation(dv)


def build_table(ws, name, columns, rows, style="TableStyleLight1"):
    """
    columns: list of dicts {name, kind: input|formula|manual, formula?, fmt?, width?}
    rows: list of dicts keyed by column name (input values only).
    Formula columns get a calculatedColumnFormula so new rows auto-fill.
    """
    for idx, col in enumerate(columns, start=1):
        cell = ws.cell(row=1, column=idx, value=col["name"])
        fill = {"input": FILL_INPUT, "formula": FILL_FORMULA, "manual": FILL_MANUAL}[col["kind"]]
        style_header(cell, fill)
        ws.column_dimensions[get_column_letter(idx)].width = col.get("width", 14)

    for r_idx, row in enumerate(rows, start=2):
        for c_idx, col in enumerate(columns, start=1):
            cell = ws.cell(row=r_idx, column=c_idx)
            if col["kind"] == "formula":
                cell.value = "=" + col["formula"]
            else:
                cell.value = row.get(col["name"])
            if col.get("fmt"):
                cell.number_format = col["fmt"]

    last_col = get_column_letter(len(columns))
    ref = f"A1:{last_col}{1 + len(rows)}"
    table = Table(displayName=name, ref=ref)
    table.autoFilter = AutoFilter(ref=ref)
    table.tableColumns = [
        TableColumn(
            id=i,
            name=col["name"],
            calculatedColumnFormula=TableFormula(attr_text=col["formula"]) if col["kind"] == "formula" else None,
        )
        for i, col in enumerate(columns, start=1)
    ]
    table.tableStyleInfo = TableStyleInfo(name=style, showRowStripes=True, showColumnStripes=False)
    ws.add_table(table)

    # Pre-format the rows below the table so typed/pasted values land as dates / numbers.
    for c_idx, col in enumerate(columns, start=1):
        if col.get("fmt"):
            letter = get_column_letter(c_idx)
            for r_idx in range(2 + len(rows), 502):
                ws[f"{letter}{r_idx}"].number_format = col["fmt"]

    ws.row_dimensions[1].height = 42
    return table


# ---------------------------------------------------------------------------
# Masters
# ---------------------------------------------------------------------------
STATES = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat",
    "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh",
    "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", "Rajasthan",
    "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
    "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu",
    "Delhi", "Jammu and Kashmir", "Ladakh", "Lakshadweep", "Puducherry",
]
DPD_BUCKETS = [(1, "1-7"), (8, "8-30"), (31, "31-60"), (61, "61-90"), (91, "91-180"), (181, "181+")]
STATUS_MAP = [
    ("Active", 0, "Disbursed, not closed, due date not yet passed as on As-On Date"),
    ("Overdue", 0, "Outstanding > 0 and As-On Date is after Repayment Due Date"),
    ("Closed", 1, "Total Received + Rebate/Waiver >= Repayment Amount (Due)"),
    ("Future", 0, "Disbursal Date is after the As-On Date (not yet disbursed for this report)"),
]
DATA_CHECK_MESSAGES = [
    "Missing CM ID", "Missing Loan A/C", "Missing PAN", "Invalid PAN", "Missing Disbursal Date",
    "Missing Repayment Due Date", "Due Date before Disbursal", "Invalid Tenure", "Invalid ROI",
    "Invalid Loan Amount", "Invalid Repayment Amount", "Duplicate Loan A/C", "Payment Mapping Error",
    "Loan Type Mismatch", "Negative Outstanding", "Formula Overwritten",
]
MONTHS_IN_MIS = 36


def build_masters(wb, ws):
    ws["A1"] = "Masters / Data Validation"
    ws["A1"].font = TITLE_FONT

    section(ws, "A2", "REPORT PARAMETERS")
    ws["B2"].fill = FILL_SECTION
    params = [
        ("As-On Date (=TODAY() by default; overwrite with a fixed date for historical MIS)", "=TODAY()", FMT_DATE, "AsOnDate"),
        ("Settlement Threshold (Rebate/Waiver as % of Repayment Due above which closure = Settlement)", 0.10, FMT_PCT, "SettlementThreshold"),
        ("Monthly MIS Start Month (defaults to first disbursal month; can be overwritten)",
         f"=IF(COUNT({c('Disbursal Date')})=0,DATE(YEAR(AsOnDate),1,1),"
         f"DATE(YEAR(MIN({c('Disbursal Date')})),MONTH(MIN({c('Disbursal Date')})),1))", FMT_MONTH, "MonthStart"),
    ]
    for i, (label, value, fmt, name) in enumerate(params, start=3):
        ws[f"A{i}"] = label
        ws[f"A{i}"].alignment = Alignment(wrap_text=True, vertical="center")
        ws[f"A{i}"].fill = FILL_LABEL
        ws[f"B{i}"] = value
        ws[f"B{i}"].number_format = fmt
        ws[f"B{i}"].fill = FILL_PARAM
        ws[f"B{i}"].font = Font(bold=True)
        ws[f"A{i}"].border = ws[f"B{i}"].border = BOX
        add_name(wb, name, f"'Masters'!$B${i}")

    section(ws, "A8", "HOW TO USE")
    notes = [
        "1. One loan = one row in Loan Book. A repeat loan for the same CM ID gets a NEW Loan A/C (LAN) and a new row.",
        "2. Type or paste loans in the first blank row directly below the Loan Book table; formulas in AA:AR fill automatically.",
        "3. Blue headers = input. Grey headers = formulas (never overwrite). Amber header (Rebate / Waiver) = approved manual entry.",
        "4. Enter every receipt only in the Payments sheet. Loan Book receipt columns are calculated from Payments.",
        "5. A payment counts only if Payment Status = Valid (or blank), Map Check = OK and Payment Date <= As-On Date.",
        "6. Change the As-On Date above (B3) to run the MIS as of any historical date.",
        "7. Use the filter cells on MIS Dashboard (All = no filter). Every figure is a SUMIFS/COUNTIFS over the two tables.",
        "8. Data Check (AQ) flags missing / inconsistent data; 'Formula Overwritten' means a grey cell was typed over - re-copy the formula from the row above.",
    ]
    for i, note in enumerate(notes, start=9):
        ws[f"A{i}"] = note
        ws[f"A{i}"].alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[i].height = 32

    ws.column_dimensions["A"].width = 70
    ws.column_dimensions["B"].width = 16
    ws.column_dimensions["C"].width = 3

    def put_list(col, header, items, with_all, data_name=None, filter_name=None, fmt=None, width=16):
        style_header(ws[f"{col}2"], FILL_INPUT)
        ws[f"{col}2"] = header
        ws.column_dimensions[col].width = width
        row = 3
        if with_all:
            ws[f"{col}{row}"] = "All"
            row += 1
        first_data = row
        for item in items:
            ws[f"{col}{row}"] = item
            if fmt:
                ws[f"{col}{row}"].number_format = fmt
            row += 1
        last = row - 1
        if data_name:
            add_name(wb, data_name, abs_range("Masters", col, first_data, last))
        if filter_name:
            add_name(wb, filter_name, abs_range("Masters", col, 3, last))

    put_list("D", "Loan Type", ["Fresh", "Repeat"], True, "lstLoanType", "fltLoanType")
    put_list("E", "Gender", ["Male", "Female", "Other"], False, "lstGender")
    put_list("F", "State", STATES, True, "lstState", "fltState", width=30)
    put_list("G", "Payment Mode", ["UPI", "NEFT", "IMPS", "RTGS", "NACH", "Cash", "Cheque", "Payment Gateway"], False, "lstPaymentMode")
    put_list("H", "Payment Status", ["Valid", "Reversed", "Bounced"], False, "lstPaymentStatus")
    put_list("I", "Status", [s for s, _, _ in STATUS_MAP], True, "lstStatus", "fltStatus")
    put_list("J", "Closure Type", ["Regular", "Pre-closed", "Waiver", "Settlement", "Other"], True, "lstClosureType", "fltClosureType")
    put_list("K", "DPD Bucket", ["Current", "Closed"] + [b for _, b in DPD_BUCKETS] + ["Future"], True, "lstDPDBucket", "fltDPDBucket")
    put_list("L", "Data Check", ["OK", "Errors"], True, None, "fltDataCheck")
    put_list("M", "Loan Cycle", list(range(1, 21)), True, None, "fltLoanCycle", width=12)
    put_list("N", "Month", [f"=EDATE(MonthStart,{n})" for n in range(MONTHS_IN_MIS)], True,
             "lstMonths", "fltMonth", fmt=FMT_MONTH, width=12)

    # DPD bucket lookup table
    for col, header in (("P", "DPD From"), ("Q", "DPD Bucket")):
        ws[f"{col}2"] = header
        style_header(ws[f"{col}2"], FILL_INPUT)
        ws.column_dimensions[col].width = 12
    for i, (lower, label) in enumerate(DPD_BUCKETS, start=3):
        ws[f"P{i}"] = lower
        ws[f"Q{i}"] = label
    last = 2 + len(DPD_BUCKETS)
    add_name(wb, "lstDPDLower", abs_range("Masters", "P", 3, last))
    add_name(wb, "lstDPDLabel", abs_range("Masters", "Q", 3, last))
    ws["P10"] = "DPD 0 and not closed = Current; closed loans = Closed."
    ws["P10"].font = Font(italic=True, color="595959")

    # Status mapping
    for col, header, width in (("S", "Status", 12), ("T", "Matured / Resolved (1/0)", 12), ("U", "Rule", 60)):
        ws[f"{col}2"] = header
        style_header(ws[f"{col}2"], FILL_INPUT)
        ws.column_dimensions[col].width = width
    for i, (status, flag, rule) in enumerate(STATUS_MAP, start=3):
        ws[f"S{i}"], ws[f"T{i}"], ws[f"U{i}"] = status, flag, rule
    last = 2 + len(STATUS_MAP)
    add_name(wb, "mapStatus", abs_range("Masters", "S", 3, last))
    add_name(wb, "mapStatusResolved", abs_range("Masters", "T", 3, last))

    # Data check messages reference
    ws["W2"] = "Data Check Messages"
    style_header(ws["W2"], FILL_INPUT)
    ws.column_dimensions["W"].width = 28
    for i, msg in enumerate(DATA_CHECK_MESSAGES, start=3):
        ws[f"W{i}"] = msg

    ws.freeze_panes = "A3"


# ---------------------------------------------------------------------------
# Payments
# ---------------------------------------------------------------------------
def payments_columns():
    lan = r("Loan A/C", PM)
    blank = f"AND({r('Payment ID', PM)}=\"\",{lan}=\"\",{r('Amount Received', PM)}=\"\")"
    lb_match = f"MATCH({lan},{c('Loan A/C')},0)"
    status_ok = f"OR({r('Payment Status', PM)}=\"Valid\",{r('Payment Status', PM)}=\"\")"

    map_msg = (
        f"IF(NOT(ISNUMBER({r('Payment Date', PM)})),\"; Missing Date\",\"\")"
        f"&IF(OR(NOT(ISNUMBER({r('Amount Received', PM)})),N({r('Amount Received', PM)})<=0),\"; Invalid Amount\",\"\")"
        f"&IF({lan}=\"\",\"; Missing Loan A/C\",IF(ISNA({lb_match}),\"; LAN not in Loan Book\","
        f"IF(COUNTIF({c('Loan A/C')},{lan})>1,\"; LAN duplicated in Loan Book\",\"\")"
        f"&IF(AND({r('CM ID', PM)}<>\"\",{r('CM ID', PM)}<>INDEX({c('CM ID')},{lb_match})),\"; CM ID mismatch\",\"\")"
        f"&IF(AND({r('AARSH Loan Number', PM)}<>\"\",{r('AARSH Loan Number', PM)}<>INDEX({c('AARSH Loan Number')},{lb_match})),\"; AARSH mismatch\",\"\")))"
        f"&IF(AND({r('Payment ID', PM)}<>\"\",COUNTIF({c('Payment ID', PM)},{r('Payment ID', PM)})>1),\"; Duplicate Payment ID\",\"\")"
        f"&IF(AND({r('Reference/UTR', PM)}<>\"\",{status_ok},"
        f"COUNTIFS({c('Reference/UTR', PM)},{r('Reference/UTR', PM)},{c('Payment Status', PM)},\"Valid\")"
        f"+COUNTIFS({c('Reference/UTR', PM)},{r('Reference/UTR', PM)},{c('Payment Status', PM)},\"\")>1),\"; Duplicate UTR\",\"\")"
    )
    map_check = f"IF({blank},\"\",IF({map_msg}=\"\",\"OK\",MID({map_msg},3,500)))"

    counted = (
        f"IF(AND({status_ok},{r('Map Check', PM)}=\"OK\",ISNUMBER({r('Payment Date', PM)}),"
        f"N({r('Payment Date', PM)})<=AsOnDate),1,0)"
    )
    in_filter = f"IF({lan}=\"\",0,IFERROR(INDEX({c('In Filter')},{lb_match}),0))"
    coll_month = (
        f"IF(ISNUMBER({r('Payment Date', PM)}),"
        f"DATE(YEAR({r('Payment Date', PM)}),MONTH({r('Payment Date', PM)}),1),\"\")"
    )

    return [
        {"name": "Payment ID", "kind": "input", "width": 13},
        {"name": "Payment Date", "kind": "input", "fmt": FMT_DATE, "width": 13},
        {"name": "Loan A/C", "kind": "input", "width": 13},
        {"name": "AARSH Loan Number", "kind": "input", "width": 20},
        {"name": "CM ID", "kind": "input", "width": 13},
        {"name": "Amount Received", "kind": "input", "fmt": FMT_AMT, "width": 14},
        {"name": "Payment Mode", "kind": "input", "width": 13},
        {"name": "Reference/UTR", "kind": "input", "width": 20},
        {"name": "Payment Status", "kind": "input", "width": 12},
        {"name": "Remarks", "kind": "input", "width": 26},
        {"name": "Collection Month", "kind": "formula", "formula": coll_month, "fmt": FMT_MONTH, "width": 12},
        {"name": "Map Check", "kind": "formula", "formula": map_check, "width": 28},
        {"name": "Counted (1/0)", "kind": "formula", "formula": counted, "width": 10},
        {"name": "In Filter", "kind": "formula", "formula": in_filter, "width": 9},
    ]


def build_payments(ws, rows):
    cols = payments_columns()
    build_table(ws, PM, cols, rows)
    n = VALIDATION_ROWS
    add_validation(ws, f"B2:B{n}", "date", "between", "DATE(2000,1,1)", "DATE(2100,12,31)",
                   "Invalid date", "Enter Payment Date as a real date (dd-mm-yyyy).")
    add_validation(ws, f"F2:F{n}", "decimal", "greaterThan", "0", None,
                   "Invalid amount", "Amount Received must be a number greater than 0.")
    add_list_validation(ws, f"G2:G{n}", "=lstPaymentMode")
    add_list_validation(ws, f"I2:I{n}", "=lstPaymentStatus")
    ws.conditional_formatting.add(
        f"L2:L{n}", FormulaRule(formula=['AND($L2<>"",$L2<>"OK")'], fill=FILL_BAD))
    ws.conditional_formatting.add(
        f"A2:N{n}", FormulaRule(formula=['OR($I2="Reversed",$I2="Bounced")'], font=Font(color="808080", strike=True)))
    ws.freeze_panes = "D2"


# ---------------------------------------------------------------------------
# Loan Book
# ---------------------------------------------------------------------------
LB_INPUTS = [
    ("S.No", None, 7), ("CM ID", None, 12), ("Loan A/C", None, 12), ("Loan Type", None, 10),
    ("Lead Source", None, 16), ("CM Name", None, 24), ("Gender", None, 9), ("PAN No", None, 13),
    ("Login Date", FMT_DATE, 12), ("City", None, 13), ("State", None, 15), ("Employer Name", None, 24),
    ("CIBIL Score", "0", 9), ("Monthly Income", FMT_AMT, 12), ("Loan Sanctioned", FMT_AMT, 12),
    ("Sanction Date", FMT_DATE, 12), ("Disbursal Date", FMT_DATE, 12), ("Net Disb Amount", FMT_AMT, 12),
    ("PF Deduction", FMT_AMT, 11), ("GST Amt", FMT_AMT, 10), ("ROI (per day)", FMT_PCT2, 10),
    ("PF %", FMT_PCT, 8), ("Repayment Amount (Due)", FMT_AMT, 13), ("Tenure (Days)", "0", 9),
    ("Repayment Due Date", FMT_DATE, 12), ("AARSH Loan Number", None, 20),
]

FILTERS = [
    # (label, defined name, Loan Book column, dropdown source or None for free text)
    ("Disb Month", "fDisbMonth", "Disb Month", "=fltMonth"),
    ("Due Month", "fDueMonth", "Due Month", "=fltMonth"),
    ("CM ID", "fCMID", "CM ID", None),
    ("CM Name", "fCMName", "CM Name", None),
    ("Loan A/C", "fLoanAC", "Loan A/C", None),
    ("Loan Type", "fLoanType", "Loan Type", "=fltLoanType"),
    ("Lead Source", "fLeadSource", "Lead Source", None),
    ("State", "fState", "State", "=fltState"),
    ("City", "fCity", "City", None),
    ("Employer", "fEmployer", "Employer Name", None),
    ("Loan Cycle", "fLoanCycle", "Loan Cycle #", "=fltLoanCycle"),
    ("Status", "fStatus", "Status", "=fltStatus"),
    ("Closure Type", "fClosureType", "Closure Type", "=fltClosureType"),
    ("DPD Bucket", "fDPDBucket", "DPD Bucket", "=fltDPDBucket"),
    ("Data Check", "fDataCheck", "Data Check", "=fltDataCheck"),
]


def loan_book_columns():
    lan, cm = r("Loan A/C"), r("CM ID")
    disb, due, rep = r("Disbursal Date"), r("Repayment Due Date"), r("Repayment Amount (Due)")
    recv, rebate, last_pay = r("Total Received"), r("Rebate / Waiver"), r("Last Payment Date")
    status, outstanding, dpd, cycle = r("Status"), r("Outstanding"), r("DPD (as-on)"), r("Loan Cycle #")
    blank = f"AND({cm}=\"\",{lan}=\"\")"
    pay_crit = f"{c('Loan A/C', PM)},{lan},{c('Counted (1/0)', PM)},1"

    loan_cycle = (
        f"IF(OR({cm}=\"\",NOT(ISNUMBER({disb}))),\"\","
        f"COUNTIFS({c('CM ID')},{cm},{c('Disbursal Date')},\"<\"&{disb})"
        f"+COUNTIFS(INDEX({c('CM ID')},1):{cm},{cm},INDEX({c('Disbursal Date')},1):{disb},{disb}))"
    )
    disb_month = f"IF(ISNUMBER({disb}),DATE(YEAR({disb}),MONTH({disb}),1),\"\")"
    due_month = f"IF(ISNUMBER({due}),DATE(YEAR({due}),MONTH({due}),1),\"\")"
    total_recv = f"IF({lan}=\"\",\"\",SUMIFS({c('Amount Received', PM)},{pay_crit}))"
    maxifs = f"_xlfn.MAXIFS({c('Payment Date', PM)},{pay_crit})"
    last_payment = f"IF({lan}=\"\",\"\",IF({maxifs}=0,\"\",{maxifs}))"
    on_before = (
        f"IF(OR({lan}=\"\",NOT(ISNUMBER({due}))),\"\","
        f"SUMIFS({c('Amount Received', PM)},{pay_crit},{c('Payment Date', PM)},\"<=\"&{due}))"
    )
    after = (
        f"IF(OR({lan}=\"\",NOT(ISNUMBER({due}))),\"\","
        f"SUMIFS({c('Amount Received', PM)},{pay_crit},{c('Payment Date', PM)},\">\"&{due}))"
    )
    closed_flag = f"IF({lan}=\"\",\"\",IF(AND(N({rep})>0,N({recv})+N({rebate})>=N({rep})),1,0))"
    outstanding_f = f"IF({lan}=\"\",\"\",MAX(0,N({rep})-N({recv})-N({rebate})))"
    excess = f"IF({lan}=\"\",\"\",MAX(0,N({recv})+N({rebate})-N({rep})))"
    status_f = (
        f"IF({lan}=\"\",\"\",IF(AND(ISNUMBER({disb}),N({disb})>AsOnDate),\"Future\","
        f"IF({r('Closed Flag')}=1,\"Closed\","
        f"IF(AND(N({outstanding})>0,ISNUMBER({due}),AsOnDate>N({due})),\"Overdue\",\"Active\"))))"
    )
    closure = (
        f"IF({status}<>\"Closed\",\"\",IF(N({recv})=0,\"Other\","
        f"IF(AND(ISNUMBER({last_pay}),ISNUMBER({due}),N({last_pay})<N({due})),\"Pre-closed\","
        f"IF(N({rebate})=0,\"Regular\",IF(N({rebate})/N({rep})>SettlementThreshold,\"Settlement\",\"Waiver\")))))"
    )
    resolved = f"IF({lan}=\"\",\"\",IFERROR(INDEX(mapStatusResolved,MATCH({status},mapStatus,0)),0))"
    dpd_f = (
        f"IF({lan}=\"\",\"\",IF({status}=\"Closed\",0,"
        f"IF(OR({status}=\"Future\",NOT(ISNUMBER({due}))),\"\",MAX(0,AsOnDate-N({due})))))"
    )
    bucket = (
        f"IF({lan}=\"\",\"\",IF({status}=\"Closed\",\"Closed\",IF({status}=\"Future\",\"Future\","
        f"IF({dpd}=\"\",\"\",IF({dpd}=0,\"Current\",LOOKUP({dpd},lstDPDLower,lstDPDLabel))))))"
    )

    pan = r("PAN No")
    pan_ok = (
        f"IF(LEN({pan})<>10,FALSE,AND("
        f"SUMPRODUCT(--(ABS(CODE(MID(UPPER({pan}),{{1,2,3,4,5,10}},1))-77.5)<13))=6,"
        f"SUMPRODUCT(--ISNUMBER(--MID({pan},{{6,7,8,9}},1)))=4))"
    )

    def bad_num(col):
        ref = r(col)
        return f"OR(NOT(ISNUMBER({ref})),N({ref})<=0)"

    guarded = [
        "Loan Cycle #", "Disb Month", "Due Month", "Total Received", "Last Payment Date",
        "Received On/Before Due", "Received After Due", "Closed Flag", "Outstanding",
        "Excess Received", "Status", "Closure Type", "Matured / Resolved (1/0)", "DPD (as-on)", "DPD Bucket",
    ]
    formula_ok = "AND(" + ",".join(f"_xlfn.ISFORMULA({r(g)})" for g in guarded) + ")"

    msg = (
        f"IF({cm}=\"\",\"; Missing CM ID\",\"\")"
        f"&IF({lan}=\"\",\"; Missing Loan A/C\",\"\")"
        f"&IF({pan}=\"\",\"; Missing PAN\",IF({pan_ok},\"\",\"; Invalid PAN\"))"
        f"&IF(ISNUMBER({disb}),\"\",\"; Missing Disbursal Date\")"
        f"&IF(ISNUMBER({due}),\"\",\"; Missing Repayment Due Date\")"
        f"&IF(AND(ISNUMBER({disb}),ISNUMBER({due})),IF(N({due})<N({disb}),\"; Due Date before Disbursal\",\"\"),\"\")"
        f"&IF({bad_num('Tenure (Days)')},\"; Invalid Tenure\",\"\")"
        f"&IF({bad_num('ROI (per day)')},\"; Invalid ROI\",\"\")"
        f"&IF({bad_num('Loan Sanctioned')},\"; Invalid Loan Amount\",\"\")"
        f"&IF({bad_num('Repayment Amount (Due)')},\"; Invalid Repayment Amount\",\"\")"
        f"&IF(AND({lan}<>\"\",COUNTIF({c('Loan A/C')},{lan})>1),\"; Duplicate Loan A/C\",\"\")"
        f"&IF(AND({lan}<>\"\",COUNTIFS({c('Loan A/C', PM)},{lan},{c('Map Check', PM)},\"<>OK\")>0),\"; Payment Mapping Error\",\"\")"
        f"&IF(OR(AND({r('Loan Type')}=\"Repeat\",N({cycle})=1),AND({r('Loan Type')}=\"Fresh\",N({cycle})>1)),\"; Loan Type Mismatch\",\"\")"
        f"&IF(AND(ISNUMBER({outstanding}),N({outstanding})<0),\"; Negative Outstanding\",\"\")"
        f"&IF({formula_ok},\"\",\"; Formula Overwritten\")"
    )
    data_check = f"IF({blank},\"\",IFERROR(IF({msg}=\"\",\"OK\",MID({msg},3,1000)),\"Data Check Error\"))"

    filter_terms = []
    for _, fname, col, _ in FILTERS:
        if col == "Data Check":
            filter_terms.append(
                f"OR({fname}=\"All\",{fname}=\"\",AND({fname}=\"OK\",{r(col)}=\"OK\"),"
                f"AND({fname}=\"Errors\",{r(col)}<>\"OK\"))"
            )
        else:
            filter_terms.append(f"OR({fname}=\"All\",{fname}=\"\",{r(col)}={fname})")
    in_filter = f"IF({lan}=\"\",0,IF(AND({','.join(filter_terms)}),1,0))"

    cols = [{"name": n, "kind": "input", "fmt": f, "width": w} for n, f, w in LB_INPUTS]
    cols += [
        {"name": "Loan Cycle #", "kind": "formula", "formula": loan_cycle, "fmt": "0", "width": 8},
        {"name": "Disb Month", "kind": "formula", "formula": disb_month, "fmt": FMT_MONTH, "width": 10},
        {"name": "Due Month", "kind": "formula", "formula": due_month, "fmt": FMT_MONTH, "width": 10},
        {"name": "Total Received", "kind": "formula", "formula": total_recv, "fmt": FMT_AMT, "width": 12},
        {"name": "Last Payment Date", "kind": "formula", "formula": last_payment, "fmt": FMT_DATE, "width": 12},
        {"name": "Received On/Before Due", "kind": "formula", "formula": on_before, "fmt": FMT_AMT, "width": 12},
        {"name": "Received After Due", "kind": "formula", "formula": after, "fmt": FMT_AMT, "width": 12},
        {"name": "Closed Flag", "kind": "formula", "formula": closed_flag, "fmt": "0", "width": 8},
        {"name": "Rebate / Waiver", "kind": "manual", "fmt": FMT_AMT, "width": 11},
        {"name": "Outstanding", "kind": "formula", "formula": outstanding_f, "fmt": FMT_AMT, "width": 12},
        {"name": "Excess Received", "kind": "formula", "formula": excess, "fmt": FMT_AMT, "width": 11},
        {"name": "Status", "kind": "formula", "formula": status_f, "width": 10},
        {"name": "Closure Type", "kind": "formula", "formula": closure, "width": 11},
        {"name": "Matured / Resolved (1/0)", "kind": "formula", "formula": resolved, "fmt": "0", "width": 10},
        {"name": "DPD (as-on)", "kind": "formula", "formula": dpd_f, "fmt": "0", "width": 8},
        {"name": "DPD Bucket", "kind": "formula", "formula": bucket, "width": 10},
        {"name": "Data Check", "kind": "formula", "formula": data_check, "width": 30},
        {"name": "In Filter", "kind": "formula", "formula": in_filter, "fmt": "0", "width": 8},
    ]
    return cols


def build_loan_book(ws, rows):
    cols = loan_book_columns()
    build_table(ws, LB, cols, rows)
    n = VALIDATION_ROWS
    add_list_validation(ws, f"D2:D{n}", "=lstLoanType")
    add_list_validation(ws, f"G2:G{n}", "=lstGender")
    add_list_validation(ws, f"K2:K{n}", "=lstState")
    add_validation(ws, f"H2:H{n}", "textLength", "equal", "10", None, "Invalid PAN", "PAN must be 10 characters (e.g. ABCDE1234F).")
    for col in ("I", "P", "Q", "Y"):
        add_validation(ws, f"{col}2:{col}{n}", "date", "between", "DATE(2000,1,1)", "DATE(2100,12,31)",
                       "Invalid date", "Enter a real date (dd-mm-yyyy), not text.")
    add_validation(ws, f"M2:M{n}", "whole", "between", "0", "900", "Invalid CIBIL", "CIBIL Score must be 0-900.")
    for col in ("N", "O", "R", "S", "T", "W", "AI"):
        add_validation(ws, f"{col}2:{col}{n}", "decimal", "greaterThanOrEqual", "0", None,
                       "Invalid amount", "Enter a numeric amount (0 or more).")
    add_validation(ws, f"U2:U{n}", "decimal", "between", "0", "1", "Invalid ROI", "ROI per day as a decimal/percent, e.g. 0.01 or 1%.")
    add_validation(ws, f"V2:V{n}", "decimal", "between", "0", "1", "Invalid PF %", "PF % as a percent, e.g. 10%.")
    add_validation(ws, f"X2:X{n}", "whole", "between", "1", "3650", "Invalid tenure", "Tenure must be whole days greater than 0.")

    ws.conditional_formatting.add(f"A2:AR{n}", FormulaRule(formula=['$AL2="Overdue"'], fill=FILL_OVERDUE))
    ws.conditional_formatting.add(f"AQ2:AQ{n}", FormulaRule(formula=['AND($AQ2<>"",$AQ2<>"OK")'], fill=FILL_BAD, font=Font(bold=True, color="9C0006")))
    ws.conditional_formatting.add(f"AL2:AL{n}", FormulaRule(formula=['$AL2="Closed"'], font=Font(bold=True, color="006100")))
    ws.conditional_formatting.add(f"AL2:AL{n}", FormulaRule(formula=['$AL2="Overdue"'], font=Font(bold=True, color="9C0006")))
    ws.freeze_panes = "D2"


# ---------------------------------------------------------------------------
# MIS Dashboard
# ---------------------------------------------------------------------------
def build_dashboard(wb, ws):
    def lbsum(col, *crit):
        extra = "".join(f",{x}" for x in crit)
        return f"SUMIFS({c(col)},{c('In Filter')},1{extra})"

    def lbcount(*crit):
        extra = "".join(f",{x}" for x in crit)
        return f"COUNTIFS({c('In Filter')},1{extra})"

    ws["A1"] = "Loan Book MIS Dashboard"
    ws["A1"].font = TITLE_FONT
    ws["A2"] = "As-On Date"
    ws["A2"].font = DARK_BOLD
    ws["B2"] = "=AsOnDate"
    ws["B2"].number_format = FMT_DATE
    ws["B2"].font = Font(bold=True, color="C00000")
    ws["D2"] = "Change As-On Date in Masters!B3. Filters: pick or type a value; All = no filter."
    ws["D2"].font = Font(italic=True, color="595959")

    # Filters
    section(ws, "A4", "FILTERS")
    ws["B4"].fill = FILL_SECTION
    for i, (label, fname, _, source) in enumerate(FILTERS, start=5):
        ws[f"A{i}"] = label
        ws[f"A{i}"].fill = FILL_LABEL
        ws[f"A{i}"].border = BOX
        cell = ws[f"B{i}"]
        cell.value = "All"
        cell.fill = FILL_PARAM
        cell.border = BOX
        cell.font = Font(bold=True)
        if label in ("Disb Month", "Due Month"):
            cell.number_format = FMT_MONTH
        add_name(wb, fname, f"'MIS Dashboard'!$B${i}")
        if source:
            add_list_validation(ws, f"B{i}", source, strict=False)
        else:
            dv = DataValidation(type="custom", formula1="TRUE", allow_blank=True)
            dv.promptTitle, dv.prompt, dv.showInputMessage = label, "Type the exact value, or All for no filter.", True
            dv.add(f"B{i}")
            ws.add_data_validation(dv)

    # Data quality (unfiltered)
    dq_row = 6 + len(FILTERS)
    section(ws, f"A{dq_row}", "DATA QUALITY (unfiltered)")
    ws[f"B{dq_row}"].fill = FILL_SECTION
    dq = [
        ("Loans in Loan Book", f"COUNTIF({c('Loan A/C')},\"?*\")", "0"),
        ("Loans failing Data Check", f"COUNTIFS({c('Data Check')},\"<>OK\",{c('Data Check')},\"?*\")", "0"),
        ("Payments with Map Check errors", f"COUNTIFS({c('Map Check', PM)},\"<>OK\",{c('Map Check', PM)},\"?*\")", "0"),
        ("Amount in mis-mapped payments", f"SUMIFS({c('Amount Received', PM)},{c('Map Check', PM)},\"<>OK\",{c('Map Check', PM)},\"?*\")", FMT_AMT),
        ("Reversed / Bounced payments", f"COUNTIF({c('Payment Status', PM)},\"Reversed\")+COUNTIF({c('Payment Status', PM)},\"Bounced\")", "0"),
        ("Payments dated after As-On Date", f"COUNTIF({c('Payment Date', PM)},\">\"&AsOnDate)", "0"),
    ]
    for i, (label, formula, fmt) in enumerate(dq, start=dq_row + 1):
        ws[f"A{i}"] = label
        ws[f"A{i}"].fill = FILL_LABEL
        ws[f"A{i}"].border = BOX
        ws[f"B{i}"] = "=" + formula
        ws[f"B{i}"].number_format = fmt
        ws[f"B{i}"].border = BOX
    ws.conditional_formatting.add(
        f"B{dq_row + 2}:B{dq_row + 4}", FormulaRule(formula=[f"B{dq_row + 2}>0"], fill=FILL_BAD))

    def metric_block(col_label, col_value, title, items, start=4):
        section(ws, f"{col_label}{start}", title)
        ws[f"{col_value}{start}"].fill = FILL_SECTION
        for i, (label, formula, fmt) in enumerate(items, start=start + 1):
            ws[f"{col_label}{i}"] = label
            ws[f"{col_label}{i}"].fill = FILL_LABEL
            ws[f"{col_label}{i}"].border = BOX
            ws[f"{col_value}{i}"] = "=" + formula
            ws[f"{col_value}{i}"].number_format = fmt
            ws[f"{col_value}{i}"].border = BOX
            ws[f"{col_value}{i}"].font = Font(bold=True)

    matured = f"{c('Repayment Due Date')},\"<=\"&AsOnDate"
    metric_block("D", "E", "LOAN METRICS", [
        ("Total Loans", lbcount(), "0"),
        ("Fresh Loans", lbcount(f"{c('Loan Type')},\"Fresh\""), "0"),
        ("Repeat Loans", lbcount(f"{c('Loan Type')},\"Repeat\""), "0"),
        ("Total Sanctioned Amount", lbsum("Loan Sanctioned"), FMT_AMT),
        ("Total Net Disbursed Amount", lbsum("Net Disb Amount"), FMT_AMT),
        ("Total Repayment Due", lbsum("Repayment Amount (Due)"), FMT_AMT),
        ("Total Received", lbsum("Total Received"), FMT_AMT),
        ("Total Outstanding", lbsum("Outstanding"), FMT_AMT),
        ("Total Rebate / Waiver", lbsum("Rebate / Waiver"), FMT_AMT),
        ("Total Excess Received", lbsum("Excess Received"), FMT_AMT),
    ])
    metric_block("G", "H", "COLLECTION METRICS", [
        ("Collection % (matured loans, due <= As-On)",
         f"IFERROR(({lbsum('Total Received', matured)}+{lbsum('Rebate / Waiver', matured)})/{lbsum('Repayment Amount (Due)', matured)},0)", FMT_PCT2),
        ("Collection % (all loans)",
         f"IFERROR(({lbsum('Total Received')}+{lbsum('Rebate / Waiver')})/{lbsum('Repayment Amount (Due)')},0)", FMT_PCT2),
        ("Amount Received On/Before Due", lbsum("Received On/Before Due"), FMT_AMT),
        ("Amount Received After Due", lbsum("Received After Due"), FMT_AMT),
        ("Closed Loans", lbcount(f"{c('Status')},\"Closed\""), "0"),
        ("Active Loans", lbcount(f"{c('Status')},\"Active\""), "0"),
        ("Overdue Loans", lbcount(f"{c('Status')},\"Overdue\""), "0"),
        ("Pre-closed Loans", lbcount(f"{c('Closure Type')},\"Pre-closed\""), "0"),
        ("Future Loans (disbursal after As-On)", lbcount(f"{c('Status')},\"Future\""), "0"),
    ])

    # DPD metrics
    section(ws, "J4", "DPD METRICS")
    for col in ("K", "L"):
        ws[f"{col}4"].fill = FILL_SECTION
    for col, header in (("J", "DPD Bucket"), ("K", "Loans"), ("L", "Outstanding")):
        ws[f"{col}5"] = header
        style_header(ws[f"{col}5"], FILL_FORMULA)
    dpd_rows = [("Current / Closed", ["Current", "Closed"])] + [(f"{b} DPD", [b]) for _, b in DPD_BUCKETS] \
        + [("Future (not disbursed)", ["Future"])]
    for i, (label, buckets) in enumerate(dpd_rows, start=6):
        ws[f"J{i}"] = label
        ws[f"J{i}"].fill = FILL_LABEL
        ws[f"K{i}"] = "=" + "+".join(lbcount(f"{c('DPD Bucket')},\"{b}\"") for b in buckets)
        ws[f"L{i}"] = "=" + "+".join(lbsum("Outstanding", f"{c('DPD Bucket')},\"{b}\"") for b in buckets)
        ws[f"K{i}"].number_format, ws[f"L{i}"].number_format = "0", FMT_AMT
        for col in "JKL":
            ws[f"{col}{i}"].border = BOX
    total_row = 6 + len(dpd_rows)
    ws[f"J{total_row}"] = "Total"
    ws[f"K{total_row}"] = f"=SUM(K6:K{total_row - 1})"
    ws[f"L{total_row}"] = f"=SUM(L6:L{total_row - 1})"
    ws[f"K{total_row}"].number_format, ws[f"L{total_row}"].number_format = "0", FMT_AMT
    for col in "JKL":
        ws[f"{col}{total_row}"].font = DARK_BOLD
        ws[f"{col}{total_row}"].border = BOX
        ws[f"{col}{total_row}"].fill = FILL_LABEL

    # Monthly MIS
    m_title = dq_row + len(dq) + 3
    section(ws, f"A{m_title}", "MONTHLY MIS (respects all filters)")
    hdr = m_title + 2
    first = hdr + 1
    last = first + MONTHS_IN_MIS - 1

    def month_block(start_col, title, headers, row_formulas, fmts):
        start_idx = ws[f"{start_col}1"].column
        ws.cell(row=hdr - 1, column=start_idx, value=title).font = DARK_BOLD
        for j, h in enumerate(headers):
            style_header(ws.cell(row=hdr, column=start_idx + j, value=h), FILL_FORMULA)
        for k in range(MONTHS_IN_MIS):
            row = first + k
            month_cell = ws.cell(row=row, column=start_idx, value=f"=INDEX(lstMonths,{k + 1})")
            month_cell.number_format = FMT_MONTH
            month_cell.border = BOX
            mref = f"${get_column_letter(start_idx)}{row}"
            for j, fn in enumerate(row_formulas, start=1):
                cell = ws.cell(row=row, column=start_idx + j, value="=" + fn(mref))
                cell.number_format = fmts[j - 1]
                cell.border = BOX
        tot = last + 1
        ws.cell(row=tot, column=start_idx, value="Total").font = DARK_BOLD
        for j in range(1, len(row_formulas) + 1):
            letter = get_column_letter(start_idx + j)
            cell = ws.cell(row=tot, column=start_idx + j, value=f"=SUM({letter}{first}:{letter}{last})")
            cell.number_format = fmts[j - 1]
            cell.font = DARK_BOLD
        for j in range(len(headers)):
            ws.cell(row=tot, column=start_idx + j).fill = FILL_LABEL
            ws.cell(row=tot, column=start_idx + j).border = BOX

    def loan_month_formulas(month_col):
        def crit(m):
            return f"{c(month_col)},{m}"
        return [
            lambda m: lbcount(crit(m)),
            lambda m: lbsum("Net Disb Amount", crit(m)),
            lambda m: lbsum("Repayment Amount (Due)", crit(m)),
            lambda m: lbsum("Total Received", crit(m)),
            lambda m: lbsum("Outstanding", crit(m)),
            lambda m: lbcount(crit(m), f"{c('Status')},\"Closed\""),
            lambda m: lbcount(crit(m), f"{c('Status')},\"Overdue\""),
        ]

    loan_fmts = ["0", FMT_AMT, FMT_AMT, FMT_AMT, FMT_AMT, "0", "0"]
    month_block("A", "By Disbursal Month",
                ["Disb Month", "Loans Disbursed", "Net Disbursed", "Repayment Due", "Collected", "Outstanding", "Closed", "Overdue"],
                loan_month_formulas("Disb Month"), loan_fmts)
    month_block("J", "By Due Month",
                ["Due Month", "Loans Due", "Net Disbursed", "Repayment Due", "Collected", "Outstanding", "Closed", "Overdue"],
                loan_month_formulas("Due Month"), loan_fmts)

    pay_crit = f"{c('Counted (1/0)', PM)},1,{c('In Filter', PM)},1"
    month_block("S", "By Collection Month (payment date)",
                ["Collection Month", "Amount Collected", "Payments", "Loans Closed (last payment in month)"],
                [
                    lambda m: f"SUMIFS({c('Amount Received', PM)},{c('Collection Month', PM)},{m},{pay_crit})",
                    lambda m: f"COUNTIFS({c('Collection Month', PM)},{m},{pay_crit})",
                    lambda m: lbcount(f"{c('Status')},\"Closed\"", f"{c('Last Payment Date')},\">=\"&{m}",
                                      f"{c('Last Payment Date')},\"<\"&EDATE({m},1)"),
                ],
                [FMT_AMT, "0", "0"])

    widths = {"A": 30, "B": 16, "C": 14, "D": 30, "E": 16, "F": 14, "G": 38, "H": 16, "I": 2,
              "J": 22, "K": 12, "L": 14, "M": 14, "N": 14, "O": 14, "P": 14, "Q": 12, "R": 2,
              "S": 16, "T": 16, "U": 12, "V": 18}
    for col, w in widths.items():
        ws.column_dimensions[col].width = w
    ws.row_dimensions[hdr].height = 32
    ws.freeze_panes = "A3"


# ---------------------------------------------------------------------------
# Sample data (spec example row)
# ---------------------------------------------------------------------------
SAMPLE_LOANS = [{
    "S.No": 21, "CM ID": "CUS000036", "Loan A/C": "LAN000011", "Loan Type": "Fresh",
    "Lead Source": "Ashok Kumar", "CM Name": "MANIKANDAN SELVARAJ", "Gender": "Male",
    "PAN No": "CJRPM7060E", "Login Date": date(2026, 8, 15), "City": "Pune", "State": "Maharashtra",
    "Employer Name": "Easebuzz private limited", "CIBIL Score": 510, "Monthly Income": 155400,
    "Loan Sanctioned": 30000, "Sanction Date": date(2026, 8, 15), "Disbursal Date": date(2026, 8, 15),
    "Net Disb Amount": 26460, "PF Deduction": 3000, "GST Amt": 540, "ROI (per day)": 0.01, "PF %": 0.10,
    "Repayment Amount (Due)": 36600, "Tenure (Days)": 22, "Repayment Due Date": date(2026, 9, 6),
    "AARSH Loan Number": "AFCDILSAL 7900029", "Rebate / Waiver": 600,
}]
SAMPLE_PAYMENTS = [{
    "Payment ID": "PAY000001", "Payment Date": date(2026, 9, 4), "Loan A/C": "LAN000011",
    "AARSH Loan Number": "AFCDILSAL 7900029", "CM ID": "CUS000036", "Amount Received": 36000,
    "Payment Mode": "UPI", "Reference/UTR": "UTR000000001", "Payment Status": "Valid",
    "Remarks": "Pre-closure payment",
}]


def build(output=OUTPUT, loans=SAMPLE_LOANS, payments=SAMPLE_PAYMENTS):
    wb = Workbook()
    ws_lb = wb.active
    ws_lb.title = "Loan Book"
    ws_pm = wb.create_sheet("Payments")
    ws_db = wb.create_sheet("MIS Dashboard")
    ws_ms = wb.create_sheet("Masters")

    build_masters(wb, ws_ms)
    build_payments(ws_pm, payments)
    build_loan_book(ws_lb, loans)
    build_dashboard(wb, ws_db)

    ws_lb.sheet_properties.tabColor = "1F4E79"
    ws_pm.sheet_properties.tabColor = "2E75B6"
    ws_db.sheet_properties.tabColor = "548235"
    ws_ms.sheet_properties.tabColor = "808080"
    wb.calculation.fullCalcOnLoad = True

    output.parent.mkdir(parents=True, exist_ok=True)
    wb.save(output)
    return output


if __name__ == "__main__":
    print(f"Written: {build()}")
