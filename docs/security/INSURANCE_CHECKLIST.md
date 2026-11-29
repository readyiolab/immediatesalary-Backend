# Cyber & Crime Insurance Checklist (Items 12–13)

**Owner:** Finance / Leadership (broker engagement)  
**Engineering contact:** CTO (provides stack summary from [TECHNOLOGY_INVENTORY.md](./TECHNOLOGY_INVENTORY.md))  
**Goal:** Bind cover ASAP; store Certificates of Insurance (CoI) with GRC.

Engineering cannot bind policies. This checklist is the actionable work order for Finance.

---

## Item 12 — Cyber insurance

### Minimum cover to request

- [ ] First-party breach response (forensics, notification, credit monitoring)
- [ ] Business interruption / extra expense after a cyber event
- [ ] Third-party liability (customer/partner claims)
- [ ] Ransomware / extortion (with clear wait-period and law-enforcement rules)
- [ ] Regulatory defense / fines where insurable under Indian law
- [ ] Vendor / cloud failure sublimit awareness (AWS, Digitap, SMS, payment)

### Underwriting pack to send the broker

- [ ] Technology inventory (this repo)
- [ ] IR policy + first-15-minutes runbook
- [ ] MFA/2FA for staff admin (STAFF_2FA.md)
- [ ] Backup / BCP summary (hosting + RDS snapshots)
- [ ] Prior incidents / claims history (if any)

### After bind

- [ ] File CoI + policy schedule in GRC drive (path: `GRC/Insurance/Cyber/`)
- [ ] Calendar renewal 60 days before expiry
- [ ] Align IR vendor panel with insurer-approved responders
- [ ] Note claim notification SLA (often 24–72 hours)

---

## Item 13 — Crime insurance (critical for lending)

**Why separate from cyber:** Losses from social engineering, fraudulent disbursement instructions, mule accounts steered by staff manipulation, and funds-transfer fraud are typically **commercial crime / social engineering**, not cyber liability.

### Minimum cover to request

- [ ] Employee dishonesty / fidelity
- [ ] Social engineering / fraudulent instruction (email/voice/chat)
- [ ] Funds transfer fraud (bank account change / wrong beneficiary)
- [ ] Computer fraud where it overlaps (confirm wording with broker)
- [ ] Sublimits adequate vs average daily disbursement volume

### Map to Immediate Salary LOS scenarios

| Scenario | Prefer cover |
|----------|----------------|
| Staff tricked into changing disbursal bank after e-mandate | Crime / social engineering |
| Credential stuffing of admin → unauthorized punch | Cyber (+ crime if funds leave) |
| Customer mule / PAN reuse (app fraud) | Often **not** insured; rely on fraud controls |
| Ransomware encrypts EC2 | Cyber |

### After bind

- [ ] File CoI under `GRC/Insurance/Crime/`
- [ ] Brief Operations + Credit Managers: “suspicious payment instruction → freeze + escalate (IR + crime claim clock)”
- [ ] Annual tabletop includes one social-engineering disbursement scenario ([IR_TRAINING_AND_TABLETOP.md](./IR_TRAINING_AND_TABLETOP.md))

---

## Sign-off

| Item | Broker | Policy # | Effective | Expiry | CoI filed |
|------|--------|----------|-----------|--------|-----------|
| Cyber | | | | | ☐ |
| Crime | | | | | ☐ |

Finance lead: _________________ Date: _________
