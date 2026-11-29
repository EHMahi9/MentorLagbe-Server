/**
 * MentorLagbe Automated Integration Test Suite
 * Executes security, business logic, pagination, reviews, messaging, and payment integration tests.
 */
import dotenv from 'dotenv';
dotenv.config();

const BASE_URL = process.env.TEST_API_URL || 'https://mentorlagbe-server.onrender.com';

const results = [];

function recordResult(id, description, passed, detail = '') {
  results.push({ id, description, passed, detail });
  const label = passed ? 'PASS' : 'FAIL';
  console.log(`[${label}] [${id}] ${description}${detail ? ` (${detail})` : ''}`);
}

async function runTests() {
  console.log(`\n========================================================`);
  console.log(`Starting MentorLagbe Integration Test Suite`);
  console.log(`Target API: ${BASE_URL}`);
  console.log(`========================================================\n`);

  // Step 0: Authenticate test roles to obtain JWT tokens
  let adminToken, tutorToken, studentToken, adminUser;
  try {
    const [aRes, tRes, sRes] = await Promise.all([
      fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@mentorlagbe.com', password: 'Admin@12345' }),
      }).then((r) => r.json()),
      fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'tutor@mentorlagbe.com', password: 'Tutor@12345' }),
      }).then((r) => r.json()),
      fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'student@mentorlagbe.com', password: 'Student@12345' }),
      }).then((r) => r.json()),
    ]);

    adminToken = aRes.token;
    adminUser = aRes.user;
    tutorToken = tRes.token;
    studentToken = sRes.token;

    if (!adminToken || !tutorToken || !studentToken) {
      throw new Error('Failed to obtain test authentication tokens.');
    }
  } catch (err) {
    console.error('Fatal: Authentication setup failed:', err.message);
    process.exit(1);
  }

  // --- Category 1: Security & Role Guards ---

  // SEC-01: Unauthenticated request to protected route
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions/tutor/my-tuitions`);
    recordResult('SEC-01', 'Unauthenticated request to protected route blocked', res.status === 401, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-01', 'Unauthenticated request check', false, e.message);
  }

  // SEC-02: Student accessing Admin route
  try {
    const res = await fetch(`${BASE_URL}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    recordResult('SEC-02', 'Student accessing Admin route blocked', res.status === 403, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-02', 'Student accessing Admin check', false, e.message);
  }

  // SEC-03: Tutor accessing Admin Users route
  try {
    const res = await fetch(`${BASE_URL}/api/admin/users`, {
      headers: { Authorization: `Bearer ${tutorToken}` },
    });
    recordResult('SEC-03', 'Tutor accessing Admin Users blocked', res.status === 403, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-03', 'Tutor accessing Admin Users check', false, e.message);
  }

  // SEC-04: Malformed / Garbage token rejected
  try {
    const res = await fetch(`${BASE_URL}/api/admin/stats`, {
      headers: { Authorization: 'Bearer invalid.garbage.token.xyz' },
    });
    recordResult('SEC-04', 'Malformed/invalid token rejected', res.status === 401, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-04', 'Malformed token check', false, e.message);
  }

  // SEC-05: ReDoS Attack & Regex Special Characters in Search Query
  try {
    const dangerousQuery = encodeURIComponent('(?i)[a-z+*(\\');
    const res = await fetch(`${BASE_URL}/api/tuitions?search=${dangerousQuery}`);
    const data = await res.json();
    recordResult('SEC-05', 'ReDoS injection payload handled safely', res.status === 200 && data.success === true, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-05', 'ReDoS injection payload check', false, e.message);
  }

  // SEC-06: Admin Self-Demotion Lockout Guard
  try {
    const res = await fetch(`${BASE_URL}/api/admin/users/${adminUser._id}/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ role: 'student' }),
    });
    recordResult('SEC-06', 'Admin self-demotion lockout blocked', res.status === 400, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-06', 'Admin self-demotion check', false, e.message);
  }

  // SEC-07: Malformed ObjectId handling
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions/invalid-mongo-id-123`);
    recordResult('SEC-07', 'Malformed ObjectId returns 400 Bad Request', res.status === 400, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-07', 'Malformed ObjectId check', false, e.message);
  }

  // SEC-08: Non-existent ObjectId returns 404
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions/000000000000000000000000`);
    recordResult('SEC-08', 'Non-existent ObjectId returns 404 Not Found', res.status === 404, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-08', 'Non-existent ObjectId check', false, e.message);
  }

  // SEC-09: Unauthorized CORS origin rejected
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions/summary`, {
      headers: { Origin: 'https://evil-untrusted-origin.example' },
    });
    recordResult('SEC-09', 'Unauthorized CORS origin rejected with 403', res.status === 403, `Status: ${res.status}`);
  } catch (e) {
    recordResult('SEC-09', 'CORS origin rejection check', false, e.message);
  }

  // --- Category 2: Tuition, Summary & Pagination Features ---

  // TUI-01: Public Featured Tuitions
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions/featured`);
    const data = await res.json();
    const isOk = res.status === 200 && Array.isArray(data.tuitions) && data.tuitions.length <= 6;
    recordResult('TUI-01', 'Featured tuitions API returns max 6 approved items', isOk, `Count: ${data.tuitions?.length}`);
  } catch (e) {
    recordResult('TUI-01', 'Featured tuitions check', false, e.message);
  }

  // TUI-02: Server-Side Pagination & Filtering
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions?page=1&limit=5&subject=Mathematics`);
    const data = await res.json();
    const isOk = res.status === 200 && data.pagination && data.pagination.limit === 5;
    recordResult('TUI-02', 'Server-side pagination and subject filter working', isOk, `Page: ${data.pagination?.page}, Total: ${data.pagination?.total}`);
  } catch (e) {
    recordResult('TUI-02', 'Pagination check', false, e.message);
  }

  // TUI-03: NaN Pagination Guard
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions?page=abc&limit=xyz`);
    const data = await res.json();
    const isOk =
      res.status === 200 &&
      data.pagination?.page === 1 &&
      data.pagination?.limit === 9;
    recordResult('TUI-03', 'Non-numeric page/limit safely falls back to page=1, limit=9', isOk, `Page: ${data.pagination?.page}, Limit: ${data.pagination?.limit}`);
  } catch (e) {
    recordResult('TUI-03', 'NaN pagination guard check', false, e.message);
  }

  // TUI-04: Live Summary Endpoint
  try {
    const res = await fetch(`${BASE_URL}/api/tuitions/summary`);
    const data = await res.json();
    const s = data.summary;
    const isOk =
      res.status === 200 &&
      data.success === true &&
      typeof s?.totalActive === 'number' &&
      Array.isArray(s?.subjects);
    recordResult('TUI-04', 'Live /api/tuitions/summary returns aggregated counts', isOk, `Active: ${s?.totalActive}, Subjects: ${s?.subjects?.length}`);
  } catch (e) {
    recordResult('TUI-04', 'Tuition summary check', false, e.message);
  }

  // Fetch a sample active tuition for downstream checks
  let sampleTuition;
  try {
    const tRes = await fetch(`${BASE_URL}/api/tuitions?limit=1`).then((r) => r.json());
    sampleTuition = tRes.tuitions?.[0];
  } catch (e) {
    console.warn('Could not fetch sample tuition:', e.message);
  }

  // SEC-10: Public Tuition Detail Redacts Tutor PII
  if (sampleTuition) {
    try {
      const res = await fetch(`${BASE_URL}/api/tuitions/${sampleTuition._id}`);
      const data = await res.json();
      const t = data.tuition;
      const redacted =
        res.status === 200 &&
        t?.contactUnlocked === false &&
        !t?.tutorEmail &&
        !t?.tutorProfile?.phone &&
        !t?.tutorProfile?.email;
      recordResult('SEC-10', 'Public tuition details redact tutor phone and email', redacted, `contactUnlocked: ${t?.contactUnlocked}`);
    } catch (e) {
      recordResult('SEC-10', 'Public tutor PII redaction check', false, e.message);
    }
  } else {
    recordResult('SEC-10', 'Public tutor PII redaction check', false, 'No sample tuition available');
  }

  // --- Category 3: Student Applications & Business Logic ---

  // STU-01: Duplicate application prevention
  if (sampleTuition) {
    try {
      const res1 = await fetch(`${BASE_URL}/api/applications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${studentToken}`,
        },
        body: JSON.stringify({
          tuitionId: sampleTuition._id,
          studentPhone: '01711000000',
          preferredSchedule: '3 days/week',
          studentNote: 'Automated test application note',
        }),
      });

      const res2 = await fetch(`${BASE_URL}/api/applications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${studentToken}`,
        },
        body: JSON.stringify({
          tuitionId: sampleTuition._id,
          studentPhone: '01711000000',
          preferredSchedule: '3 days/week',
          studentNote: 'Duplicate application attempt',
        }),
      });

      const isProtected = res2.status === 409 || res1.status === 409;
      recordResult('STU-01', 'Duplicate student application prevented (409 Conflict)', isProtected, `Status: ${res2.status}`);
    } catch (e) {
      recordResult('STU-01', 'Duplicate application check', false, e.message);
    }
  } else {
    recordResult('STU-01', 'Duplicate student application check', false, 'No sample tuition available');
  }

  // STU-02: Tutor prevented from applying to tuition
  if (sampleTuition) {
    try {
      const res = await fetch(`${BASE_URL}/api/applications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tutorToken}`,
        },
        body: JSON.stringify({
          tuitionId: sampleTuition._id,
          studentPhone: '01811000000',
          preferredSchedule: 'Evening',
        }),
      });
      const isBlocked = res.status === 403 || res.status === 400;
      recordResult('STU-02', 'Tutor prevented from applying to tuition', isBlocked, `Status: ${res.status}`);
    } catch (e) {
      recordResult('STU-02', 'Self application check', false, e.message);
    }
  }

  // --- Category 4: Tutor Post Management & Ownership Guard ---

  // TUT-01: Unauthorized user cannot edit tuition
  if (sampleTuition) {
    try {
      const res = await fetch(`${BASE_URL}/api/tuitions/${sampleTuition._id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ title: 'Unauthorized Edit Attempt' }),
      });
      recordResult('TUT-01', 'Unauthorized user cannot edit tuition (Ownership Guard)', res.status === 403, `Status: ${res.status}`);
    } catch (e) {
      recordResult('TUT-01', 'Ownership guard check', false, e.message);
    }
  }

  // --- Category 5: Reviews & Accepted-Match Messaging ---

  // REV-01: Public recent reviews endpoint
  try {
    const res = await fetch(`${BASE_URL}/api/reviews/recent`);
    const data = await res.json();
    recordResult('REV-01', 'Recent reviews endpoint returns verified list', res.status === 200 && Array.isArray(data.reviews), `Count: ${data.reviews?.length}`);
  } catch (e) {
    recordResult('REV-01', 'Recent reviews check', false, e.message);
  }

  // REV-02: Unaccepted student cannot submit a review
  if (sampleTuition) {
    try {
      const res = await fetch(`${BASE_URL}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${studentToken}`,
        },
        body: JSON.stringify({
          tuitionId: '000000000000000000000001',
          rating: 5,
          comment: 'Trying to review a non-existent or unaccepted tuition.',
        }),
      });
      const blocked = res.status === 403 || res.status === 404;
      recordResult('REV-02', 'Review submission restricted to accepted tuitions', blocked, `Status: ${res.status}`);
    } catch (e) {
      recordResult('REV-02', 'Review guard check', false, e.message);
    }
  }

  // MSG-01: Unauthenticated message access blocked
  try {
    const res = await fetch(`${BASE_URL}/api/messages/000000000000000000000001`);
    recordResult('MSG-01', 'Unauthenticated direct message access blocked', res.status === 401, `Status: ${res.status}`);
  } catch (e) {
    recordResult('MSG-01', 'Message auth check', false, e.message);
  }

  // --- Category 6: Stripe Checkout & Payment Security ---

  // PAY-01: Stripe Checkout Session creation
  let checkoutSessionId = null;
  try {
    const res = await fetch(`${BASE_URL}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tutorToken}`,
      },
      body: JSON.stringify({ planType: 'tutor' }),
    });
    const data = await res.json();
    checkoutSessionId = data.sessionId || null;
    const hasUrl = res.status === 200 && data.success && data.url;
    recordResult('PAY-01', 'Stripe Checkout session generated with redirect URL', Boolean(hasUrl), `URL: ${data.url ? 'Yes' : 'No'}`);
  } catch (e) {
    recordResult('PAY-01', 'Stripe checkout creation check', false, e.message);
  }

  // PAY-02: Strict verification (rejects forged mock session when live Stripe key is active)
  try {
    const isMockMode = Boolean(checkoutSessionId && checkoutSessionId.includes('_mock_'));
    const testSessionId = isMockMode
      ? checkoutSessionId
      : `cs_test_mock_${Date.now()}_forged`;

    const res = await fetch(`${BASE_URL}/api/payments/verify-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tutorToken}`,
      },
      body: JSON.stringify({
        sessionId: testSessionId,
        planName: 'Pro Tutor Plan',
        amount: 15,
      }),
    });
    const data = await res.json();

    if (isMockMode) {
      const handled = res.status === 200 && data.success === true;
      recordResult('PAY-02', 'Sandbox mock verification succeeds only in non-live mode', handled, `Status: ${res.status}`);
    } else {
      const rejected = res.status === 400 && data.success === false;
      recordResult('PAY-02', 'Forged mock session ID rejected when live Stripe is active', rejected, `Status: ${res.status}`);
    }
  } catch (e) {
    recordResult('PAY-02', 'Payment verification security check', false, e.message);
  }

  // --- Final Summary Report ---
  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  console.log(`\n========================================================`);
  console.log(`Test Execution Finished`);
  console.log(`Score: ${passedCount} / ${totalCount} Passed (${Math.round((passedCount / totalCount) * 100)}%)`);
  console.log(`========================================================\n`);

  if (passedCount < totalCount) {
    process.exit(1);
  }
}

runTests();
