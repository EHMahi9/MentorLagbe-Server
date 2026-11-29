import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import { getCollections } from '../db.js';

dotenv.config();

const DEV_FALLBACK_SECRET = 'mentorlagbe_dev_only_jwt_secret_change_in_prod';

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('FATAL: JWT_SECRET environment variable must be set in production.');
}

export const JWT_SECRET = process.env.JWT_SECRET || DEV_FALLBACK_SECRET;

/**
 * Extracts a JWT token from Authorization Bearer header or auth cookie.
 */
function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1];
  }
  if (req.cookies && req.cookies.token) {
    return req.cookies.token;
  }
  return null;
}

/**
 * Middleware to verify JWT token from Authorization header or cookie.
 */
export async function verifyToken(req, res, next) {
  try {
    const token = extractToken(req);

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Access Denied. No token provided.',
      });
    }

    const decoded = jwt.verify(token, JWT_SECRET);

    // Fetch latest user info from DB to guarantee role & plan accuracy
    const { usersCollection } = getCollections();
    const user = await usersCollection.findOne({ email: decoded.email });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid session. User no longer exists.',
      });
    }

    req.user = {
      _id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      plan: user.plan || 'free',
      image: user.image || '',
      phone: user.phone || '',
      bio: user.bio || '',
    };

    next();
  } catch (error) {
    console.error('JWT Verification Error:', error.message);
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired token.',
    });
  }
}

/**
 * Optional auth middleware: populates req.user when a valid token is present,
 * otherwise proceeds without error for public endpoints.
 */
export async function optionalAuth(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) return next();

    const decoded = jwt.verify(token, JWT_SECRET);
    const { usersCollection } = getCollections();
    const user = await usersCollection.findOne({ email: decoded.email });

    if (user) {
      req.user = {
        _id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        plan: user.plan || 'free',
        image: user.image || '',
        phone: user.phone || '',
        bio: user.bio || '',
      };
    }
  } catch {
    // Ignore invalid/expired token on optional routes
  }
  next();
}

/**
 * Middleware to verify student role.
 */
export function verifyStudent(req, res, next) {
  if (!req.user || req.user.role !== 'student') {
    return res.status(403).json({
      success: false,
      message: 'Forbidden. Access restricted to Students only.',
    });
  }
  next();
}

/**
 * Middleware to verify tutor role.
 */
export function verifyTutor(req, res, next) {
  if (!req.user || req.user.role !== 'tutor') {
    return res.status(403).json({
      success: false,
      message: 'Forbidden. Access restricted to Tutors only.',
    });
  }
  next();
}

/**
 * Middleware to verify admin role.
 */
export function verifyAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({
      success: false,
      message: 'Forbidden. Access restricted to Admins only.',
    });
  }
  next();
}
