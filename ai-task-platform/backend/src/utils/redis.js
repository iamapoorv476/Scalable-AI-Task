const Redis = require('ioredis');
const logger = require('./logger');

let client = null;

const connectRedis = async () => {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

  client = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      const delay = Math.min(times * 200, 3000);
      logger.warn(`Redis retry attempt ${times}, waiting ${delay}ms`);
      return delay;
    },
    reconnectOnError(err) {
      logger.error('Redis reconnect on error:', err.message);
      return true;
    }
  });

  client.on('error', (err) => {
    logger.error('Redis error:', err.message);
  });

  client.on('connect', () => {
    logger.info('Redis connected');
  });

  client.on('reconnecting', () => {
    logger.warn('Redis reconnecting...');
  });

  // Test connection
  await client.ping();
  return client;
};

const getRedisClient = () => {
  if (!client) {
    throw new Error('Redis client not initialized. Call connectRedis() first.');
  }
  return client;
};

module.exports = { connectRedis, getRedisClient };
