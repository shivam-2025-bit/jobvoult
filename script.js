// ============================================================
// script.js — JobVault Frontend Logic
// Handles: Auth, Apify fetch, Job display, Razorpay, Dashboard
// ============================================================

import { auth, db } from './firebase-config.js';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  doc, setDoc, getDoc, getDocs, addDoc, collection,
  query, where, orderBy, serverTimestamp, limit, startAfter
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ─── CONFIGURATION ───────────────────────────────────────────────────────────
const CONFIG = {
  // Apify: get your token at https://console.apify.com/account/integrations
  // Replace with your Actor ID and token
  APIFY_TOKEN:    "LhmSYiF7tCqvowzx86L7ZGK4B",
  APIFY_ACTOR_ID: "thirdwatch/naukri-jobs-scraper",  // or any jobs actor
  APIFY_RUN_ID:   "HJrM7DGXaGW0Bnm9h",      // optional: use a specific run

  // Razorpay: get from https://dashboard.razorpay.com
  RAZORPAY_KEY_ID: "api rzp_live_SfEACZTpiveGrI",

  JOBS_PER_PAGE: 9
};

// ─── STATE ───────────────────────────────────────────────────────────────────
let currentUser      = null;
let allJobs          = [];        // all jobs loaded (from Firestore or Apify)
let filteredJobs     = [];        // after category/search filter
let currentPage      = 1;
let currentCategory  = "all";
let currentSearch    = "";
let userUnlocked     = new Set(); // jobIds the user has unlocked

// ─── DOM REFS ────────────────────────────────────────────────────────────────
const jobsGrid       = document.getElementById('jobsGrid');
const jobsCount      = document.getElementById('jobsCount');
const pagination     = document.getElementById('pagination');
const categoriesGrid = document.getElementById('categoriesGrid');
const searchInput    = document.getElementById('heroSearch');

// ─── ON LOAD ─────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  setupNavHamburger();
  setupDarkModeToggle();
  setupAuthListeners();
  await loadJobs();
  renderCategories();
  applyFilters();
});

// ─── AUTH STATE ──────────────────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  updateNavForAuth(user);
  if (user) {
    await loadUserUnlocked(user.uid);
    renderJobs(); // re-render to show unlocked state
  }
});

function updateNavForAuth(user) {
  const btnSignIn   = document.getElementById('btnSignIn');
  const btnSignUp   = document.getElementById('btnSignUp');
  const btnSignOut  = document.getElementById('btnSignOut');
  const btnDashboard = document.getElementById('btnDashboard');
  if (user) {
    btnSignIn   && (btnSignIn.classList.add('hidden'));
    btnSignUp   && (btnSignUp.classList.add('hidden'));
    btnSignOut  && (btnSignOut.classList.remove('hidden'));
    btnDashboard && (btnDashboard.classList.remove('hidden'));
  } else {
    btnSignIn   && (btnSignIn.classList.remove('hidden'));
    btnSignUp   && (btnSignUp.classList.remove('hidden'));
    btnSignOut  && (btnSignOut.classList.add('hidden'));
    btnDashboard && (btnDashboard.classList.add('hidden'));
  }
}

// ─── LOAD JOBS ───────────────────────────────────────────────────────────────
// Priority: Firestore (admin-managed jobs) → Apify live fetch
async function loadJobs() {
  showLoadingSkeletons();
  try {
    // 1. Try Firestore first
    const snap = await getDocs(
      query(collection(db, 'jobs'), orderBy('createdAt', 'desc'), limit(200))
    );
    if (!snap.empty) {
      allJobs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      console.log(`✅ Loaded ${allJobs.length} jobs from Firestore`);
    } else {
      // 2. Fallback: fetch from Apify and cache into Firestore
      allJobs = await fetchFromApify();
      await cacheJobsToFirestore(allJobs);
    }
  } catch (err) {
    console.error('Job load error:', err);
    allJobs = getMockJobs(); // demo fallback
    showToast('Using demo jobs — connect Firebase & Apify for live data', 'error');
  }
  filteredJobs = [...allJobs];
}

// ─── APIFY INTEGRATION ───────────────────────────────────────────────────────
async function fetchFromApify() {
  try {
    // Option A: Run actor and wait (use for fresh data)
    // const runRes = await fetch(
    //   `https://api.apify.com/v2/acts/${CONFIG.APIFY_ACTOR_ID}/runs?token=${CONFIG.APIFY_TOKEN}`,
    //   { method: 'POST', headers: {'Content-Type':'application/json'},
    //     body: JSON.stringify({ queries: ['software engineer', 'finance', 'government jobs india'] }) }
    // );
    // const run = await runRes.json();
    // const runId = run.data.id;
    // await waitForApifyRun(runId);

    // Option B: Fetch from last dataset (pre-run actor from Apify console)
    const res = await fetch(
      `https://api.apify.com/v2/acts/${CONFIG.APIFY_ACTOR_ID}/runs/last/dataset/items?token=${CONFIG.APIFY_TOKEN}&limit=200`
    );
    const items = await res.json();
    return parseApifyJobs(items);
  } catch (err) {
    console.warn('Apify fetch failed, using demo data', err);
    return getMockJobs();
  }
}

// Parse raw Apify items into our job schema
function parseApifyJobs(items) {
  return items.map((item, idx) => ({
    id:          item.id || `apify_${idx}`,
    title:       item.title || item.positionName || 'Job Title',
    company:     item.company || item.companyName || 'Company',
    location:    item.location || item.city || 'Remote',
    salary:      item.salary || item.salaryText || '',
    description: item.description || item.jobText || '',
    url:         item.url || item.jobUrl || '#',
    category:    inferCategory(item.title || ''),
    isPremium:   idx % 3 === 0, // every 3rd job is premium (customize)
    price:       99,            // default premium price ₹99
    postedAt:    item.datePosted || new Date().toISOString(),
    isNew:       isNewJob(item.datePosted),
    apifyId:     item.id || '',
  }));
}

// ─── CACHE APIFY JOBS TO FIRESTORE ───────────────────────────────────────────
async function cacheJobsToFirestore(jobs) {
  try {
    const batch = jobs.slice(0, 50); // limit first batch
    for (const job of batch) {
      await setDoc(doc(db, 'jobs', job.id), { ...job, createdAt: serverTimestamp() });
    }
    console.log('✅ Jobs cached to Firestore');
  } catch (err) {
    console.warn('Could not cache to Firestore:', err);
  }
}

// ─── CATEGORIES ──────────────────────────────────────────────────────────────
const CATEGORIES = [
  { id: 'all',        icon: '⚡', label: 'All Jobs' },
  { id: 'IT',         icon: '💻', label: 'IT & Tech' },
  { id: 'Government', icon: '🏛️', label: 'Government' },
  { id: 'Finance',    icon: '📊', label: 'Finance' },
  { id: 'Remote',     icon: '🌐', label: 'Remote' },
  { id: 'Healthcare', icon: '🏥', label: 'Healthcare' },
  { id: 'Education',  icon: '📚', label: 'Education' },
  { id: 'Sales',      icon: '🤝', label: 'Sales' },
  { id: 'Design',     icon: '🎨', label: 'Design' },
  { id: 'Other',      icon: '📁', label: 'Other' },
];

function renderCategories() {
  if (!categoriesGrid) return;
  categoriesGrid.innerHTML = CATEGORIES.map(cat => {
    const count = cat.id === 'all'
      ? allJobs.length
      : allJobs.filter(j => j.category === cat.id).length;
    return `
      <div class="category-card ${currentCategory === cat.id ? 'active' : ''}"
           onclick="selectCategory('${cat.id}')">
        <div class="category-icon">${cat.icon}</div>
        <div class="category-name">${cat.label}</div>
        <div class="category-count">${count} jobs</div>
      </div>`;
  }).join('');
}

window.selectCategory = function(catId) {
  currentCategory = catId;
  currentPage = 1;
  document.querySelectorAll('.category-card').forEach(c => c.classList.remove('active'));
  event.currentTarget.classList.add('active');
  applyFilters();
};

// ─── FILTERS ─────────────────────────────────────────────────────────────────
function applyFilters() {
  const sortValue = document.getElementById('sortSelect')?.value || 'newest';
  filteredJobs = allJobs.filter(job => {
    const matchCat = currentCategory === 'all' || job.category === currentCategory;
    const matchSearch = !currentSearch ||
      job.title.toLowerCase().includes(currentSearch) ||
      job.company.toLowerCase().includes(currentSearch) ||
      job.location.toLowerCase().includes(currentSearch);
    return matchCat && matchSearch;
  });

  // Sort
  if (sortValue === 'salary') {
    filteredJobs.sort((a, b) => parseSalary(b.salary) - parseSalary(a.salary));
  } else if (sortValue === 'premium_first') {
    filteredJobs.sort((a, b) => b.isPremium - a.isPremium);
  } else if (sortValue === 'free_first') {
    filteredJobs.sort((a, b) => a.isPremium - b.isPremium);
  }
  // newest is default (already sorted by Firestore)

  renderJobs();
  renderPagination();
  if (jobsCount) jobsCount.textContent = `${filteredJobs.length} jobs found`;
}

// Search handler
window.handleSearch = function() {
  currentSearch = searchInput.value.toLowerCase().trim();
  currentPage = 1;
  applyFilters();
};

// ─── RENDER JOBS ─────────────────────────────────────────────────────────────
function renderJobs() {
  if (!jobsGrid) return;
  const start = (currentPage - 1) * CONFIG.JOBS_PER_PAGE;
  const page  = filteredJobs.slice(start, start + CONFIG.JOBS_PER_PAGE);

  if (page.length === 0) {
    jobsGrid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:60px;color:var(--text-muted)">
      <div style="font-size:2.5rem;margin-bottom:12px">🔍</div>
      <div style="font-family:var(--font-display);font-weight:700;font-size:1.2rem">No jobs found</div>
      <div style="margin-top:8px">Try a different category or search term</div>
    </div>`;
    return;
  }
  jobsGrid.innerHTML = page.map(job => buildJobCard(job)).join('');
}

function buildJobCard(job) {
  const isUnlocked = !job.isPremium || userUnlocked.has(job.id);
  const companyInitial = (job.company || 'J')[0].toUpperCase();

  // Build badges
  const badges = [
    job.isPremium ? '<span class="badge badge-premium">⭐ Premium</span>' : '<span class="badge badge-free">✓ Free</span>',
    job.location?.toLowerCase().includes('remote') ? '<span class="badge badge-remote">Remote</span>' : '',
    job.isNew ? '<span class="badge badge-new">New</span>' : '',
  ].filter(Boolean).join('');

  const salaryHtml = job.salary
    ? `<span class="job-salary">${job.salary}</span>`
    : `<span class="job-salary-empty">Salary not disclosed</span>`;

  if (job.isPremium && !isUnlocked) {
    // Premium locked card
    return `
    <div class="job-card premium-locked" data-id="${job.id}">
      <div class="job-premium-body">
        <div class="job-card-header">
          <div class="job-company-logo">${companyInitial}</div>
          <div class="job-badges">${badges}</div>
        </div>
        <div class="job-title">${escapeHtml(job.title)}</div>
        <div class="job-company">${escapeHtml(job.company)}</div>
        <div class="job-meta">
          <span class="job-meta-item">${svgPin()} ${escapeHtml(job.location)}</span>
        </div>
        <div class="job-footer">${salaryHtml}</div>
      </div>
      <div class="job-lock-overlay">
        <div class="lock-icon">🔒</div>
        <div class="lock-text">Premium Job</div>
        <div class="lock-price">₹${job.price || 99}</div>
        <button class="btn-unlock" onclick="openPaymentModal('${job.id}')">Unlock Now</button>
      </div>
    </div>`;
  }

  // Free / unlocked card
  return `
  <div class="job-card" data-id="${job.id}" onclick="openJobDetail('${job.id}')">
    <div class="job-card-header">
      <div class="job-company-logo">${companyInitial}</div>
      <div class="job-badges">${badges}</div>
    </div>
    <div class="job-title">${escapeHtml(job.title)}</div>
    <div class="job-company">${escapeHtml(job.company)}</div>
    <div class="job-meta">
      <span class="job-meta-item">${svgPin()} ${escapeHtml(job.location)}</span>
      ${job.salary ? `<span class="job-meta-item">${svgMoney()} ${escapeHtml(job.salary)}</span>` : ''}
    </div>
    <div class="job-footer">
      ${salaryHtml}
      <button class="btn-view" onclick="event.stopPropagation();openJobDetail('${job.id}')">View Details</button>
    </div>
  </div>`;
}

// ─── JOB DETAIL MODAL ────────────────────────────────────────────────────────
window.openJobDetail = function(jobId) {
  const job = allJobs.find(j => j.id === jobId);
  if (!job) return;
  const modal = document.getElementById('jobDetailModal');
  document.getElementById('jobDetailContent').innerHTML = `
    <div class="job-detail-header">
      <div class="job-badges" style="margin-bottom:12px">
        ${job.isPremium ? '<span class="badge badge-premium">⭐ Premium</span>' : '<span class="badge badge-free">✓ Free</span>'}
        ${job.isNew ? '<span class="badge badge-new">New</span>' : ''}
      </div>
      <div class="job-detail-title">${escapeHtml(job.title)}</div>
      <div class="job-detail-company">${escapeHtml(job.company)}</div>
    </div>
    <div class="job-detail-meta">
      <span class="job-meta-item">${svgPin()} ${escapeHtml(job.location)}</span>
      ${job.salary ? `<span class="job-meta-item">${svgMoney()} ${escapeHtml(job.salary)}</span>` : ''}
    </div>
    <div class="detail-section-title">Job Description</div>
    <div class="job-detail-description">${job.description ? escapeHtml(job.description).replace(/\n/g,'<br>') : 'Full description not available.'}</div>
    ${job.url && job.url !== '#' ? `<a href="${job.url}" target="_blank" class="btn-apply" style="display:block;text-align:center;margin-top:20px">Apply Now →</a>` : ''}
  `;
  openModal('jobDetailModal');
};

// ─── PAGINATION ──────────────────────────────────────────────────────────────
function renderPagination() {
  if (!pagination) return;
  const total = Math.ceil(filteredJobs.length / CONFIG.JOBS_PER_PAGE);
  if (total <= 1) { pagination.innerHTML = ''; return; }
  let html = '';
  if (currentPage > 1) html += `<button class="page-btn" onclick="goPage(${currentPage-1})">←</button>`;
  for (let i = 1; i <= total; i++) {
    if (i === 1 || i === total || Math.abs(i - currentPage) <= 1) {
      html += `<button class="page-btn ${i===currentPage?'active':''}" onclick="goPage(${i})">${i}</button>`;
    } else if (Math.abs(i - currentPage) === 2) {
      html += `<span style="color:var(--text-muted);padding:0 4px">…</span>`;
    }
  }
  if (currentPage < total) html += `<button class="page-btn" onclick="goPage(${currentPage+1})">→</button>`;
  pagination.innerHTML = html;
}
window.goPage = function(p) {
  currentPage = p;
  renderJobs();
  renderPagination();
  window.scrollTo({ top: document.getElementById('jobsSection')?.offsetTop - 80, behavior: 'smooth' });
};

// ─── AUTH MODAL ───────────────────────────────────────────────────────────────
window.openAuthModal = function(tab='signin') {
  openModal('authModal');
  switchAuthTab(tab);
};
window.switchAuthTab = function(tab) {
  document.querySelectorAll('.auth-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.getElementById('signinForm').style.display = tab === 'signin' ? 'block' : 'none';
  document.getElementById('signupForm').style.display = tab === 'signup' ? 'block' : 'none';
};

function setupAuthListeners() {
  // Sign In
  document.getElementById('signinBtn')?.addEventListener('click', async () => {
    const email = document.getElementById('signinEmail').value.trim();
    const pass  = document.getElementById('signinPassword').value;
    const err   = document.getElementById('signinError');
    err.textContent = '';
    try {
      await signInWithEmailAndPassword(auth, email, pass);
      closeModal('authModal');
      showToast('Welcome back! 👋', 'success');
    } catch (e) {
      err.textContent = getFriendlyAuthError(e.code);
    }
  });

  // Sign Up
  document.getElementById('signupBtn')?.addEventListener('click', async () => {
    const name  = document.getElementById('signupName').value.trim();
    const email = document.getElementById('signupEmail').value.trim();
    const pass  = document.getElementById('signupPassword').value;
    const err   = document.getElementById('signupError');
    err.textContent = '';
    if (!name) { err.textContent = 'Name is required'; return; }
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      // Save user to Firestore
      await setDoc(doc(db, 'users', cred.user.uid), {
        uid: cred.user.uid, name, email, role: 'user',
        createdAt: serverTimestamp()
      });
      closeModal('authModal');
      showToast('Account created! Welcome to JobVault 🎉', 'success');
    } catch (e) {
      err.textContent = getFriendlyAuthError(e.code);
    }
  });

  // Sign Out
  document.getElementById('btnSignOut')?.addEventListener('click', async () => {
    await signOut(auth);
    showToast('Signed out successfully', 'success');
    // Hide dashboard if open
    document.getElementById('dashboardSection')?.classList.add('hidden');
    document.getElementById('heroSection')?.classList.remove('hidden');
  });

  // Dashboard nav
  document.getElementById('btnDashboard')?.addEventListener('click', openDashboard);
}

// ─── PAYMENT (RAZORPAY) ───────────────────────────────────────────────────────
let pendingJobId = null;

window.openPaymentModal = function(jobId) {
  if (!currentUser) {
    openAuthModal('signin');
    showToast('Please sign in to unlock premium jobs', 'error');
    return;
  }
  pendingJobId = jobId;
  const job = allJobs.find(j => j.id === jobId);
  if (!job) return;

  document.getElementById('payJobTitle').textContent   = job.title;
  document.getElementById('payJobCompany').textContent = job.company;
  document.getElementById('payAmount').textContent     = `₹${job.price || 99}`;
  openModal('paymentModal');
};

window.initiatePayment = async function() {
  if (!pendingJobId || !currentUser) return;
  const job = allJobs.find(j => j.id === pendingJobId);
  if (!job) return;

  const amount = (job.price || 99) * 100; // Razorpay needs paise

  const options = {
    key:         CONFIG.RAZORPAY_KEY_ID,
    amount:      amount,
    currency:    "INR",
    name:        "JobVault",
    description: `Unlock: ${job.title}`,
    image:       "", // optional logo URL
    // In production, create order_id from your backend for security
    // order_id: "order_XXXX", // from server
    prefill: {
      email: currentUser.email,
    },
    theme: { color: "#f5a623" },
    handler: async function(response) {
      // Payment success callback
      await handlePaymentSuccess(response, job);
    },
    modal: {
      ondismiss: () => showToast('Payment cancelled', 'error')
    }
  };

  try {
    const rzp = new Razorpay(options);
    rzp.on('payment.failed', (resp) => {
      showToast('Payment failed: ' + resp.error.description, 'error');
    });
    closeModal('paymentModal');
    rzp.open();
  } catch (err) {
    console.error('Razorpay error:', err);
    showToast('Payment system error. Please try again.', 'error');
  }
};

async function handlePaymentSuccess(response, job) {
  try {
    // 1. Save transaction to Firestore
    const txnRef = await addDoc(collection(db, 'transactions'), {
      userId:            currentUser.uid,
      jobId:             job.id,
      jobTitle:          job.title,
      amount:            job.price || 99,
      razorpayPaymentId: response.razorpay_payment_id,
      razorpayOrderId:   response.razorpay_order_id || '',
      razorpaySignature: response.razorpay_signature || '',
      status:            'success',
      createdAt:         serverTimestamp()
    });

    // 2. Grant premium access
    await setDoc(doc(db, 'premium_access', `${currentUser.uid}_${job.id}`), {
      userId:      currentUser.uid,
      jobId:       job.id,
      transactionId: txnRef.id,
      unlockedAt:  serverTimestamp()
    });

    // 3. Update local state
    userUnlocked.add(job.id);
    renderJobs(); // re-render to show unlocked card

    showToast('🎉 Job unlocked successfully!', 'success');
    setTimeout(() => openJobDetail(job.id), 500);
  } catch (err) {
    console.error('Post-payment error:', err);
    showToast('Payment received but unlock failed. Contact support.', 'error');
  }
}

// ─── USER UNLOCKED JOBS ───────────────────────────────────────────────────────
async function loadUserUnlocked(uid) {
  try {
    const snap = await getDocs(query(collection(db, 'premium_access'), where('userId','==',uid)));
    snap.forEach(d => userUnlocked.add(d.data().jobId));
  } catch (err) {
    console.warn('Could not load unlocked jobs:', err);
  }
}

// ─── DASHBOARD ───────────────────────────────────────────────────────────────
async function openDashboard() {
  if (!currentUser) { openAuthModal(); return; }

  // Show dashboard section
  document.getElementById('heroSection')?.classList.add('hidden');
  document.getElementById('dashboardSection')?.classList.remove('hidden');

  // Set avatar initials
  try {
    const userDoc = await getDoc(doc(db, 'users', currentUser.uid));
    const userData = userDoc.data() || {};
    const name = userData.name || currentUser.email;
    document.getElementById('dashAvatar').textContent   = name[0].toUpperCase();
    document.getElementById('dashName').textContent     = name;
    document.getElementById('dashEmail').textContent    = currentUser.email;

    // Load stats
    const accessSnap = await getDocs(query(collection(db, 'premium_access'), where('userId','==',currentUser.uid)));
    const txnSnap    = await getDocs(query(collection(db, 'transactions'), where('userId','==',currentUser.uid), orderBy('createdAt','desc')));

    const unlockedCount = accessSnap.size;
    const totalSpent    = txnSnap.docs.reduce((sum, d) => sum + (d.data().amount || 0), 0);

    document.getElementById('statUnlocked').textContent = unlockedCount;
    document.getElementById('statSpent').textContent    = `₹${totalSpent}`;
    document.getElementById('statJobs').textContent     = allJobs.length;

    // Render purchased jobs list
    const accessList = accessSnap.docs.map(d => d.data());
    renderPurchasedJobs(accessList);
    renderTransactionHistory(txnSnap.docs.map(d => ({id:d.id,...d.data()})));
  } catch (err) {
    console.error('Dashboard load error:', err);
  }
}

function renderPurchasedJobs(accessList) {
  const el = document.getElementById('purchasedJobsList');
  if (!el) return;
  if (!accessList.length) {
    el.innerHTML = '<p style="color:var(--text-muted);font-size:0.9rem">No premium jobs unlocked yet.</p>';
    return;
  }
  el.innerHTML = accessList.map(access => {
    const job = allJobs.find(j => j.id === access.jobId);
    if (!job) return '';
    return `
    <div class="purchased-job-item">
      <div>
        <div style="font-weight:700;font-family:var(--font-display)">${escapeHtml(job.title)}</div>
        <div style="color:var(--text-muted);font-size:0.85rem">${escapeHtml(job.company)} · ${escapeHtml(job.location)}</div>
      </div>
      <button class="btn-view" onclick="openJobDetail('${job.id}')">View</button>
    </div>`;
  }).filter(Boolean).join('');
}

function renderTransactionHistory(txns) {
  const el = document.getElementById('transactionHistory');
  if (!el) return;
  if (!txns.length) {
    el.innerHTML = '<p style="color:var(--text-muted);font-size:0.9rem">No transactions yet.</p>';
    return;
  }
  el.innerHTML = `
  <table class="txn-table">
    <thead><tr><th>Job</th><th>Amount</th><th>Payment ID</th><th>Date</th></tr></thead>
    <tbody>
      ${txns.map(t => `
        <tr>
          <td>${escapeHtml(t.jobTitle || t.jobId)}</td>
          <td style="color:var(--amber);font-weight:700">₹${t.amount}</td>
          <td style="font-family:monospace;font-size:0.78rem">${(t.razorpayPaymentId||'—').substring(0,18)}…</td>
          <td>${t.createdAt?.toDate ? t.createdAt.toDate().toLocaleDateString('en-IN') : '—'}</td>
        </tr>`).join('')}
    </tbody>
  </table>`;
}

window.showDashPanel = function(panelId) {
  document.querySelectorAll('.dashboard-panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.dashboard-nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById(panelId)?.classList.add('active');
  event.currentTarget.classList.add('active');
};

window.backToHome = function() {
  document.getElementById('dashboardSection')?.classList.add('hidden');
  document.getElementById('heroSection')?.classList.remove('hidden');
};

// ─── MODAL HELPERS ───────────────────────────────────────────────────────────
window.openModal = function(id) {
  document.getElementById(id)?.classList.add('open');
  document.body.style.overflow = 'hidden';
};
window.closeModal = function(id) {
  document.getElementById(id)?.classList.remove('open');
  document.body.style.overflow = '';
};
// Close on overlay click
document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', e => {
    if (e.target === overlay) closeModal(overlay.id);
  });
});

// ─── LOADING SKELETONS ────────────────────────────────────────────────────────
function showLoadingSkeletons() {
  if (!jobsGrid) return;
  jobsGrid.innerHTML = Array(6).fill(0).map(() =>
    `<div class="skeleton"></div>`
  ).join('');
}

// ─── DARK MODE ────────────────────────────────────────────────────────────────
function setupDarkModeToggle() {
  const btn = document.getElementById('darkToggle');
  if (!btn) return;
  const saved = localStorage.getItem('theme');
  if (saved === 'light') { document.body.classList.add('light-mode'); btn.textContent = '🌙 Dark'; }
  btn.addEventListener('click', () => {
    const isLight = document.body.classList.toggle('light-mode');
    btn.textContent = isLight ? '🌙 Dark' : '☀️ Light';
    localStorage.setItem('theme', isLight ? 'light' : 'dark');
  });
}

// ─── HAMBURGER NAV ────────────────────────────────────────────────────────────
function setupNavHamburger() {
  const ham = document.getElementById('hamburger');
  const links = document.getElementById('navLinks');
  ham?.addEventListener('click', () => links?.classList.toggle('open'));
}

// ─── TOAST ───────────────────────────────────────────────────────────────────
window.showToast = function(message, type='success') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const icon = type === 'success' ? '✅' : '❌';
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `<span class="toast-icon">${icon}</span><span>${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────
function inferCategory(title) {
  const t = (title || '').toLowerCase();
  if (/software|developer|engineer|it|data|cloud|devops|frontend|backend|full.?stack|python|java|react/i.test(t)) return 'IT';
  if (/government|govt|psc|upsc|ssc|railway|bank|post|defense|army/i.test(t)) return 'Government';
  if (/finance|account|ca|chartered|audit|tax|banking|invest|wealth/i.test(t)) return 'Finance';
  if (/remote|work from home|wfh/i.test(t)) return 'Remote';
  if (/doctor|nurse|pharma|health|medical|hospital/i.test(t)) return 'Healthcare';
  if (/teach|professor|lecturer|education|school|college/i.test(t)) return 'Education';
  if (/sales|business development|bd|marketing/i.test(t)) return 'Sales';
  if (/design|ui|ux|graphic|creative/i.test(t)) return 'Design';
  return 'Other';
}

function isNewJob(dateStr) {
  if (!dateStr) return false;
  const posted = new Date(dateStr);
  const diff = (Date.now() - posted.getTime()) / (1000 * 60 * 60 * 24);
  return diff <= 7;
}

function parseSalary(salaryStr) {
  if (!salaryStr) return 0;
  const match = (salaryStr+'').match(/[\d,]+/);
  return match ? parseInt(match[0].replace(/,/g,'')) : 0;
}

function escapeHtml(str) {
  return (str||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function getFriendlyAuthError(code) {
  const map = {
    'auth/invalid-email':        'Invalid email address.',
    'auth/user-not-found':       'No account found with this email.',
    'auth/wrong-password':       'Incorrect password.',
    'auth/email-already-in-use': 'Email already registered.',
    'auth/weak-password':        'Password must be at least 6 characters.',
    'auth/too-many-requests':    'Too many attempts. Try again later.',
  };
  return map[code] || 'Something went wrong. Please try again.';
}

function svgPin() {
  return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/><circle cx="12" cy="10" r="3"/></svg>`;
}
function svgMoney() {
  return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/></svg>`;
}

// ─── DEMO / MOCK JOBS ─────────────────────────────────────────────────────────
// Used when Firebase and Apify are not yet configured
function getMockJobs() {
  return [
    { id:'j1', title:'Senior React Developer', company:'TechCorp India', location:'Bangalore, KA', salary:'₹18-25 LPA', category:'IT', isPremium:false, isNew:true, price:99, description:'We are looking for a senior React developer with 5+ years of experience...' },
    { id:'j2', title:'Financial Analyst', company:'Basak & Co', location:'Kolkata, WB', salary:'₹8-12 LPA', category:'Finance', isPremium:false, isNew:true, price:99, description:'Seeking a financial analyst with CA background...' },
    { id:'j3', title:'UPSC Civil Services', company:'Government of India', location:'All India', salary:'₹56,100+', category:'Government', isPremium:true, isNew:false, price:49, description:'Recruitment for IAS/IPS/IFS officers...' },
    { id:'j4', title:'Full Stack Developer', company:'Startups.in', location:'Remote', salary:'₹12-18 LPA', category:'Remote', isPremium:false, isNew:true, price:99, description:'Full stack developer role with Node.js and React...' },
    { id:'j5', title:'Cloud Architect - AWS', company:'Infosys', location:'Hyderabad, TS', salary:'₹30-45 LPA', category:'IT', isPremium:true, isNew:false, price:149, description:'AWS certified cloud architect with 8+ years...' },
    { id:'j6', title:'SSC CGL 2025', company:'Staff Selection Commission', location:'All India', salary:'₹25,500-81,100', category:'Government', isPremium:false, isNew:true, price:99, description:'Combined Graduate Level Examination for Group B and C posts...' },
    { id:'j7', title:'UI/UX Designer', company:'Zomato', location:'Gurgaon, HR', salary:'₹12-20 LPA', category:'Design', isPremium:true, isNew:true, price:99, description:'Product designer with Figma expertise...' },
    { id:'j8', title:'Tax Consultant (CA)', company:'Deloitte India', location:'Mumbai, MH', salary:'₹14-22 LPA', category:'Finance', isPremium:false, isNew:false, price:99, description:'CA with taxation and advisory experience...' },
    { id:'j9', title:'Data Scientist', company:'Flipkart', location:'Bangalore, KA', salary:'₹20-35 LPA', category:'IT', isPremium:true, isNew:true, price:199, description:'ML engineer with Python, deep learning, NLP...' },
    { id:'j10', title:'Primary School Teacher', company:'Delhi Public School', location:'Delhi, DL', salary:'₹4-7 LPA', category:'Education', isPremium:false, isNew:false, price:99, description:'Experienced teacher for primary classes...' },
    { id:'j11', title:'Business Development Manager', company:'Razorpay', location:'Bangalore, KA', salary:'₹15-25 LPA', category:'Sales', isPremium:true, isNew:true, price:149, description:'Lead business development in fintech sector...' },
    { id:'j12', title:'DevOps Engineer', company:'Tata Consultancy Services', location:'Remote', salary:'₹10-16 LPA', category:'Remote', isPremium:false, isNew:true, price:99, description:'CI/CD pipeline expert with Docker, Kubernetes...' },
  ].map(j => ({ ...j, createdAt: new Date() }));
}
