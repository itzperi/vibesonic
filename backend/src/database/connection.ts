import { PrismaClient } from '@prisma/client';
import { getDatabaseUrl, isDevelopment, isTest } from '@/config/env';
import { logger, logError, logInfo, logDatabase } from '@/utils/logger';

// Prisma Client singleton
let prisma: PrismaClient | null = null;

// Database connection options based on environment
const getDatabaseConfig = () => {
  const config: any = {
    log: isDevelopment() ? ['query', 'info', 'warn', 'error'] : ['error'],
    errorFormat: isDevelopment() ? 'pretty' : 'minimal',
  };

  // Connection pooling for production
  if (!isDevelopment() && !isTest()) {
    config.datasources = {
      db: {
        url: getDatabaseUrl(),
      },
    };
  }

  return config;
};

export async function connectDatabase(): Promise<PrismaClient> {
  try {
    if (prisma) {
      return prisma;
    }

    const config = getDatabaseConfig();
    prisma = new PrismaClient(config);

    // Set up query logging middleware
    if (isDevelopment()) {
      prisma.$use(async (params, next) => {
        const before = Date.now();
        const result = await next(params);
        const after = Date.now();
        
        logDatabase(
          `${params.action}`,
          params.model || 'unknown',
          after - before
        );
        
        return result;
      });
    }

    // Connect to the database
    await prisma.$connect();
    
    // Test the connection
    await prisma.$queryRaw`SELECT 1`;
    
    logInfo('Database connection established successfully');
    
    // Set up connection event handlers
    process.on('beforeExit', async () => {
      await disconnectDatabase();
    });

    return prisma;
    
  } catch (error) {
    logError('Failed to connect to database', error);
    throw error;
  }
}

export function getDatabaseClient(): PrismaClient {
  if (!prisma) {
    throw new Error('Database client not initialized. Call connectDatabase() first.');
  }
  return prisma;
}

export async function disconnectDatabase(): Promise<void> {
  if (prisma) {
    await prisma.$disconnect();
    prisma = null;
    logInfo('Database connection closed');
  }
}

// Health check function
export async function checkDatabaseHealth(): Promise<boolean> {
  try {
    if (!prisma) {
      return false;
    }
    
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (error) {
    logError('Database health check failed', error);
    return false;
  }
}

// Transaction helper
export async function withTransaction<T>(
  fn: (prisma: PrismaClient) => Promise<T>
): Promise<T> {
  const client = getDatabaseClient();
  
  return await client.$transaction(async (tx) => {
    return await fn(tx as PrismaClient);
  });
}

// Batch operations helper
export async function batchOperations(operations: any[]): Promise<any[]> {
  const client = getDatabaseClient();
  
  try {
    const results = await client.$transaction(operations);
    logInfo(`Batch operation completed with ${operations.length} operations`);
    return results;
  } catch (error) {
    logError('Batch operation failed', error);
    throw error;
  }
}

// Connection pooling statistics (for monitoring)
export async function getDatabaseStats(): Promise<any> {
  try {
    const client = getDatabaseClient();
    
    // Get some basic database information
    const stats = await client.$queryRaw`
      SELECT 
        current_database() as database_name,
        current_user as user_name,
        version() as version,
        pg_database_size(current_database()) as size_bytes
    `;
    
    return stats;
  } catch (error) {
    logError('Failed to get database statistics', error);
    return null;
  }
}

// Cleanup expired data (utility function)
export async function cleanupExpiredData(): Promise<void> {
  try {
    const client = getDatabaseClient();
    const now = new Date();
    
    // Clean up expired sessions
    const expiredSessions = await client.session.deleteMany({
      where: {
        expires: {
          lt: now,
        },
      },
    });
    
    // Clean up expired team invitations
    const expiredInvitations = await client.teamInvitation.deleteMany({
      where: {
        expiresAt: {
          lt: now,
        },
        status: 'PENDING',
      },
    });
    
    logInfo(`Cleanup completed: ${expiredSessions.count} sessions, ${expiredInvitations.count} invitations`);
    
  } catch (error) {
    logError('Failed to cleanup expired data', error);
  }
}

// Database migration helper (for development)
export async function runMigrations(): Promise<void> {
  if (!isDevelopment()) {
    throw new Error('Migrations can only be run in development environment');
  }
  
  try {
    // This would typically be handled by Prisma CLI
    // but we can add custom migration logic here if needed
    logInfo('Database migrations completed');
  } catch (error) {
    logError('Database migration failed', error);
    throw error;
  }
}

// Seed data helper
export async function seedDatabase(): Promise<void> {
  try {
    const client = getDatabaseClient();
    
    // Check if database is already seeded
    const userCount = await client.user.count();
    if (userCount > 0) {
      logInfo('Database already contains data, skipping seed');
      return;
    }
    
    // Create default admin user
    const adminUser = await client.user.create({
      data: {
        email: 'admin@writesonic.local',
        username: 'admin',
        firstName: 'Admin',
        lastName: 'User',
        emailVerified: new Date(),
        planType: 'ENTERPRISE',
        tokensLimit: 1000000,
        requestsLimit: 10000,
      },
    });
    
    // Create some sample templates
    const templates = [
      {
        name: 'Blog Post',
        description: 'Generate engaging blog posts',
        prompt: 'Write a blog post about {topic} targeting {audience}. Include an engaging introduction, key points, and a compelling conclusion.',
        variables: {
          topic: { type: 'text', required: true, description: 'Blog post topic' },
          audience: { type: 'text', required: true, description: 'Target audience' },
        },
        category: 'BLOG',
        authorId: adminUser.id,
        isPublic: true,
        isFeatured: true,
      },
      {
        name: 'Marketing Copy',
        description: 'Create compelling marketing content',
        prompt: 'Create marketing copy for {product} that highlights {benefits} and targets {audience}. Use a {tone} tone.',
        variables: {
          product: { type: 'text', required: true, description: 'Product or service name' },
          benefits: { type: 'text', required: true, description: 'Key benefits' },
          audience: { type: 'text', required: true, description: 'Target audience' },
          tone: { type: 'select', options: ['professional', 'casual', 'urgent', 'friendly'], required: true },
        },
        category: 'MARKETING',
        authorId: adminUser.id,
        isPublic: true,
        isFeatured: true,
      },
      {
        name: 'Social Media Post',
        description: 'Generate social media content',
        prompt: 'Create a {platform} post about {topic}. Make it engaging and include relevant hashtags.',
        variables: {
          platform: { type: 'select', options: ['Twitter', 'LinkedIn', 'Facebook', 'Instagram'], required: true },
          topic: { type: 'text', required: true, description: 'Post topic' },
        },
        category: 'SOCIAL_MEDIA',
        authorId: adminUser.id,
        isPublic: true,
      },
    ];
    
    for (const template of templates) {
      await client.template.create({ data: template });
    }
    
    logInfo(`Database seeded successfully with ${templates.length} templates`);
    
  } catch (error) {
    logError('Database seeding failed', error);
    throw error;
  }
}

export default prisma;
