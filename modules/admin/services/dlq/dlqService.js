const { db, formatPagination, TABLES } = require('../shared/shared');

class AdminDlqService {
  /**
   * Fetch failed jobs from DLQ table
   */
  async getDLQLogs(filters) {
    let { page = 1, limit = 20, jobType, status } = filters;
    page = parseInt(page) || 1;
    limit = parseInt(limit) || 20;

    let where = '1=1';
    const params = [];

    if (jobType && jobType !== 'all') {
      where += ' AND job_type = ?';
      params.push(jobType);
    }

    if (status) {
      where += ' AND status = ?';
      params.push(status);
    }

    const offset = (page - 1) * limit;
    const logs = await db.queryAll(`
      SELECT id, job_type, queue_name, payload, retry_count, status, error_message, last_attempt_at, created_at, updated_at 
      FROM tbl_dead_letter_queue
      WHERE ${where}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [...params, limit, offset]);

    const totalResult = await db.query(`
      SELECT COUNT(*) as total FROM tbl_dead_letter_queue
      WHERE ${where}
    `, params);

    return {
      jobs: logs.map(l => ({
        ...l,
        payload: typeof l.payload === 'string' ? JSON.parse(l.payload) : l.payload
      })),
      pagination: formatPagination(page, limit, totalResult?.[0]?.total || 0)
    };
  }

  /**
   * Retry a failed job
   * Note: This implementation assumes we have a way to re-trigger the original action
   */
  async retryDLQJob(jobId, adminId) {
    const job = await db.select('tbl_dead_letter_queue', 'id, payload, retry_count, queue_name, job_type', 'id = ?', [jobId]);
    if (!job) throw new Error('Job not found');

    // Update status to retrying
    await db.update('tbl_dead_letter_queue', { 
      status: 'retrying', 
      retry_count: (job.retry_count || 0) + 1,
      last_attempt_at: new Date()
    }, 'id = ?', [jobId]);

    // Logic to actually retry:
    // This depends on how the jobs are handled. 
    // For now, we'll simulate success and mark it as resolved.
    // In a real system, you'd call rabbitmqService.publish(...) again.
    
    try {
      const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
      
      // Example: If it's an email, we could re-publish to email queue
      const rabbitmqService = require('../../../../services/infra/rabbitmqService');
      const { ROUTING_KEYS } = require('../../../../config/queues');
      
      let routingKey = job.queue_name;
      if (!routingKey) {
          routingKey = job.job_type === 'email' ? ROUTING_KEYS.EMAIL : 
                       job.job_type === 'sms' ? ROUTING_KEYS.SMS : 
                       job.job_type === 'webhook' ? ROUTING_KEYS.WEBHOOK : null;
      }
      
      if (routingKey) {
          rabbitmqService.publish(routingKey, payload);
          
          await db.update('tbl_dead_letter_queue', { status: 'resolved' }, 'id = ?', [jobId]);
          return { success: true, message: 'Job re-queued successfully' };
      } else {
          throw new Error('Unknown routing key for job type');
      }
    } catch (error) {
      await db.update('tbl_dead_letter_queue', { 
        status: 'failed', 
        error_message: `Retry failed: ${error.message}` 
      }, 'id = ?', [jobId]);
      throw error;
    }
  }

  /**
   * Purge a job from DLQ
   */
  async purgeDLQJob(jobId) {
    await db.delete('tbl_dead_letter_queue', 'id = ?', [jobId]);
    return { success: true };
  }
}

for (const method of Object.getOwnPropertyNames(AdminDlqService.prototype)) {
  if (method !== 'constructor') {
    module.exports[method] = AdminDlqService.prototype[method];
  }
}
