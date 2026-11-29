# Immediate Salary — EC2 fresh deploy (shared host)

**Do not touch:** `fintech-*`, `lmendigo-*`, `autodialer-*`, `lendigo-website`, `lmendigo-website-root`.

| Item | Value |
|------|--------|
| Path | `/var/www/ImmediateSalary/` |
| API port | `5002` |
| PM2 | `immediatesalary-api`, `immediatesalary-workers`, … |
| DB | `ImmediateDB` (new schema) |
| App | `https://loan.immediatesalary.com` |
| API | `https://api.immediatesalary.com` |

## 1. Create database (RDS)

```sql
CREATE DATABASE ImmediateDB CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

## 2. Clone

```bash
sudo mkdir -p /var/www/ImmediateSalary
sudo chown ubuntu:ubuntu /var/www/ImmediateSalary
cd /var/www/ImmediateSalary
git clone https://github.com/readyiolab/immediatesalary-Backend.git ImmediateSalary-Backend
git clone https://github.com/readyiolab/immediatesalary-Frontend.git ImmediateSalary-Frontend
```

## 3. Backend .env + migrate

```bash
cd /var/www/ImmediateSalary/ImmediateSalary-Backend
cp .env.example .env
# Edit .env: PORT=5002, DB_NAME=ImmediateDB, Digio, Razorpay, secrets (see .env.example)
npm run rds:ca-bundle
npm run ci:prod
npm run prod:migrate
npm run prod:fresh-seed
npm run bre:deploy
```

## 4. Nginx (new vhosts only)

Use snippets in `docs/nginx-api-snippet.conf` and `docs/nginx-frontend-snippet.conf`.  
Then: `sudo nginx -t && sudo systemctl reload nginx`  
Certbot: `loan.immediatesalary.com` and `api.immediatesalary.com`.

## 5. Frontend build

```bash
cd /var/www/ImmediateSalary/ImmediateSalary-Frontend
npm ci && npm run build
test -f dist/index.html
```

## 6. PM2 (only new apps)

```bash
cd /var/www/ImmediateSalary/ImmediateSalary-Backend
mkdir -p logs
pm2 start ecosystem.config.js --env production
pm2 save
pm2 status
# Confirm fintech-* and lmendigo-* still online and unchanged
```

## 7. Webhooks

- Digio: `https://api.immediatesalary.com/api/v1/kyc/digio/webhook`
- Razorpay: `https://api.immediatesalary.com/api/v1/payment/razorpay/webhook`
