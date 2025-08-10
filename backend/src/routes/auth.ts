import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { getDatabaseClient } from '@/database/connection';
import { getJwtConfig } from '@/config/env';
import { asyncHandler, ValidationError, AuthenticationError, ConflictError } from '@/middleware/errorHandler';
import { authMiddleware } from '@/middleware/auth';
import { logAuth } from '@/utils/logger';
import { recordUserRegistration } from '@/utils/metrics';
import RedisService from '@/config/redis';

const router = Router();

// Validation schemas
const registerSchema = z.object({
  email: z.string().email('Invalid email format'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  firstName: z.string().min(1, 'First name is required').optional(),
  lastName: z.string().min(1, 'Last name is required').optional(),
  username: z.string().min(3, 'Username must be at least 3 characters').optional(),
});

const loginSchema = z.object({
  email: z.string().email('Invalid email format'),
  password: z.string().min(1, 'Password is required'),
});

const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

const forgotPasswordSchema = z.object({
  email: z.string().email('Invalid email format'),
});

const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

// Helper function to generate tokens
const generateTokens = (userId: string, email: string, username?: string, planType: string = 'FREE') => {
  const { secret, refreshSecret, expiresIn, refreshExpiresIn } = getJwtConfig();
  
  const payload = { userId, email, username, planType };
  
  const accessToken = jwt.sign(payload, secret, { expiresIn });
  const refreshToken = jwt.sign(payload, refreshSecret, { expiresIn: refreshExpiresIn });
  
  return { accessToken, refreshToken };
};

// Register endpoint
router.post('/register', asyncHandler(async (req, res) => {
  const validatedData = registerSchema.parse(req.body);
  const { email, password, firstName, lastName, username } = validatedData;
  
  const prisma = getDatabaseClient();
  
  // Check if user already exists
  const existingUser = await prisma.user.findFirst({
    where: {
      OR: [
        { email },
        ...(username ? [{ username }] : []),
      ],
    },
  });
  
  if (existingUser) {
    if (existingUser.email === email) {
      throw new ConflictError('User with this email already exists');
    }
    if (existingUser.username === username) {
      throw new ConflictError('Username already taken');
    }
  }
  
  // Hash password
  const hashedPassword = await bcrypt.hash(password, 12);
  
  // Create user
  const user = await prisma.user.create({
    data: {
      email,
      password: hashedPassword,
      firstName,
      lastName,
      username,
      planType: 'FREE',
      tokensLimit: 10000,
      requestsLimit: 100,
    },
    select: {
      id: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      planType: true,
      createdAt: true,
    },
  });
  
  // Generate tokens
  const { accessToken, refreshToken } = generateTokens(
    user.id,
    user.email,
    user.username || undefined,
    user.planType
  );
  
  // Store refresh token in Redis
  const redis = new RedisService();
  await redis.set(`refresh_token:${user.id}`, refreshToken, 7 * 24 * 60 * 60); // 7 days
  
  // Log registration
  logAuth('register', user.id, req.ip, true);
  recordUserRegistration('email');
  
  res.status(201).json({
    success: true,
    message: 'User registered successfully',
    data: {
      user,
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: getJwtConfig().expiresIn,
      },
    },
  });
}));

// Login endpoint
router.post('/login', asyncHandler(async (req, res) => {
  const validatedData = loginSchema.parse(req.body);
  const { email, password } = validatedData;
  
  const prisma = getDatabaseClient();
  
  // Find user
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      password: true,
      planType: true,
      isActive: true,
      emailVerified: true,
    },
  });
  
  if (!user) {
    logAuth('login', undefined, req.ip, false, new Error('User not found'));
    throw new AuthenticationError('Invalid email or password');
  }
  
  if (!user.isActive) {
    logAuth('login', user.id, req.ip, false, new Error('Account disabled'));
    throw new AuthenticationError('Account is disabled');
  }
  
  // Verify password
  const isValidPassword = await bcrypt.compare(password, user.password!);
  if (!isValidPassword) {
    logAuth('login', user.id, req.ip, false, new Error('Invalid password'));
    throw new AuthenticationError('Invalid email or password');
  }
  
  // Generate tokens
  const { accessToken, refreshToken } = generateTokens(
    user.id,
    user.email,
    user.username || undefined,
    user.planType
  );
  
  // Store refresh token in Redis
  const redis = new RedisService();
  await redis.set(`refresh_token:${user.id}`, refreshToken, 7 * 24 * 60 * 60); // 7 days
  
  // Update last login
  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });
  
  // Remove password from response
  const { password: _, ...userResponse } = user;
  
  // Log successful login
  logAuth('login', user.id, req.ip, true);
  
  res.json({
    success: true,
    message: 'Login successful',
    data: {
      user: userResponse,
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: getJwtConfig().expiresIn,
      },
    },
  });
}));

// Refresh token endpoint
router.post('/refresh', asyncHandler(async (req, res) => {
  const validatedData = refreshTokenSchema.parse(req.body);
  const { refreshToken } = validatedData;
  
  const { refreshSecret } = getJwtConfig();
  
  try {
    // Verify refresh token
    const decoded = jwt.verify(refreshToken, refreshSecret) as any;
    
    // Check if refresh token exists in Redis
    const redis = new RedisService();
    const storedToken = await redis.get(`refresh_token:${decoded.userId}`);
    
    if (storedToken !== refreshToken) {
      throw new AuthenticationError('Invalid refresh token');
    }
    
    // Generate new tokens
    const { accessToken, refreshToken: newRefreshToken } = generateTokens(
      decoded.userId,
      decoded.email,
      decoded.username,
      decoded.planType
    );
    
    // Store new refresh token
    await redis.set(`refresh_token:${decoded.userId}`, newRefreshToken, 7 * 24 * 60 * 60);
    
    logAuth('refresh_token', decoded.userId, req.ip, true);
    
    res.json({
      success: true,
      message: 'Token refreshed successfully',
      data: {
        tokens: {
          accessToken,
          refreshToken: newRefreshToken,
          expiresIn: getJwtConfig().expiresIn,
        },
      },
    });
  } catch (error) {
    logAuth('refresh_token', undefined, req.ip, false, error as Error);
    throw new AuthenticationError('Invalid or expired refresh token');
  }
}));

// Logout endpoint
router.post('/logout', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const token = req.headers.authorization!.substring(7);
  
  const redis = new RedisService();
  
  // Add token to blacklist
  await redis.set(`blacklist:${token}`, 'true', 15 * 60); // 15 minutes (token expiry)
  
  // Remove refresh token
  await redis.del(`refresh_token:${userId}`);
  
  logAuth('logout', userId, req.ip, true);
  
  res.json({
    success: true,
    message: 'Logged out successfully',
  });
}));

// Get current user
router.get('/me', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      avatar: true,
      bio: true,
      planType: true,
      planStatus: true,
      tokensUsed: true,
      tokensLimit: true,
      requestsUsed: true,
      requestsLimit: true,
      timezone: true,
      language: true,
      theme: true,
      emailVerified: true,
      createdAt: true,
      lastLoginAt: true,
    },
  });
  
  if (!user) {
    throw new AuthenticationError('User not found');
  }
  
  res.json({
    success: true,
    data: { user },
  });
}));

// Forgot password
router.post('/forgot-password', asyncHandler(async (req, res) => {
  const validatedData = forgotPasswordSchema.parse(req.body);
  const { email } = validatedData;
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, firstName: true },
  });
  
  if (!user) {
    // Don't reveal if email exists
    res.json({
      success: true,
      message: 'If the email exists, a reset link has been sent',
    });
    return;
  }
  
  // Generate reset token
  const resetToken = jwt.sign(
    { userId: user.id, email: user.email },
    getJwtConfig().secret,
    { expiresIn: '1h' }
  );
  
  // Store reset token in Redis
  const redis = new RedisService();
  await redis.set(`reset_token:${user.id}`, resetToken, 60 * 60); // 1 hour
  
  // TODO: Send email with reset link
  // For now, we'll just log it
  logAuth('forgot_password', user.id, req.ip, true);
  
  res.json({
    success: true,
    message: 'If the email exists, a reset link has been sent',
    // In development, include the token
    ...(process.env.NODE_ENV === 'development' && { resetToken }),
  });
}));

// Reset password
router.post('/reset-password', asyncHandler(async (req, res) => {
  const validatedData = resetPasswordSchema.parse(req.body);
  const { token, password } = validatedData;
  
  try {
    // Verify reset token
    const decoded = jwt.verify(token, getJwtConfig().secret) as any;
    
    // Check if reset token exists in Redis
    const redis = new RedisService();
    const storedToken = await redis.get(`reset_token:${decoded.userId}`);
    
    if (storedToken !== token) {
      throw new AuthenticationError('Invalid or expired reset token');
    }
    
    // Hash new password
    const hashedPassword = await bcrypt.hash(password, 12);
    
    // Update user password
    const prisma = getDatabaseClient();
    await prisma.user.update({
      where: { id: decoded.userId },
      data: { password: hashedPassword },
    });
    
    // Remove reset token
    await redis.del(`reset_token:${decoded.userId}`);
    
    // Invalidate all existing refresh tokens
    await redis.del(`refresh_token:${decoded.userId}`);
    
    logAuth('reset_password', decoded.userId, req.ip, true);
    
    res.json({
      success: true,
      message: 'Password reset successfully',
    });
  } catch (error) {
    logAuth('reset_password', undefined, req.ip, false, error as Error);
    throw new AuthenticationError('Invalid or expired reset token');
  }
}));

export default router;
