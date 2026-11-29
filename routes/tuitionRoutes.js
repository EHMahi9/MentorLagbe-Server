import express from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../db.js';
import { verifyToken, verifyTutor, optionalAuth } from '../middlewares/auth.js';

const router = express.Router();

const VALID_DAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const VALID_MODES = ['Online', 'Offline'];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSafeHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function sanitizeScheduleSlots(slots) {
  if (!Array.isArray(slots)) return [];
  return slots
    .slice(0, 7)
    .map((slot) => ({
      day: typeof slot?.day === 'string' && VALID_DAYS.includes(slot.day.trim()) ? slot.day.trim() : null,
      startTime: typeof slot?.startTime === 'string' ? slot.startTime.trim().slice(0, 20) : '',
      endTime: typeof slot?.endTime === 'string' ? slot.endTime.trim().slice(0, 20) : '',
    }))
    .filter((slot) => slot.day && slot.startTime && slot.endTime);
}

async function enrichTuitionsWithMeta(tuitions) {
  if (!tuitions.length) return [];
  const { reviewsCollection, usersCollection } = getCollections();

  const tuitionIds = tuitions.map((t) => t._id.toString());
  const tutorEmails = Array.from(new Set(tuitions.map((t) => t.tutorEmail).filter(Boolean)));

  const [reviewAgg, tutors] = await Promise.all([
    reviewsCollection
      .aggregate([
        { $match: { tuitionId: { $in: tuitionIds } } },
        {
          $group: {
            _id: '$tuitionId',
            averageRating: { $avg: '$rating' },
            reviewCount: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    usersCollection
      .find({ email: { $in: tutorEmails } }, { projection: { email: 1, plan: 1 } })
      .toArray(),
  ]);

  const ratingMap = new Map(
    reviewAgg.map((r) => [
      r._id,
      {
        averageRating: Math.round(r.averageRating * 10) / 10,
        reviewCount: r.reviewCount,
      },
    ])
  );
  const planMap = new Map(tutors.map((u) => [u.email, u.plan || 'free']));

  return tuitions.map((t) => {
    const rating = ratingMap.get(t._id.toString()) || { averageRating: 0, reviewCount: 0 };
    return {
      ...t,
      tutorPlan: planMap.get(t.tutorEmail) || 'free',
      averageRating: rating.averageRating,
      reviewCount: rating.reviewCount,
    };
  });
}

// GET /api/tuitions/summary (Live MongoDB marketplace counts for homepage & filters)
router.get('/summary', async (req, res) => {
  try {
    const { tuitionsCollection, reviewsCollection } = getCollections();

    const [facetResult, reviewStats] = await Promise.all([
      tuitionsCollection
        .aggregate([
          { $match: { approvalStatus: 'approved', isActive: true } },
          {
            $facet: {
              totals: [{ $count: 'totalActive' }],
              byMode: [{ $group: { _id: '$mode', count: { $sum: 1 } } }],
              bySubject: [
                { $group: { _id: '$subject', count: { $sum: 1 } } },
                { $sort: { count: -1, _id: 1 } },
              ],
              tutors: [{ $group: { _id: '$tutorEmail' } }, { $count: 'totalTutors' }],
            },
          },
        ])
        .toArray(),
      reviewsCollection
        .aggregate([
          {
            $group: {
              _id: null,
              totalReviews: { $sum: 1 },
              averageRating: { $avg: '$rating' },
            },
          },
        ])
        .toArray(),
    ]);

    const facet = facetResult[0] || {};
    const totalActive = facet.totals?.[0]?.totalActive || 0;
    const totalTutors = facet.tutors?.[0]?.totalTutors || 0;

    const modeCounts = { Online: 0, Offline: 0 };
    for (const item of facet.byMode || []) {
      if (item._id === 'Online') modeCounts.Online = item.count;
      if (item._id === 'Offline') modeCounts.Offline = item.count;
    }

    const subjects = (facet.bySubject || []).map((s) => ({
      name: s._id,
      count: s.count,
    }));

    const reviewAgg = reviewStats[0] || { totalReviews: 0, averageRating: 0 };

    res.status(200).json({
      success: true,
      summary: {
        totalActive,
        onlineCount: modeCounts.Online,
        offlineCount: modeCounts.Offline,
        totalTutors,
        totalSubjects: subjects.length,
        subjects,
        totalReviews: reviewAgg.totalReviews || 0,
        averageRating: reviewAgg.averageRating
          ? Math.round(reviewAgg.averageRating * 10) / 10
          : 0,
      },
    });
  } catch (error) {
    console.error('Tuition Summary Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to load tuition summary.',
    });
  }
});

// GET /api/tuitions (Public Browse with Search, Filter & Server-side Pagination)
router.get('/', async (req, res) => {
  try {
    const {
      search,
      subject,
      classLevel,
      mode,
      page = '1',
      limit = '9',
      sortBy = 'createdAt',
      order = 'desc',
    } = req.query;

    const query = {
      approvalStatus: 'approved',
      isActive: true,
    };

    if (search && String(search).trim() !== '') {
      const safeSearch = escapeRegex(String(search).trim());
      const searchRegex = new RegExp(safeSearch, 'i');
      query.$or = [
        { title: searchRegex },
        { subject: searchRegex },
        { location: searchRegex },
        { tutorName: searchRegex },
      ];
    }

    if (subject && subject !== 'All') {
      const safeSubject = escapeRegex(String(subject).trim());
      query.subject = new RegExp(`^${safeSubject}$`, 'i');
    }

    if (classLevel && classLevel !== 'All') {
      const safeClass = escapeRegex(String(classLevel).trim());
      query.classLevel = new RegExp(`^${safeClass}$`, 'i');
    }

    if (mode && mode !== 'All' && VALID_MODES.includes(String(mode))) {
      query.mode = String(mode);
    }

    const parsedPage = Number.parseInt(String(page), 10);
    const pageNum = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

    const parsedLimit = Number.parseInt(String(limit), 10);
    const limitNum = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(50, parsedLimit) : 9;

    const skip = (pageNum - 1) * limitNum;

    const { tuitionsCollection } = getCollections();
    const total = await tuitionsCollection.countDocuments(query);

    // Boost PRO tutors in default listing while honoring explicit fee sorting
    const sortStage =
      sortBy === 'monthlyFee'
        ? { monthlyFee: order === 'asc' ? 1 : -1, createdAt: -1 }
        : { isProTutor: -1, createdAt: order === 'asc' ? 1 : -1 };

    const rawTuitions = await tuitionsCollection
      .aggregate([
        { $match: query },
        {
          $lookup: {
            from: 'users',
            localField: 'tutorEmail',
            foreignField: 'email',
            as: 'tutorDoc',
          },
        },
        {
          $addFields: {
            isProTutor: {
              $cond: [{ $eq: [{ $arrayElemAt: ['$tutorDoc.plan', 0] }, 'pro'] }, 1, 0],
            },
          },
        },
        { $sort: sortStage },
        { $skip: skip },
        { $limit: limitNum },
        { $project: { tutorDoc: 0, isProTutor: 0 } },
      ])
      .toArray();

    const tuitions = await enrichTuitionsWithMeta(rawTuitions);

    res.status(200).json({
      success: true,
      tuitions,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum) || 1,
      },
    });
  } catch (error) {
    console.error('Fetch Tuitions Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch tuitions.',
    });
  }
});

// GET /api/tuitions/featured (6 latest approved & active tuitions for Landing Page)
router.get('/featured', async (req, res) => {
  try {
    const { tuitionsCollection } = getCollections();
    const rawTuitions = await tuitionsCollection
      .find({ approvalStatus: 'approved', isActive: true })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    const tuitions = await enrichTuitionsWithMeta(rawTuitions);

    res.status(200).json({
      success: true,
      tuitions,
    });
  } catch (error) {
    console.error('Featured Tuitions Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch featured tuitions.',
    });
  }
});

// GET /api/tuitions/tutor/my-tuitions (Protected: Tutor's own tuitions)
router.get('/tutor/my-tuitions', verifyToken, verifyTutor, async (req, res) => {
  try {
    const { tuitionsCollection } = getCollections();
    const tuitions = await tuitionsCollection
      .find({ tutorEmail: req.user.email })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      tuitions,
    });
  } catch (error) {
    console.error('My Tuitions Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch tutor tuitions.',
    });
  }
});

// GET /api/tuitions/:id (Public Single Tuition Details with Guarded Contact Reveal)
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid tuition ID format.',
      });
    }

    const { tuitionsCollection, usersCollection, applicationsCollection, reviewsCollection } =
      getCollections();

    const tuition = await tuitionsCollection.findOne({ _id: new ObjectId(id) });

    if (!tuition) {
      return res.status(404).json({
        success: false,
        message: 'Tuition not found.',
      });
    }

    const isOwner = req.user?.email === tuition.tutorEmail;
    const isAdmin = req.user?.role === 'admin';

    if ((tuition.approvalStatus !== 'approved' || !tuition.isActive) && !isOwner && !isAdmin) {
      return res.status(404).json({
        success: false,
        message: 'Tuition not found.',
      });
    }

    // Determine whether the authenticated student has an accepted application
    let acceptedApplication = null;
    if (req.user?.role === 'student') {
      acceptedApplication = await applicationsCollection.findOne({
        tuitionId: tuition._id.toString(),
        studentEmail: req.user.email,
        status: 'accepted',
      });
    }

    const canViewContact = Boolean(isOwner || isAdmin || acceptedApplication);

    const [tutor, ratingAgg] = await Promise.all([
      usersCollection.findOne(
        { email: tuition.tutorEmail },
        {
          projection: canViewContact
            ? { name: 1, image: 1, bio: 1, plan: 1, email: 1, phone: 1 }
            : { name: 1, image: 1, bio: 1, plan: 1 },
        }
      ),
      reviewsCollection
        .aggregate([
          { $match: { tuitionId: tuition._id.toString() } },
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

    const ratingSummary = ratingAgg[0]
      ? {
          averageRating: Math.round(ratingAgg[0].averageRating * 10) / 10,
          reviewCount: ratingAgg[0].reviewCount,
        }
      : { averageRating: 0, reviewCount: 0 };

    // Redact raw tutorEmail from public payload unless contact is unlocked
    const { tutorEmail, ...publicTuition } = tuition;

    res.status(200).json({
      success: true,
      tuition: {
        ...publicTuition,
        ...(canViewContact ? { tutorEmail } : {}),
        tutorProfile: tutor || null,
        contactUnlocked: canViewContact,
        acceptedApplicationId: acceptedApplication ? acceptedApplication._id.toString() : null,
        averageRating: ratingSummary.averageRating,
        reviewCount: ratingSummary.reviewCount,
      },
    });
  } catch (error) {
    console.error('Single Tuition Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch tuition details.',
    });
  }
});

// POST /api/tuitions (Protected: Tutor create tuition post)
router.post('/', verifyToken, verifyTutor, async (req, res) => {
  try {
    const {
      title,
      subject,
      classLevel,
      mode,
      location,
      monthlyFee,
      daysPerWeek,
      scheduleSlots,
      bannerImage,
      description,
    } = req.body;

    if (!title || !subject || !classLevel || monthlyFee === undefined || !description) {
      return res.status(400).json({
        success: false,
        message: 'Please fill in all required fields.',
      });
    }

    const numericFee = Number(monthlyFee);
    if (!Number.isFinite(numericFee) || numericFee <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Monthly fee must be a valid positive number.',
      });
    }

    const safeMode = VALID_MODES.includes(mode) ? mode : 'Online';

    if (bannerImage && !isSafeHttpUrl(bannerImage)) {
      return res.status(400).json({
        success: false,
        message: 'Banner image must be a valid http(s) URL.',
      });
    }

    const { tuitionsCollection } = getCollections();

    // Enforce 2-post limit for Free Plan Tutors
    if (req.user.plan !== 'pro') {
      const existingCount = await tuitionsCollection.countDocuments({
        tutorEmail: req.user.email,
        isActive: true,
      });

      if (existingCount >= 2) {
        return res.status(403).json({
          success: false,
          limitReached: true,
          message:
            'Free Plan allows a maximum of 2 active tuition posts. Upgrade to the Pro Plan for unlimited posts and priority placement.',
        });
      }
    }

    const cleanSlots = sanitizeScheduleSlots(scheduleSlots);

    const newTuition = {
      title: String(title).trim(),
      subject: String(subject).trim(),
      classLevel: String(classLevel).trim(),
      mode: safeMode,
      location: location
        ? String(location).trim()
        : safeMode === 'Online'
        ? 'Online (Zoom / Meet)'
        : 'In-person',
      monthlyFee: numericFee,
      daysPerWeek:
        daysPerWeek ||
        (cleanSlots.length > 0 ? `${cleanSlots.length} days / week` : '3 days / week'),
      scheduleSlots: cleanSlots,
      bannerImage:
        bannerImage ||
        'https://images.unsplash.com/photo-1513258496099-48168024aec0?auto=format&fit=crop&w=1200&q=80',
      description: String(description).trim(),
      tutorName: req.user.name,
      tutorEmail: req.user.email,
      approvalStatus: 'pending',
      isActive: true,
      createdAt: new Date(),
    };

    const result = await tuitionsCollection.insertOne(newTuition);

    res.status(201).json({
      success: true,
      message: 'Tuition post created successfully and submitted for Admin approval.',
      tuitionId: result.insertedId,
      tuition: { _id: result.insertedId, ...newTuition },
    });
  } catch (error) {
    console.error('Create Tuition Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create tuition post.',
    });
  }
});

// PUT /api/tuitions/:id (Protected: Tutor edit own tuition)
router.put('/:id', verifyToken, verifyTutor, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid ID format.' });
    }

    const { tuitionsCollection } = getCollections();
    const tuition = await tuitionsCollection.findOne({ _id: new ObjectId(id) });

    if (!tuition) {
      return res.status(404).json({ success: false, message: 'Tuition not found.' });
    }

    if (tuition.tutorEmail !== req.user.email) {
      return res.status(403).json({ success: false, message: 'Not authorized to edit this tuition.' });
    }

    const {
      title,
      subject,
      classLevel,
      mode,
      location,
      monthlyFee,
      daysPerWeek,
      scheduleSlots,
      bannerImage,
      description,
    } = req.body;

    if (monthlyFee !== undefined) {
      const numFee = Number(monthlyFee);
      if (!Number.isFinite(numFee) || numFee <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Monthly fee must be a valid positive number.',
        });
      }
    }

    if (mode !== undefined && !VALID_MODES.includes(mode)) {
      return res.status(400).json({
        success: false,
        message: "Mode must be either 'Online' or 'Offline'.",
      });
    }

    if (bannerImage !== undefined && bannerImage !== '' && !isSafeHttpUrl(bannerImage)) {
      return res.status(400).json({
        success: false,
        message: 'Banner image must be a valid http(s) URL.',
      });
    }

    // Re-queue previously rejected listings for moderation when edited
    const nextApprovalStatus =
      tuition.approvalStatus === 'rejected' ? 'pending' : tuition.approvalStatus;

    const updateDoc = {
      $set: {
        ...(title && { title: String(title).trim() }),
        ...(subject && { subject: String(subject).trim() }),
        ...(classLevel && { classLevel: String(classLevel).trim() }),
        ...(mode && { mode }),
        ...(location && { location: String(location).trim() }),
        ...(monthlyFee !== undefined && { monthlyFee: Number(monthlyFee) }),
        ...(daysPerWeek && { daysPerWeek: String(daysPerWeek).trim() }),
        ...(scheduleSlots !== undefined && { scheduleSlots: sanitizeScheduleSlots(scheduleSlots) }),
        ...(bannerImage && { bannerImage: String(bannerImage).trim() }),
        ...(description && { description: String(description).trim() }),
        approvalStatus: nextApprovalStatus,
        updatedAt: new Date(),
      },
    };

    await tuitionsCollection.updateOne({ _id: new ObjectId(id) }, updateDoc);

    res.status(200).json({
      success: true,
      message:
        tuition.approvalStatus === 'rejected'
          ? 'Tuition updated and resubmitted for admin review.'
          : 'Tuition post updated successfully.',
    });
  } catch (error) {
    console.error('Update Tuition Error:', error);
    res.status(500).json({ success: false, message: 'Failed to update tuition.' });
  }
});

// DELETE /api/tuitions/:id (Protected: Tutor delete own tuition)
router.delete('/:id', verifyToken, verifyTutor, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid ID format.' });
    }

    const { tuitionsCollection } = getCollections();
    const tuition = await tuitionsCollection.findOne({ _id: new ObjectId(id) });

    if (!tuition) {
      return res.status(404).json({ success: false, message: 'Tuition not found.' });
    }

    if (tuition.tutorEmail !== req.user.email && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this tuition.' });
    }

    await tuitionsCollection.deleteOne({ _id: new ObjectId(id) });

    res.status(200).json({
      success: true,
      message: 'Tuition post deleted successfully.',
    });
  } catch (error) {
    console.error('Delete Tuition Error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete tuition.' });
  }
});

// PATCH /api/tuitions/:id/toggle-active (Protected: Tutor toggle active/closed)
router.patch('/:id/toggle-active', verifyToken, verifyTutor, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid ID format.' });
    }

    const { tuitionsCollection } = getCollections();
    const tuition = await tuitionsCollection.findOne({ _id: new ObjectId(id) });

    if (!tuition) {
      return res.status(404).json({ success: false, message: 'Tuition not found.' });
    }

    if (tuition.tutorEmail !== req.user.email) {
      return res.status(403).json({ success: false, message: 'Not authorized.' });
    }

    const newActiveState = !tuition.isActive;
    await tuitionsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { isActive: newActiveState } }
    );

    res.status(200).json({
      success: true,
      isActive: newActiveState,
      message: `Tuition status is now ${newActiveState ? 'Active' : 'Closed'}.`,
    });
  } catch (error) {
    console.error('Toggle Active Error:', error);
    res.status(500).json({ success: false, message: 'Failed to update status.' });
  }
});

export default router;
