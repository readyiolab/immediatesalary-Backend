# First 15 Minutes — Security Incident Wallet Card

Print / pin in Slack `#security-incidents`. Every employee should know this.

---

## If you suspect a security problem RIGHT NOW

### Minute 0–2 — Stop the bleeding (do not investigate alone)

1. **Do not** click further suspicious links or download “fix tools.”
2. **Do not** tip off an attacker (no “is this you?” replies on odd payment emails).
3. If funds may leave incorrectly: tell **Operations** to pause punches / disbursal sheet **immediately**.

### Minute 2–5 — Notify

Message or call (in order until someone answers):

1. **IR Lead / CTO** — _________________
2. **DevOps / Infra** — _________________
3. **Compliance** — _________________

Slack: `#security-incidents` with:

```
SUSPECTED INCIDENT
When: <time>
What I saw: <1–2 sentences>
Systems: admin / customer app / email / AWS / other
My name / role:
Urgent funds risk: YES/NO
```

### Minute 5–15 — Preserve & wait for IR Lead

- Leave devices on if ransomware suspected (do not power-cycle unless IR Lead says).
- Screenshot the evidence (email headers, admin screen, error).
- If **your** password may be stolen: from a **different** device, change password / ask IR Lead to revoke sessions.
- Do not post customer PII in the channel beyond what is needed.

---

## Common scenarios (cheat sheet)

| You see… | Do this first |
|----------|----------------|
| Ransom note / encrypted files | Unplug network if possible; call IR Lead; do not pay |
| Phishing email asking to change bank / UTR | Do not comply; Operations freeze; notify IR + Finance (crime cover) |
| Admin login you did not make (audit UI) | Revoke sessions on Security page; call IR Lead |
| S3 / document link public by mistake | IR Lead + Eng revoke + Block Public Access check |
| Digitap/webhook abuse | Eng rotate secrets; block IPs |

Full policy: [INCIDENT_RESPONSE_POLICY.md](./INCIDENT_RESPONSE_POLICY.md)
