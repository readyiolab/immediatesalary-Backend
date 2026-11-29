/**
 * RabbitMQ Connection Manager
 * Handles connection, reconnection, channel management, and exchange/queue setup.
 */

const amqp = require('amqplib');
const { EXCHANGES, QUEUES, ROUTING_KEYS, RETRY_CONFIG } = require('./queues');

const parseEnvNumber = (key, fallback) => {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

class RabbitMQConnection {
  constructor() {
    this.connection = null;
    this.channel = null;
    this.isConnected = false;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = parseEnvNumber('RABBITMQ_RECONNECT_MAX_ATTEMPTS', 10);
    this.reconnectDelay = parseEnvNumber('RABBITMQ_RECONNECT_BASE_DELAY_MS', 5000);
    this.reconnectMaxDelay = parseEnvNumber('RABBITMQ_RECONNECT_MAX_DELAY_MS', 60000);
    this.reconnectJitter = parseEnvNumber('RABBITMQ_RECONNECT_JITTER', 0.3);
    this.url = null;
  }

  /**
   * Connect to RabbitMQ and set up exchanges/queues
   */
  async connect(url) {
    this.url = url || process.env.RABBITMQ_URL || 'amqp://localhost:5672';

    try {
      console.log(`[RabbitMQ] Connecting to ${this.url.replace(/\/\/.*@/, '//***@')}...`);

      this.connection = await amqp.connect(this.url);
      this.channel = await this.connection.createChannel();

      // Set prefetch (how many messages a worker processes at once)
      await this.channel.prefetch(RETRY_CONFIG.PREFETCH_COUNT);

      // Declare exchanges
      await this.channel.assertExchange(EXCHANGES.MAIN, 'direct', { durable: true });
      await this.channel.assertExchange(EXCHANGES.DLX, 'direct', { durable: true });

      // Declare dead-letter queue
      await this.channel.assertQueue(QUEUES.DEAD_LETTER, {
        durable: true,
        arguments: { 'x-message-ttl': 7 * 24 * 60 * 60 * 1000 } // 7 day TTL
      });
      await this.channel.bindQueue(QUEUES.DEAD_LETTER, EXCHANGES.DLX, ROUTING_KEYS.DLQ);

      // Declare main queues (with DLX routing)
      const dlxArgs = {
        'x-dead-letter-exchange': EXCHANGES.DLX,
        'x-dead-letter-routing-key': ROUTING_KEYS.DLQ
      };

      await this.channel.assertQueue(QUEUES.NOTIFICATION_EMAIL, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.NOTIFICATION_EMAIL, EXCHANGES.MAIN, ROUTING_KEYS.EMAIL);

      await this.channel.assertQueue(QUEUES.NOTIFICATION_SMS, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.NOTIFICATION_SMS, EXCHANGES.MAIN, ROUTING_KEYS.SMS);

      await this.channel.assertQueue(QUEUES.AUDIT_EVENTS, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.AUDIT_EVENTS, EXCHANGES.MAIN, ROUTING_KEYS.EVENT);

      await this.channel.assertQueue(QUEUES.ESIGN_TASK, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.ESIGN_TASK, EXCHANGES.MAIN, ROUTING_KEYS.ESIGN_INITIATE);

      await this.channel.assertQueue(QUEUES.BANK_ANALYSIS_TASK, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.BANK_ANALYSIS_TASK, EXCHANGES.MAIN, ROUTING_KEYS.BANK_ANALYSIS);

      await this.channel.assertQueue(QUEUES.BULK_PUNCH, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.BULK_PUNCH, EXCHANGES.MAIN, ROUTING_KEYS.BULK_PUNCH);

      await this.channel.assertQueue(QUEUES.DOCUMENT_ZIP, { durable: true, arguments: dlxArgs });
      await this.channel.bindQueue(QUEUES.DOCUMENT_ZIP, EXCHANGES.MAIN, ROUTING_KEYS.DOCUMENT_ZIP);

      this.isConnected = true;
      this.reconnectAttempts = 0;
      console.log('✅ RabbitMQ connected and queues declared');

      // Handle connection errors
      this.connection.on('error', (err) => {
        console.error('[RabbitMQ] Connection error:', err.message);
        this.isConnected = false;
        this._scheduleReconnect();
      });

      this.connection.on('close', () => {
        console.warn('[RabbitMQ] Connection closed');
        this.isConnected = false;
        this._scheduleReconnect();
      });

      this.channel.on('error', (err) => {
        console.error('[RabbitMQ] Channel error:', err.message);
      });

      this.channel.on('close', () => {
        console.warn('[RabbitMQ] Channel closed');
        this.isConnected = false;
      });

      return this.channel;
    } catch (err) {
      console.error(`[RabbitMQ] Failed to connect: ${err.message}`);
      this.isConnected = false;
      this._scheduleReconnect();
      return null;
    }
  }

  /**
   * Schedule reconnection with exponential backoff
   */
  _scheduleReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[RabbitMQ] Max reconnection attempts reached. Running in fallback mode (synchronous).');
      return;
    }

    this.reconnectAttempts++;
    let delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1);
    const jitterAmount = delay * this.reconnectJitter;
    delay = delay + (Math.random() * jitterAmount * 2 - jitterAmount);
    delay = Math.min(Math.max(0, delay), this.reconnectMaxDelay);

    console.log(`[RabbitMQ] Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);

    setTimeout(async () => {
      try {
        await this.connect(this.url);
      } catch (err) {
        console.error('[RabbitMQ] Reconnection failed:', err.message);
      }
    }, delay);
  }

  /**
   * Publish a message to a specific routing key
   */
  publish(routingKey, message, options = {}) {
    if (!this.isConnected || !this.channel) {
      return false; // Caller should handle fallback
    }

    try {
      const messageBuffer = Buffer.from(JSON.stringify(message));
      this.channel.publish(EXCHANGES.MAIN, routingKey, messageBuffer, {
        persistent: true,   // Survive broker restarts
        contentType: 'application/json',
        timestamp: Date.now(),
        headers: {
          'x-retry-count': 0,
          ...options.headers
        },
        ...options
      });
      return true;
    } catch (err) {
      console.error(`[RabbitMQ] Publish failed for ${routingKey}:`, err.message);
      return false;
    }
  }

  /**
   * Get the channel for consumer setup
   */
  getChannel() {
    return this.channel;
  }

  /**
   * A second channel so one consumer can use its own prefetch.
   * The shared channel stays at RETRY_CONFIG.PREFETCH_COUNT.
   */
  async createConsumerChannel(prefetch = 1) {
    if (!this.isConnected || !this.connection) return null;
    const channel = await this.connection.createChannel();
    await channel.prefetch(prefetch);
    return channel;
  }

  /**
   * Health check
   */
  async healthCheck() {
    if (!this.isConnected || !this.channel) {
      return { status: 'unhealthy', error: 'Not connected' };
    }

    try {
      // Check queue status (lightweight ping)
      await this.channel.checkQueue(QUEUES.NOTIFICATION_EMAIL);
      return { status: 'healthy' };
    } catch (err) {
      return { status: 'unhealthy', error: err.message };
    }
  }

  /**
   * Graceful close
   */
  async close() {
    try {
      if (this.channel) {
        await this.channel.close();
      }
      if (this.connection) {
        await this.connection.close();
      }
      this.isConnected = false;
      console.log('✅ RabbitMQ connections closed');
    } catch (err) {
      console.error('[RabbitMQ] Error during close:', err.message);
    }
  }
}

// Singleton instance
const rabbitmqConnection = new RabbitMQConnection();

module.exports = rabbitmqConnection;
