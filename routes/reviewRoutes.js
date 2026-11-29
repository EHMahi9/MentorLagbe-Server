import express from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../db.js';
import { verifyToken, verifyStudent } from '../middlewares/auth.js';

const router = express.Router();

// GET /api/reviews/recent (Public: Latest verified student reviews for homepage)
router.get('/recent', async (req, res) => {
  try {
    const { reviewsCollection } = getCollections();
    const reviews = await reviewsCollection
      .find({})
      .sort({ createdAt: -1 })
      .limit(6)
      .project({ studentEmail: 0, tutorEmail: 0 })
      .toArray();

    res.status(200).json({
      success: true,
      reviews,
    });
  } catch (error) {
    console.error('Recent Reviews Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch recent reviews.' });
  }
});

// GET /api/reviews/tuition/:tuitionId (Public: Reviews & average rating for a tuition)
router.get('/tuition/:tuitionId', async (req, res) => {
  try {
    const { tuitionId } = req.params;
    if (!ObjectId.isValid(tuitionId)) {
      return res.status(400).json({ success: false, message: 'Invalid tuition ID format.' });
    }

    const { reviewsCollection } = getCollections();
    const [reviews, agg] = await Promise.all([
      reviewsCollection
        .find({ tuitionId })
        .sort({ createdAt: -1 })
        .project({ tutorEmail: 0 })
        .toArray(),
      reviewsCollection
        .aggregate([
          { $match: { tuitionId } },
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

    const summary = agg[0]
      ? {
          averageRating: Math.round(agg[0].averageRating * 10) / 10,
          reviewCount: agg[0].reviewCount,
        }
      : { averageRating: 0, reviewCount: 0 };

    res.status(200).json({
      success: true,
      reviews,
      summary,
    });
  } catch (error) {
    console.error('Tuition Reviews Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch reviews.' });
  }
});

// POST /api/reviews (Protected: Only students with an accepted application can review)
router.post('/', verifyToken, verifyStudent, async (req, res) => {
  try {
    const { tuitionId, rating, comment } = req.body;

    if (!tuitionId || !ObjectId.isValid(tuitionId)) {
      return res.status(400).json({ success: false, message: 'Valid tuition ID is required.' });
    }

    const numericRating = Number(rating);
    if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
      return res.status(400).json({
        success: false,
        message: 'Rating must be a whole number between 1 and 5.',
      });
    }

    const cleanComment = typeof comment === 'string' ? comment.trim() : '';
    if (cleanComment.length < 5 || cleanComment.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Review comment must be between 5 and 1000 characters.',
      });
    }

    const { tuitionsCollection, applicationsCollection, reviewsCollection } = getCollections();

    const [tuition, acceptedApp] = await Promise.all([
      tuitionsCollection.findOne({ _id: new ObjectId(tuitionId) }),
      applicationsCollection.findOne({
        tuitionId,
        studentEmail: req.user.email,
        status: 'accepted',
      }),
    ]);

    if (!tuition) {
      return res.status(404).json({ success: false, message: 'Tuition not found.' });
    }

    if (!acceptedApp) {
      return res.status(403).json({
        success: false,
        message: 'Only students with an accepted application for this tuition can leave a review.',
      });
    }

    const now = new Date();
    await reviewsCollection.updateOne(
      { tuitionId, studentEmail: req.user.email },
      {
        $set: {
          tuitionId,
          tuitionTitle: tuition.title,
          subject: tuition.subject,
          tutorEmail: tuition.tutorEmail,
          tutorName: tuition.tutorName,
          studentEmail: req.user.email,
          studentName: req.user.name,
          studentImage: req.user.image || '',
          rating: numericRating,
          comment: cleanComment,
          updatedAt: now,
        },
        $setOnInsert: {
          createdAt: now,
        },
      },
      { upsert: true }
    );

    const saved = await reviewsCollection.findOne(
      { tuitionId, studentEmail: req.user.email },
      { projection: { tutorEmail: 0 } }
    );

    res.status(201).json({
      success: true,
      message: 'Review submitted successfully.',
      review: saved,
    });
  } catch (error) {
    console.error('Submit Review Error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit review.' });
  }
});

// DELETE /api/reviews/:id (Protected: Review author or Admin)
router.delete('/:id', verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid review ID format.' });
    }

    const { reviewsCollection } = getCollections();
    const review = await reviewsCollection.findOne({ _id: new ObjectId(id) });

    if (!review) {
      return res.status(404).json({ success: false, message: 'Review not found.' });
    }

    if (review.studentEmail !== req.user.email && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this review.' });
    }

    await reviewsCollection.deleteOne({ _id: new ObjectId(id) });

    res.status(200).json({
      success: true,
      message: 'Review deleted.',
    });
  } catch (error) {
    console.error('Delete Review Error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete review.' });
  }
});

export default router;
