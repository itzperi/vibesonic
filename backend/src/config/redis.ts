import Redis from 'ioredis';
import { getRedisUrl, isDevelopment } from '@/config/env';
import { logger, logError, logInfo } from '@/utils/logger';

let redisClient: Redis | null = null;

export async function connectRedis(): Promise<Redis> {
  try {
    const redisUrl = getRedisUrl();
    
    // Create Redis client
    redisClient = new Redis(redisUrl, {
      retryDelayOnFailover: 100,
      enableReadyCheck: false,
      maxRetriesPerRequest: null,
      connectTimeout: 10000,
      commandTimeout: 5000,
      
      // Reconnection settings
      retryDelayOnClusterDown: 300,
      retryCount: 3,
      
      // Logging
      lazyConnect: true,
    });

    // Event listeners
    redisClient.on('connect', () => {
      logInfo('Redis connecting...');
    });

    redisClient.on('ready', () => {
      logInfo('Redis connection established successfully');
    });

    redisClient.on('error', (error) => {
      logError('Redis connection error', error);
    });

    redisClient.on('close', () => {
      logInfo('Redis connection closed');
    });

    redisClient.on('reconnecting', () => {
      logInfo('Redis reconnecting...');
    });

    redisClient.on('end', () => {
      logInfo('Redis connection ended');
    });

    // Connect to Redis
    await redisClient.connect();
    
    // Test the connection
    await redisClient.ping();
    
    logInfo('Redis client initialized and connected');
    return redisClient;
    
  } catch (error) {
    logError('Failed to connect to Redis', error);
    throw error;
  }
}

export function getRedisClient(): Redis {
  if (!redisClient) {
    throw new Error('Redis client not initialized. Call connectRedis() first.');
  }
  return redisClient;
}

export async function disconnectRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
    logInfo('Redis client disconnected');
  }
}

// Redis utility functions
export class RedisService {
  private client: Redis;

  constructor() {
    this.client = getRedisClient();
  }

  // Basic key-value operations
  async set(key: string, value: string | number | object, ttl?: number): Promise<void> {
    try {
      const serializedValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
      
      if (ttl) {
        await this.client.setex(key, ttl, serializedValue);
      } else {
        await this.client.set(key, serializedValue);
      }
    } catch (error) {
      logError(`Redis SET operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async get(key: string): Promise<string | null> {
    try {
      return await this.client.get(key);
    } catch (error) {
      logError(`Redis GET operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async getObject<T>(key: string): Promise<T | null> {
    try {
      const value = await this.get(key);
      return value ? JSON.parse(value) : null;
    } catch (error) {
      logError(`Redis GET object operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async del(key: string): Promise<number> {
    try {
      return await this.client.del(key);
    } catch (error) {
      logError(`Redis DEL operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      const result = await this.client.exists(key);
      return result === 1;
    } catch (error) {
      logError(`Redis EXISTS operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    try {
      const result = await this.client.expire(key, seconds);
      return result === 1;
    } catch (error) {
      logError(`Redis EXPIRE operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async ttl(key: string): Promise<number> {
    try {
      return await this.client.ttl(key);
    } catch (error) {
      logError(`Redis TTL operation failed for key: ${key}`, error);
      throw error;
    }
  }

  // List operations
  async lpush(key: string, ...values: string[]): Promise<number> {
    try {
      return await this.client.lpush(key, ...values);
    } catch (error) {
      logError(`Redis LPUSH operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async rpush(key: string, ...values: string[]): Promise<number> {
    try {
      return await this.client.rpush(key, ...values);
    } catch (error) {
      logError(`Redis RPUSH operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    try {
      return await this.client.lrange(key, start, stop);
    } catch (error) {
      logError(`Redis LRANGE operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async llen(key: string): Promise<number> {
    try {
      return await this.client.llen(key);
    } catch (error) {
      logError(`Redis LLEN operation failed for key: ${key}`, error);
      throw error;
    }
  }

  // Hash operations
  async hset(key: string, field: string, value: string): Promise<number> {
    try {
      return await this.client.hset(key, field, value);
    } catch (error) {
      logError(`Redis HSET operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async hget(key: string, field: string): Promise<string | null> {
    try {
      return await this.client.hget(key, field);
    } catch (error) {
      logError(`Redis HGET operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    try {
      return await this.client.hgetall(key);
    } catch (error) {
      logError(`Redis HGETALL operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    try {
      return await this.client.hdel(key, ...fields);
    } catch (error) {
      logError(`Redis HDEL operation failed for key: ${key}`, error);
      throw error;
    }
  }

  // Set operations
  async sadd(key: string, ...members: string[]): Promise<number> {
    try {
      return await this.client.sadd(key, ...members);
    } catch (error) {
      logError(`Redis SADD operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    try {
      return await this.client.srem(key, ...members);
    } catch (error) {
      logError(`Redis SREM operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async smembers(key: string): Promise<string[]> {
    try {
      return await this.client.smembers(key);
    } catch (error) {
      logError(`Redis SMEMBERS operation failed for key: ${key}`, error);
      throw error;
    }
  }

  async sismember(key: string, member: string): Promise<boolean> {
    try {
      const result = await this.client.sismember(key, member);
      return result === 1;
    } catch (error) {
      logError(`Redis SISMEMBER operation failed for key: ${key}`, error);
      throw error;
    }
  }

  // Rate limiting
  async incrementAndExpire(key: string, ttl: number): Promise<number> {
    try {
      const multi = this.client.multi();
      multi.incr(key);
      multi.expire(key, ttl);
      const results = await multi.exec();
      
      if (!results || !results[0] || results[0][0]) {
        throw new Error('Redis transaction failed');
      }
      
      return results[0][1] as number;
    } catch (error) {
      logError(`Redis increment and expire operation failed for key: ${key}`, error);
      throw error;
    }
  }

  // Pub/Sub operations
  async publish(channel: string, message: string | object): Promise<number> {
    try {
      const serializedMessage = typeof message === 'object' ? JSON.stringify(message) : message;
      return await this.client.publish(channel, serializedMessage);
    } catch (error) {
      logError(`Redis PUBLISH operation failed for channel: ${channel}`, error);
      throw error;
    }
  }

  // Pattern matching
  async keys(pattern: string): Promise<string[]> {
    try {
      return await this.client.keys(pattern);
    } catch (error) {
      logError(`Redis KEYS operation failed for pattern: ${pattern}`, error);
      throw error;
    }
  }

  // Utility methods
  async flushdb(): Promise<void> {
    try {
      if (isDevelopment()) {
        await this.client.flushdb();
        logInfo('Redis database flushed (development only)');
      } else {
        logError('Attempted to flush Redis database in production');
        throw new Error('Cannot flush Redis database in production');
      }
    } catch (error) {
      logError('Redis FLUSHDB operation failed', error);
      throw error;
    }
  }

  async ping(): Promise<string> {
    try {
      return await this.client.ping();
    } catch (error) {
      logError('Redis PING operation failed', error);
      throw error;
    }
  }
}

export default RedisService;
