/**
 * PM2 ecosystem — Immediate Salary (isolated on shared EC2)
 *
 * Do NOT use fintech-* or lmendigo-* names — those belong to other brands on the same host.
 * Production PORT must be 5002 (5000=fintech, 5001=lmendigo).
 *
 * Start:  npm run pm2:start
 * Reload: npm run pm2:reload
 */
const LOG_DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss Z';

const IGNORE_WATCH = [
  'node_modules',
  'logs',
  '.git',
  'uploads',
  'tmp',
  'temp',
  'coverage',
  'uploads/document-zips',
  '*.log',
];

const enableWatch = process.env.PM2_WATCH === '1';

const productionEnv = {
  NODE_ENV: 'production',
  PORT: 5002,
  LOG_LEVEL: 'info',
  CACHE_ENABLED: 'true',
  // Fail-open for CRIF Credit Analytics in production PM2; credentials still come from .env
  DIGITAP_CREDIT_LIVE_ENABLED: 'true',
};

const developmentEnv = {
  NODE_ENV: 'development',
  PORT: 5002,
};

module.exports = {
  apps: [
    {
      name: 'immediatesalary-api',
      script: 'index.js',
      cwd: __dirname,

      exec_mode: 'fork',
      instances: 1,

      autorestart: true,
      watch: enableWatch,
      ignore_watch: IGNORE_WATCH,

      env: developmentEnv,
      env_production: productionEnv,

      max_memory_restart: '400M',
      node_args: '--max-old-space-size=384',

      out_file: './logs/output.log',
      error_file: './logs/error.log',
      log_file: './logs/combined.log',
      merge_logs: true,
      log_date_format: LOG_DATE_FORMAT,

      wait_ready: true,
      listen_timeout: 10000,
      kill_timeout: 15000,

      min_uptime: '30s',
      max_restarts: 5,
      restart_delay: 1000,
      cron_restart: '0 3 * * *',

      treekill: true,
      source_map_support: false,
    },
    {
      name: 'immediatesalary-workers',
      script: 'startWorkers.js',
      cwd: __dirname,

      exec_mode: 'fork',
      instances: 1,

      autorestart: true,
      watch: enableWatch,
      ignore_watch: IGNORE_WATCH,
      max_memory_restart: '500M',

      env: developmentEnv,
      env_production: productionEnv,

      out_file: './logs/workers-output.log',
      error_file: './logs/workers-error.log',
      log_file: './logs/workers-combined.log',
      merge_logs: true,
      log_date_format: LOG_DATE_FORMAT,

      kill_timeout: 5000,
      min_uptime: '10s',
      max_restarts: 10,
    },
    {
      name: 'immediatesalary-scheduler-morning',
      script: 'scripts/daily_scheduler.js',
      cwd: __dirname,

      exec_mode: 'fork',
      instances: 1,

      autorestart: false,
      watch: false,
      ignore_watch: IGNORE_WATCH,
      cron_restart: '0 10 * * *',

      env: { ...developmentEnv, SCHEDULER_SLOT: 'morning' },
      env_production: { ...productionEnv, SCHEDULER_SLOT: 'morning' },

      out_file: './logs/scheduler-output.log',
      error_file: './logs/scheduler-error.log',
      log_file: './logs/scheduler.log',
      log_date_format: LOG_DATE_FORMAT,
    },
    {
      name: 'immediatesalary-scheduler-evening',
      script: 'scripts/daily_scheduler.js',
      cwd: __dirname,

      exec_mode: 'fork',
      instances: 1,

      autorestart: false,
      watch: false,
      ignore_watch: IGNORE_WATCH,
      cron_restart: '0 18 * * *',

      env: { ...developmentEnv, SCHEDULER_SLOT: 'evening' },
      env_production: { ...productionEnv, SCHEDULER_SLOT: 'evening' },

      out_file: './logs/scheduler-evening-output.log',
      error_file: './logs/scheduler-evening-error.log',
      log_file: './logs/scheduler-evening.log',
      log_date_format: LOG_DATE_FORMAT,
    },
    {
      name: 'immediatesalary-telecaller-sla',
      script: 'scripts/telecaller_sla_scheduler.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      autorestart: false,
      watch: false,
      ignore_watch: IGNORE_WATCH,
      cron_restart: '*/15 * * * *',
      env: developmentEnv,
      env_production: productionEnv,
      out_file: './logs/telecaller-sla-output.log',
      error_file: './logs/telecaller-sla-error.log',
      log_file: './logs/telecaller-sla.log',
      log_date_format: LOG_DATE_FORMAT,
    },
  ],
};
