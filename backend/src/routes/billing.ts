import { Router } from 'express';
import Stripe from 'stripe';
import { z } from 'zod';
import { getDatabaseClient } from '@/database/connection';
import { asyncHandler, ValidationError, NotFoundError } from '@/middleware/errorHandler';
import { authMiddleware } from '@/middleware/auth';
import { getStripeConfig } from '@/config/env';
import { recordBillingEvent } from '@/utils/metrics';
import { logPayment } from '@/utils/logger';

const router = Router();

// Initialize Stripe (if configured)
let stripe: Stripe | null = null;
const stripeConfig = getStripeConfig();

if (stripeConfig.secretKey) {
  stripe = new Stripe(stripeConfig.secretKey, {
    apiVersion: '2023-10-16',
  });
}

// Mock billing plans (in production, these would come from Stripe)
const BILLING_PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    price: 0,
    currency: 'usd',
    interval: 'month',
    features: {
      tokensLimit: 10000,
      requestsLimit: 100,
      documentsLimit: 10,
      templatesLimit: 5,
      teamMembers: 1,
      support: 'community',
    },
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    price: 2000, // $20.00 in cents
    currency: 'usd',
    interval: 'month',
    stripeProductId: 'prod_pro_monthly', // Would be actual Stripe product ID
    stripePriceId: 'price_pro_monthly', // Would be actual Stripe price ID
    features: {
      tokensLimit: 100000,
      requestsLimit: 1000,
      documentsLimit: 100,
      templatesLimit: 50,
      teamMembers: 5,
      support: 'email',
    },
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    price: 10000, // $100.00 in cents
    currency: 'usd',
    interval: 'month',
    stripeProductId: 'prod_enterprise_monthly',
    stripePriceId: 'price_enterprise_monthly',
    features: {
      tokensLimit: 1000000,
      requestsLimit: 10000,
      documentsLimit: 1000,
      templatesLimit: 500,
      teamMembers: 50,
      support: 'priority',
    },
  },
};

// Validation schemas
const createCheckoutSessionSchema = z.object({
  planId: z.enum(['pro', 'enterprise']),
  successUrl: z.string().url('Invalid success URL'),
  cancelUrl: z.string().url('Invalid cancel URL'),
});

const updatePaymentMethodSchema = z.object({
  paymentMethodId: z.string().min(1, 'Payment method ID is required'),
});

// Get billing plans
router.get('/plans', asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: { plans: Object.values(BILLING_PLANS) },
  });
}));

// Get current subscription
router.get('/subscription', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      planType: true,
      planStatus: true,
      currentPeriodEnd: true,
      stripeCustomerId: true,
      tokensUsed: true,
      tokensLimit: true,
      requestsUsed: true,
      requestsLimit: true,
    },
  });
  
  if (!user) {
    throw new NotFoundError('User not found');
  }
  
  let stripeSubscription = null;
  if (stripe && user.stripeCustomerId) {
    try {
      // Get Stripe subscription details
      const subscriptions = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: 'active',
        limit: 1,
      });
      
      if (subscriptions.data.length > 0) {
        stripeSubscription = subscriptions.data[0];
      }
    } catch (error) {
      // Log error but don't fail the request
      logPayment('subscription_fetch_failed', 0, 'usd', user.stripeCustomerId, error as Error);
    }
  }
  
  const currentPlan = BILLING_PLANS[user.planType.toLowerCase() as keyof typeof BILLING_PLANS] || BILLING_PLANS.free;
  
  res.json({
    success: true,
    data: {
      subscription: {
        planType: user.planType,
        planStatus: user.planStatus,
        currentPeriodEnd: user.currentPeriodEnd,
        plan: currentPlan,
        usage: {
          tokens: {
            used: user.tokensUsed,
            limit: user.tokensLimit,
            percentage: Math.round((user.tokensUsed / user.tokensLimit) * 100),
          },
          requests: {
            used: user.requestsUsed,
            limit: user.requestsLimit,
            percentage: Math.round((user.requestsUsed / user.requestsLimit) * 100),
          },
        },
        stripeSubscription,
      },
    },
  });
}));

// Create checkout session
router.post('/checkout', authMiddleware, asyncHandler(async (req, res) => {
  if (!stripe) {
    throw new ValidationError('Billing is not configured');
  }
  
  const userId = req.user!.id;
  const validatedData = createCheckoutSessionSchema.parse(req.body);
  
  const plan = BILLING_PLANS[validatedData.planId as keyof typeof BILLING_PLANS];
  if (!plan || !plan.stripePriceId) {
    throw new ValidationError('Invalid plan selected');
  }
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      stripeCustomerId: true,
      planType: true,
    },
  });
  
  if (!user) {
    throw new NotFoundError('User not found');
  }
  
  // Check if user is already on a paid plan
  if (user.planType !== 'FREE') {
    throw new ValidationError('User already has an active subscription');
  }
  
  let customerId = user.stripeCustomerId;
  
  // Create Stripe customer if doesn't exist
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      metadata: { userId },
    });
    
    customerId = customer.id;
    
    // Update user with Stripe customer ID
    await prisma.user.update({
      where: { id: userId },
      data: { stripeCustomerId: customerId },
    });
  }
  
  // Create checkout session
  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    payment_method_types: ['card'],
    line_items: [
      {
        price: plan.stripePriceId,
        quantity: 1,
      },
    ],
    mode: 'subscription',
    success_url: validatedData.successUrl,
    cancel_url: validatedData.cancelUrl,
    metadata: {
      userId,
      planId: validatedData.planId,
    },
  });
  
  recordBillingEvent('checkout_created', validatedData.planId);
  logPayment('checkout_created', plan.price, plan.currency, customerId);
  
  res.json({
    success: true,
    data: {
      checkoutUrl: session.url,
      sessionId: session.id,
    },
  });
}));

// Create customer portal session
router.post('/portal', authMiddleware, asyncHandler(async (req, res) => {
  if (!stripe) {
    throw new ValidationError('Billing is not configured');
  }
  
  const userId = req.user!.id;
  const { returnUrl } = req.body;
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { stripeCustomerId: true },
  });
  
  if (!user || !user.stripeCustomerId) {
    throw new ValidationError('No billing account found');
  }
  
  const session = await stripe.billingPortal.sessions.create({
    customer: user.stripeCustomerId,
    return_url: returnUrl || `${process.env.FRONTEND_URL}/billing`,
  });
  
  res.json({
    success: true,
    data: { portalUrl: session.url },
  });
}));

// Update payment method
router.post('/payment-method', authMiddleware, asyncHandler(async (req, res) => {
  if (!stripe) {
    throw new ValidationError('Billing is not configured');
  }
  
  const userId = req.user!.id;
  const validatedData = updatePaymentMethodSchema.parse(req.body);
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { stripeCustomerId: true },
  });
  
  if (!user || !user.stripeCustomerId) {
    throw new ValidationError('No billing account found');
  }
  
  // Attach payment method to customer
  await stripe.paymentMethods.attach(validatedData.paymentMethodId, {
    customer: user.stripeCustomerId,
  });
  
  // Set as default payment method
  await stripe.customers.update(user.stripeCustomerId, {
    invoice_settings: {
      default_payment_method: validatedData.paymentMethodId,
    },
  });
  
  logPayment('payment_method_updated', 0, 'usd', user.stripeCustomerId);
  
  res.json({
    success: true,
    message: 'Payment method updated successfully',
  });
}));

// Cancel subscription
router.post('/cancel', authMiddleware, asyncHandler(async (req, res) => {
  if (!stripe) {
    throw new ValidationError('Billing is not configured');
  }
  
  const userId = req.user!.id;
  
  const prisma = getDatabaseClient();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { stripeCustomerId: true, planType: true },
  });
  
  if (!user || !user.stripeCustomerId) {
    throw new ValidationError('No billing account found');
  }
  
  if (user.planType === 'FREE') {
    throw new ValidationError('No active subscription to cancel');
  }
  
  // Get active subscriptions
  const subscriptions = await stripe.subscriptions.list({
    customer: user.stripeCustomerId,
    status: 'active',
    limit: 1,
  });
  
  if (subscriptions.data.length === 0) {
    throw new ValidationError('No active subscription found');
  }
  
  const subscription = subscriptions.data[0];
  
  // Cancel subscription at period end
  await stripe.subscriptions.update(subscription.id, {
    cancel_at_period_end: true,
  });
  
  // Update user status
  await prisma.user.update({
    where: { id: userId },
    data: { planStatus: 'CANCELED' },
  });
  
  recordBillingEvent('subscription_canceled', user.planType);
  logPayment('subscription_canceled', 0, 'usd', user.stripeCustomerId);
  
  res.json({
    success: true,
    message: 'Subscription will be canceled at the end of the current period',
  });
}));

// Get billing history
router.get('/history', authMiddleware, asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const page = parseInt(req.query.page as string) || 1;
  const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
  
  const skip = (page - 1) * limit;
  
  const prisma = getDatabaseClient();
  
  // Get usage records
  const [usageRecords, total] = await Promise.all([
    prisma.usageRecord.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.usageRecord.count({ where: { userId } }),
  ]);
  
  // If Stripe is configured, also get invoices
  let stripeInvoices = [];
  if (stripe) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { stripeCustomerId: true },
    });
    
    if (user?.stripeCustomerId) {
      try {
        const invoices = await stripe.invoices.list({
          customer: user.stripeCustomerId,
          limit: 10,
        });
        stripeInvoices = invoices.data;
      } catch (error) {
        // Log error but don't fail the request
        logPayment('invoice_fetch_failed', 0, 'usd', user.stripeCustomerId, error as Error);
      }
    }
  }
  
  res.json({
    success: true,
    data: {
      usageRecords,
      invoices: stripeInvoices,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    },
  });
}));

// Webhook endpoint for Stripe events
router.post('/webhook', asyncHandler(async (req, res) => {
  if (!stripe || !stripeConfig.webhookSecret) {
    return res.status(400).send('Webhook not configured');
  }
  
  const sig = req.headers['stripe-signature'] as string;
  
  let event: Stripe.Event;
  
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, stripeConfig.webhookSecret);
  } catch (err) {
    console.log(`Webhook signature verification failed.`, err);
    return res.status(400).send(`Webhook Error: ${err}`);
  }
  
  const prisma = getDatabaseClient();
  
  // Handle the event
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const subscription = event.data.object as Stripe.Subscription;
      
      // Find user by customer ID
      const user = await prisma.user.findUnique({
        where: { stripeCustomerId: subscription.customer as string },
      });
      
      if (user) {
        const planId = subscription.metadata?.planId || 'pro';
        const plan = BILLING_PLANS[planId as keyof typeof BILLING_PLANS];
        
        await prisma.user.update({
          where: { id: user.id },
          data: {
            planType: planId.toUpperCase() as any,
            planStatus: subscription.status.toUpperCase() as any,
            currentPeriodEnd: new Date(subscription.current_period_end * 1000),
            tokensLimit: plan?.features.tokensLimit || 10000,
            requestsLimit: plan?.features.requestsLimit || 100,
          },
        });
        
        recordBillingEvent('subscription_updated', planId);
        logPayment('subscription_updated', 0, 'usd', subscription.customer as string);
      }
      break;
    }
    
    case 'customer.subscription.deleted': {
      const subscription = event.data.object as Stripe.Subscription;
      
      const user = await prisma.user.findUnique({
        where: { stripeCustomerId: subscription.customer as string },
      });
      
      if (user) {
        await prisma.user.update({
          where: { id: user.id },
          data: {
            planType: 'FREE',
            planStatus: 'ACTIVE',
            currentPeriodEnd: null,
            tokensLimit: BILLING_PLANS.free.features.tokensLimit,
            requestsLimit: BILLING_PLANS.free.features.requestsLimit,
          },
        });
        
        recordBillingEvent('subscription_deleted', 'free');
        logPayment('subscription_deleted', 0, 'usd', subscription.customer as string);
      }
      break;
    }
    
    case 'invoice.payment_succeeded': {
      const invoice = event.data.object as Stripe.Invoice;
      
      recordBillingEvent('payment_succeeded', 'unknown');
      logPayment('payment_succeeded', invoice.amount_paid, invoice.currency, invoice.customer as string);
      break;
    }
    
    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      
      recordBillingEvent('payment_failed', 'unknown');
      logPayment('payment_failed', invoice.amount_due, invoice.currency, invoice.customer as string);
      break;
    }
    
    default:
      console.log(`Unhandled event type ${event.type}`);
  }
  
  res.json({ received: true });
}));

export default router;
