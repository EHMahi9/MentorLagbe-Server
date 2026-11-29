import { MongoClient, ServerApiVersion } from 'mongodb';
import dotenv from 'dotenv';
import dns from 'dns';

// Windows local-dev workaround for MongoDB Atlas SRV DNS resolution
if (process.platform === 'win32') {
  try {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  } catch {
    // Ignore if not supported in environment
  }
}

dotenv.config();

const uri = process.env.MONGODB_URI;
const dbName = process.env.DB_NAME || 'mentorlagbe_db';

if (!uri) {
  console.error('MONGODB_URI is not defined in environment variables.');
  process.exit(1);
}

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

let db = null;

export async function connectDB() {
  if (db) return db;
  try {
    await client.connect();
    db = client.db(dbName);
    console.log(`Connected to MongoDB database: ${dbName}`);

    // Core Indexes for query performance and data integrity
    const indexSpecs = [
      ['users', { email: 1 }, { unique: true }],
      ['tuitions', { approvalStatus: 1, isActive: 1 }, {}],
      ['tuitions', { tutorEmail: 1 }, {}],
      ['tuitions', { subject: 1, classLevel: 1, mode: 1 }, {}],
      ['applications', { tuitionId: 1, studentEmail: 1 }, { unique: true }],
      ['applications', { studentEmail: 1 }, {}],
      ['applications', { tutorEmail: 1 }, {}],
      ['payments', { userEmail: 1 }, {}],
      ['payments', { transactionId: 1 }, {}],
      ['payments', { stripeSessionId: 1 }, { unique: true, sparse: true }],
      ['reviews', { tuitionId: 1, studentEmail: 1 }, { unique: true }],
      ['reviews', { tuitionId: 1, createdAt: -1 }, {}],
      ['reviews', { tutorEmail: 1 }, {}],
      ['messages', { applicationId: 1, createdAt: 1 }, {}],
    ];

    for (const [collectionName, keys, options] of indexSpecs) {
      try {
        await db.collection(collectionName).createIndex(keys, options);
      } catch (err) {
        // Handle existing-index conflicts (same keys, different options/name)
        if (err?.code === 86 || err?.code === 85 || err?.codeName === 'IndexKeySpecsConflict' || err?.codeName === 'IndexOptionsConflict') {
          const indexName = err?.errorResponse?.errmsg?.match(/name: "([^"]+)"/)?.[1];
          if (indexName) {
            console.warn(`Index conflict on ${collectionName}.${indexName}; dropping and recreating.`);
            await db.collection(collectionName).dropIndex(indexName);
            await db.collection(collectionName).createIndex(keys, options);
            continue;
          }
        }
        throw err;
      }
    }

    return db;
  } catch (error) {
    console.error('MongoDB connection error:', error);
    throw error;
  }
}

export function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call connectDB first.');
  }
  return db;
}

export function getCollections() {
  const database = getDb();
  return {
    usersCollection: database.collection('users'),
    tuitionsCollection: database.collection('tuitions'),
    applicationsCollection: database.collection('applications'),
    paymentsCollection: database.collection('payments'),
    reviewsCollection: database.collection('reviews'),
    messagesCollection: database.collection('messages'),
  };
}
