import express from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../db.js';
import { verifyToken } from '../middlewares/auth.js';

const router = express.Router();

async function getAuthorizedAcceptedApplication(applicationId, userEmail) {
  if (!ObjectId.isValid(applicationId)) {
    return { error: { status: 400, message: 'Invalid application ID format.' } };
  }

  const { applicationsCollection } = getCollections();
  const application = await applicationsCollection.findOne({ _id: new ObjectId(applicationId) });

  if (!application) {
    return { error: { status: 404, message: 'Application not found.' } };
  }

  const isParticipant =
    application.studentEmail === userEmail || application.tutorEmail === userEmail;

  if (!isParticipant) {
    return { error: { status: 403, message: 'You are not a participant in this mentorship match.' } };
  }

  if (application.status !== 'accepted') {
    return {
      error: {
        status: 403,
        message: 'Direct messaging is unlocked only after the tutor accepts the application.',
      },
    };
  }

  return { application };
}

// GET /api/messages/:applicationId (Guarded accepted-match conversation thread)
router.get('/:applicationId', verifyToken, async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { application, error } = await getAuthorizedAcceptedApplication(
      applicationId,
      req.user.email
    );

    if (error) {
      return res.status(error.status).json({ success: false, message: error.message });
    }

    const { messagesCollection } = getCollections();
    const messages = await messagesCollection
      .find({ applicationId: application._id.toString() })
      .sort({ createdAt: 1 })
      .limit(100)
      .toArray();

    res.status(200).json({
      success: true,
      messages,
    });
  } catch (err) {
    console.error('Fetch Messages Error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch messages.' });
  }
});

// POST /api/messages/:applicationId (Send message in accepted-match thread)
router.post('/:applicationId', verifyToken, async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { text } = req.body;

    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (!cleanText || cleanText.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Message text must be between 1 and 1000 characters.',
      });
    }

    const { application, error } = await getAuthorizedAcceptedApplication(
      applicationId,
      req.user.email
    );

    if (error) {
      return res.status(error.status).json({ success: false, message: error.message });
    }

    const newMessage = {
      applicationId: application._id.toString(),
      tuitionId: application.tuitionId,
      senderEmail: req.user.email,
      senderName: req.user.name,
      senderRole: req.user.role,
      text: cleanText,
      createdAt: new Date(),
    };

    const { messagesCollection } = getCollections();
    const result = await messagesCollection.insertOne(newMessage);

    res.status(201).json({
      success: true,
      message: { _id: result.insertedId, ...newMessage },
    });
  } catch (err) {
    console.error('Send Message Error:', err);
    res.status(500).json({ success: false, message: 'Failed to send message.' });
  }
});

export default router;
