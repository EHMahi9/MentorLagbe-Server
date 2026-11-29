import express from 'express';
import Stripe from 'stripe';
import dotenv from 'dotenv';
import { getCollections } from '../db.js';
import { verifyToken } from '../middlewares/auth.js';

dotenv.config();

const router = express.Router();
const stripeKey = process.env.STRIPE_SECRET_KEY || 'sk_test_placeholder';
const stripe = new Stripe(stripeKey);

function hasLiveStripeConfig() {
  return (
    Boolean(process.env.STRIPE_SECRET_KEY) &&
    !process.env.STRIPE_SECRET_KEY.includes('placeholder')
  );
}

function resolveSafeClientUrl(req) {
  const extraOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);

  const allowed = new Set(
    [
      'http://localhost:3000',
      'http://localhost:3001',
      'https://mentorlagbe-five.vercel.app',
      process.env.CLIENT_URL?.trim().replace(/\/$/, ''),
      ...extraOrigins,
    ].filter(Boolean)
  );

  const headerOrigin = req.headers.origin?.replace(/\/$/, '');
  if (headerOrigin && allowed.has(headerOrigin)) {
    return headerOrigin;
  }

  const configured = process.env.CLIENT_URL?.trim().replace(/\/$/, '');
  if (configured) return configured;

  return 'https://mentorlagbe-five.vercel.app';
}

// POST /api/payments/create-checkout-session
router.post('/create-checkout-session', verifyToken, async (req, res) => {
  try {
    const { planType } = req.body;
    const role = req.user.role;

    // Pro Tutor is $15, Pro Student is $10
    const isTutor = planType === 'tutor' || role === 'tutor';
    const amount = isTutor ? 1500 : 1000;
    const planName = isTutor ? 'Pro Tutor Plan' : 'Pro Student Plan';
    const clientUrl = resolveSafeClientUrl(req);

    if (hasLiveStripeConfig()) {
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `MentorLagbe ${planName}`,
                description: isTutor
                  ? 'Unlimited tuition listings, verified PRO badge, and priority placement in search.'
                  : 'Priority tutor applications, unlimited bookmarks, and direct mentor access.',
              },
              unit_amount: amount,
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        customer_email: req.user.email,
        client_reference_id: req.user._id,
        metadata: {
          userEmail: req.user.email,
          userName: req.user.name,
          userRole: req.user.role,
          planName,
          amountDollars: isTutor ? '15' : '10',
        },
        success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${clientUrl}/payment/cancel`,
      });

      return res.status(200).json({
        success: true,
        sessionId: session.id,
        url: session.url,
      });
    }

    // Local test fallback only when no live/test Stripe secret key is configured
    const mockSessionId = `cs_test_mock_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    return res.status(200).json({
      success: true,
      sessionId: mockSessionId,
      url: `${clientUrl}/payment/success?session_id=${mockSessionId}&plan=${encodeURIComponent(
        planName
      )}&amount=${isTutor ? 15 : 10}&mock=true`,
    });
  } catch (error) {
    console.error('Stripe Session Error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to initiate Stripe Checkout.',
    });
  }
});

// POST /api/payments/verify-session
router.post('/verify-session', verifyToken, async (req, res) => {
  try {
    const { sessionId, planName, amount } = req.body;

    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({ success: false, message: 'Session ID is required.' });
    }

    const { paymentsCollection, usersCollection } = getCollections();

    // Idempotency check with ownership enforcement
    const existingPayment = await paymentsCollection.findOne({ stripeSessionId: sessionId });
    if (existingPayment) {
      if (existingPayment.userEmail !== req.user.email) {
        return res.status(403).json({
          success: false,
          message: 'This payment session belongs to a different account.',
        });
      }
      return res.status(200).json({
        success: true,
        alreadyProcessed: true,
        message: 'Payment has already been processed.',
        payment: existingPayment,
      });
    }

    let finalAmount = Number(amount) || (req.user.role === 'tutor' ? 15 : 10);
    let finalPlanName = planName || (req.user.role === 'tutor' ? 'Pro Tutor Plan' : 'Pro Student Plan');
    let transactionId = `txn_${Date.now()}`;

    const liveStripe = hasLiveStripeConfig();
    const isOfflineMockSession = sessionId.includes('_mock_') || sessionId.startsWith('cs_dummy_');

    if (liveStripe) {
      if (isOfflineMockSession) {
        return res.status(400).json({
          success: false,
          message: 'Mock session IDs are rejected when Stripe verification is enabled.',
        });
      }

      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);

        const sessionOwnerEmail = session.metadata?.userEmail || session.customer_email;
        const matchesUser =
          (session.client_reference_id && session.client_reference_id === req.user._id) ||
          (sessionOwnerEmail && sessionOwnerEmail.toLowerCase() === req.user.email.toLowerCase());

        if (!matchesUser) {
          return res.status(403).json({
            success: false,
            message: 'Payment session does not match the authenticated user.',
          });
        }

        if (session.payment_status === 'paid') {
          finalAmount = (session.amount_total || 1500) / 100;
          finalPlanName = session.metadata?.planName || finalPlanName;
          transactionId = typeof session.payment_intent === 'string' ? session.payment_intent : session.id;
        } else {
          return res.status(400).json({
            success: false,
            message: 'Payment was not completed.',
          });
        }
      } catch (err) {
        console.error('Stripe session retrieval failed:', err.message);
        return res.status(400).json({
          success: false,
          message: 'Unable to verify Stripe checkout session: ' + err.message,
        });
      }
    } else if (!isOfflineMockSession) {
      return res.status(400).json({
        success: false,
        message: 'Invalid sandbox session ID.',
      });
    }

    const paymentRecord = {
      userEmail: req.user.email,
      userName: req.user.name,
      userRole: req.user.role,
      planName: finalPlanName,
      amount: finalAmount,
      currency: 'usd',
      transactionId,
      stripeSessionId: sessionId,
      paymentStatus: 'paid',
      paidAt: new Date(),
    };

    try {
      await paymentsCollection.insertOne(paymentRecord);
    } catch (insertErr) {
      // Handle race condition where duplicate verify-session calls arrive simultaneously
      if (insertErr?.code === 11000) {
        const raced = await paymentsCollection.findOne({ stripeSessionId: sessionId });
        if (raced && raced.userEmail === req.user.email) {
          return res.status(200).json({
            success: true,
            alreadyProcessed: true,
            message: 'Payment has already been processed.',
            payment: raced,
          });
        }
        return res.status(403).json({
          success: false,
          message: 'This payment session belongs to a different account.',
        });
      }
      throw insertErr;
    }

    await usersCollection.updateOne(
      { email: req.user.email },
      { $set: { plan: 'pro', upgradedAt: new Date() } }
    );

    res.status(200).json({
      success: true,
      message: 'Subscription upgraded to PRO.',
      payment: paymentRecord,
    });
  } catch (error) {
    console.error('Verify Payment Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to verify payment.',
    });
  }
});

export default router;
