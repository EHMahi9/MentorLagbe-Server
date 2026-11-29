import express from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../db.js';
import { verifyToken } from '../middlewares/auth.js';

const router = express.Router();

const FREE_BOOKMARK_LIMIT = 5;

function isSafeHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

// PUT /api/users/profile (Update profile for authenticated users)
router.put('/profile', verifyToken, async (req, res) => {
  try {
    const { name, phone, bio, image } = req.body;
    const { usersCollection } = getCollections();

    if (image !== undefined && image !== '' && !isSafeHttpUrl(image)) {
      return res.status(400).json({
        success: false,
        message: 'Profile image must be a valid http(s) URL.',
      });
    }

    const updateDoc = {
      $set: {
        ...(name && { name: String(name).trim() }),
        ...(phone !== undefined && { phone: String(phone).trim() }),
        ...(bio !== undefined && { bio: String(bio).trim() }),
        ...(image && { image: String(image).trim() }),
        updatedAt: new Date(),
      },
    };

    await usersCollection.updateOne({ email: req.user.email }, updateDoc);

    const updatedUser = await usersCollection.findOne(
      { email: req.user.email },
      { projection: { password: 0 } }
    );

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully.',
      user: updatedUser,
    });
  } catch (error) {
    console.error('Update Profile Error:', error);
    res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
});

// GET /api/users/bookmarks (Get Bookmarked Tuitions for Student)
router.get('/bookmarks', verifyToken, async (req, res) => {
  try {
    const { usersCollection, tuitionsCollection } = getCollections();
    const user = await usersCollection.findOne({ email: req.user.email });

    const bookmarkIds = (user?.bookmarks || [])
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    if (bookmarkIds.length === 0) {
      return res.status(200).json({ success: true, bookmarks: [] });
    }

    const bookmarkedTuitions = await tuitionsCollection
      .find({ _id: { $in: bookmarkIds }, approvalStatus: 'approved', isActive: true })
      .toArray();

    res.status(200).json({
      success: true,
      bookmarks: bookmarkedTuitions,
    });
  } catch (error) {
    console.error('Fetch Bookmarks Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch bookmarks.' });
  }
});

// POST /api/users/bookmarks/:tuitionId (Toggle Bookmark with Free-Plan Limit Enforcement)
router.post('/bookmarks/:tuitionId', verifyToken, async (req, res) => {
  try {
    const { tuitionId } = req.params;
    if (!ObjectId.isValid(tuitionId)) {
      return res.status(400).json({ success: false, message: 'Invalid tuition ID format.' });
    }

    const { usersCollection, tuitionsCollection } = getCollections();
    const [user, tuition] = await Promise.all([
      usersCollection.findOne({ email: req.user.email }),
      tuitionsCollection.findOne({ _id: new ObjectId(tuitionId) }),
    ]);

    if (!tuition) {
      return res.status(404).json({ success: false, message: 'Tuition not found.' });
    }

    const currentBookmarks = user?.bookmarks || [];
    const exists = currentBookmarks.includes(tuitionId);

    if (!exists && req.user.plan !== 'pro' && currentBookmarks.length >= FREE_BOOKMARK_LIMIT) {
      return res.status(403).json({
        success: false,
        limitReached: true,
        message: `Free Plan allows up to ${FREE_BOOKMARK_LIMIT} saved tuitions. Upgrade to PRO for unlimited bookmarks.`,
      });
    }

    const operator = exists
      ? { $pull: { bookmarks: tuitionId } }
      : { $addToSet: { bookmarks: tuitionId } };

    await usersCollection.updateOne({ email: req.user.email }, operator);
    const refreshed = await usersCollection.findOne(
      { email: req.user.email },
      { projection: { bookmarks: 1 } }
    );

    res.status(200).json({
      success: true,
      bookmarked: !exists,
      message: exists ? 'Tuition removed from bookmarks.' : 'Tuition saved to bookmarks.',
      bookmarks: refreshed?.bookmarks || [],
    });
  } catch (error) {
    console.error('Toggle Bookmark Error:', error);
    res.status(500).json({ success: false, message: 'Failed to toggle bookmark.' });
  }
});

// GET /api/users/stats/student (Student Dashboard Stats)
router.get('/stats/student', verifyToken, async (req, res) => {
  try {
    const { applicationsCollection } = getCollections();
    const studentEmail = req.user.email;

    const [totalApplied, accepted, pending, rejected] = await Promise.all([
      applicationsCollection.countDocuments({ studentEmail }),
      applicationsCollection.countDocuments({ studentEmail, status: 'accepted' }),
      applicationsCollection.countDocuments({ studentEmail, status: 'pending' }),
      applicationsCollection.countDocuments({ studentEmail, status: 'rejected' }),
    ]);

    const acceptanceRate = totalApplied > 0 ? Math.round((accepted / totalApplied) * 100) : 0;

    res.status(200).json({
      success: true,
      stats: {
        totalApplied,
        accepted,
        pending,
        rejected,
        acceptanceRate,
        plan: req.user.plan || 'free',
      },
    });
  } catch (error) {
    console.error('Student Stats Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch student stats.' });
  }
});

// GET /api/users/stats/tutor (Tutor Dashboard Stats)
router.get('/stats/tutor', verifyToken, async (req, res) => {
  try {
    const { tuitionsCollection, applicationsCollection, reviewsCollection } = getCollections();
    const tutorEmail = req.user.email;

    const [totalTuitions, activeApproved, pendingApproval, totalApplicants, ratingAgg] =
      await Promise.all([
        tuitionsCollection.countDocuments({ tutorEmail }),
        tuitionsCollection.countDocuments({ tutorEmail, approvalStatus: 'approved', isActive: true }),
        tuitionsCollection.countDocuments({ tutorEmail, approvalStatus: 'pending' }),
        applicationsCollection.countDocuments({ tutorEmail }),
        reviewsCollection
          .aggregate([
            { $match: { tutorEmail } },
            {
              $group: {
                _id: null,
                averageRating: { $avg: '$rating' },
                reviewCount: { $sum: 1 },
              },
            },
          ])
          .toArray(),
      ]);

    const ratingInfo = ratingAgg[0] || { averageRating: 0, reviewCount: 0 };

    res.status(200).json({
      success: true,
      stats: {
        totalTuitions,
        activeApproved,
        pendingApproval,
        totalApplicants,
        averageRating: ratingInfo.averageRating
          ? Math.round(ratingInfo.averageRating * 10) / 10
          : 0,
        reviewCount: ratingInfo.reviewCount || 0,
        plan: req.user.plan || 'free',
      },
    });
  } catch (error) {
    console.error('Tutor Stats Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch tutor stats.' });
  }
});

export default router;
