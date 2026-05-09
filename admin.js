// ============================================================
// admin.js — JobVault Admin Panel Logic
// Handles: Admin Auth, Job CRUD, User/Transaction Analytics
// ============================================================

import { auth, db } from './firebase-config.js';
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, addDoc, setDoc,
  updateDoc, deleteDoc, query, orderBy, limit,
  serverTimestamp, where
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ─── CONFIG ──────────────────────────────────────────────────────────────────
// Add admin UIDs here OR store role in Firestore users collection
// Best practice: store { role: 'admin' } in Firestore users/{uid}
const ADMIN_EMAILS = [
  "admin@jobvault.in",
  // add more admin emails
];

// ─── STATE ───────────────────────────────────────────────────────────────────
let currentAdmin = null;
let allJobs      = [];
let editingJobId = null; // null = add new, string = editing existing

// ─── DOM REFS ────────────────────────────────────────────────────────────────
const loginSection   = document.getElementById('loginSection');
const adminPanel     = document.getElementById('adminPanel');
const jobsTableBody  = document.getElementById('jobsTableBody');

// ─── AUTH STATE ──────────────────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (user) {
    // Verify admin role in Firestore
    const isAdmin = await verifyAdmin(user);
    if (isAdmin) {
      currentAdmin = user;
      showAdminPanel(user);
      loadDashboardData();
    } else {
      await signOut(auth);
      showLoginError('Access denied. You are not an admin.');
    }
  } else {
    currentAdmin = null;
    showLoginForm();
  }
});

async function verifyAdmin(user) {
  // Check 1: email whitelist (simple)
  if (ADMIN_EMAILS.includes(user.email)) return true;
  // Check 2: Firestore role field (recommended for production)
  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    return snap.exists() && snap.data().role === 'admin';
  } catch { return false; }
}

// ─── LOGIN ───────────────────────────────────────────────────────────────────
document.getElementById('adminLoginBtn')?.addEventListener('click', async () => {
  const email = document.getElementById('adminEmail').value.trim();
  const pass  = document.getElementById('adminPass').value;
  const errEl = document.getElementById('loginError');
  errEl.textContent = '';
  try {
    await signInWithEmailAndPassword(auth, email, pass);
    // onAuthStateChanged handles the rest
  } catch (e) {
    errEl.textContent = getAuthError(e.code);
  }
});

document.getElementById('adminLogoutBtn')?.addEventListener('click', async () => {
  await signOut(auth);
  showToast('Logged out', 'success');
});

function showLoginForm() {
  loginSection?.classList.remove('hidden');
  adminPanel?.classList.add('hidden');
}
function showLoginError(msg) {
  document.getElementById('loginError').textContent = msg;
  showLoginForm();
}
function showAdminPanel(user) {
  loginSection?.classList.add('hidden');
  adminPanel?.classList.remove('hidden');
  document.getElementById('adminEmailDisplay').textContent = user.email;
}

// ─── LOAD DASHBOARD DATA ─────────────────────────────────────────────────────
async function loadDashboardData() {
  await Promise.all([
    loadStats(),
    loadJobs(),
    loadRecentTransactions(),
  ]);
}

async function loadStats() {
  try {
    const [usersSnap, jobsSnap, txnSnap] = await Promise.all([
      getDocs(collection(db, 'users')),
      getDocs(collection(db, 'jobs')),
      getDocs(collection(db, 'transactions')),
    ]);

    const totalRevenue = txnSnap.docs
      .filter(d => d.data().status === 'success')
      .reduce((sum, d) => sum + (d.data().amount || 0), 0);

    document.getElementById('statUsers').textContent       = usersSnap.size;
    document.getElementById('statJobs').textContent        = jobsSnap.size;
    document.getElementById('statTransactions').textContent = txnSnap.size;
    document.getElementById('statRevenue').textContent     = `₹${totalRevenue.toLocaleString('en-IN')}`;
  } catch (err) {
    console.error('Stats load error:', err);
  }
}

// ─── JOBS MANAGEMENT ─────────────────────────────────────────────────────────
async function loadJobs() {
  try {
    const snap = await getDocs(query(collection(db, 'jobs'), orderBy('createdAt', 'desc')));
    allJobs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderJobsTable(allJobs);
    document.getElementById('jobsTabCount').textContent = allJobs.length;
  } catch (err) {
    console.error('Jobs load error:', err);
    showToast('Failed to load jobs', 'error');
  }
}

function renderJobsTable(jobs) {
  if (!jobsTableBody) return;
  if (!jobs.length) {
    jobsTableBody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:32px">No jobs yet. Add your first job!</td></tr>`;
    return;
  }
  jobsTableBody.innerHTML = jobs.map(job => `
    <tr>
      <td>
        <div class="td-title">${escHtml(job.title)}</div>
        <div class="td-sub">${escHtml(job.company)}</div>
      </td>
      <td>${escHtml(job.category || '—')}</td>
      <td>${escHtml(job.location || '—')}</td>
      <td>${job.salary ? escHtml(job.salary) : '<span style="color:var(--text-muted)">—</span>'}</td>
      <td>
        <span class="tbl-badge ${job.isPremium ? 'tbl-badge-premium' : 'tbl-badge-free'}">
          ${job.isPremium ? `⭐ Premium ₹${job.price||99}` : '✓ Free'}
        </span>
      </td>
      <td>
        <label class="toggle-switch" title="Toggle lock">
          <input type="checkbox" ${job.isPremium ? 'checked' : ''}
                 onchange="toggleJobPremium('${job.id}', this.checked)" />
          <span class="toggle-slider"></span>
        </label>
      </td>
      <td>
        <div style="display:flex;gap:6px">
          <button class="tbl-btn tbl-btn-edit" onclick="openEditJob('${job.id}')">Edit</button>
          <button class="tbl-btn tbl-btn-delete" onclick="confirmDeleteJob('${job.id}','${escHtml(job.title)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('');
}

// ─── ADD / EDIT JOB ──────────────────────────────────────────────────────────
window.openAddJobModal = function() {
  editingJobId = null;
  document.getElementById('jobModalTitle').textContent = 'Add New Job';
  document.getElementById('jobForm').reset();
  document.getElementById('jobId').value = '';
  openModal('jobModal');
};

window.openEditJob = function(jobId) {
  const job = allJobs.find(j => j.id === jobId);
  if (!job) return;
  editingJobId = jobId;
  document.getElementById('jobModalTitle').textContent = 'Edit Job';
  // Populate form fields
  document.getElementById('jobId').value           = jobId;
  document.getElementById('fTitle').value          = job.title || '';
  document.getElementById('fCompany').value        = job.company || '';
  document.getElementById('fLocation').value       = job.location || '';
  document.getElementById('fSalary').value         = job.salary || '';
  document.getElementById('fCategory').value       = job.category || 'IT';
  document.getElementById('fUrl').value            = job.url || '';
  document.getElementById('fDescription').value   = job.description || '';
  document.getElementById('fIsPremium').checked   = !!job.isPremium;
  document.getElementById('fPrice').value         = job.price || 99;
  togglePriceField();
  openModal('jobModal');
};

window.togglePriceField = function() {
  const isPremium = document.getElementById('fIsPremium').checked;
  document.getElementById('priceField').style.display = isPremium ? 'block' : 'none';
};

document.getElementById('saveJobBtn')?.addEventListener('click', async () => {
  const title       = document.getElementById('fTitle').value.trim();
  const company     = document.getElementById('fCompany').value.trim();
  const location    = document.getElementById('fLocation').value.trim();
  const salary      = document.getElementById('fSalary').value.trim();
  const category    = document.getElementById('fCategory').value;
  const url         = document.getElementById('fUrl').value.trim();
  const description = document.getElementById('fDescription').value.trim();
  const isPremium   = document.getElementById('fIsPremium').checked;
  const price       = parseInt(document.getElementById('fPrice').value) || 99;

  if (!title || !company || !location) {
    showToast('Title, Company and Location are required', 'error');
    return;
  }

  const jobData = {
    title, company, location, salary, category, url, description,
    isPremium, price, isNew: true,
    updatedAt: serverTimestamp()
  };

  try {
    const btn = document.getElementById('saveJobBtn');
    btn.disabled = true;
    btn.textContent = 'Saving…';

    if (editingJobId) {
      // Update existing
      await updateDoc(doc(db, 'jobs', editingJobId), jobData);
      showToast('Job updated successfully ✅', 'success');
    } else {
      // Add new
      jobData.createdAt = serverTimestamp();
      await addDoc(collection(db, 'jobs'), jobData);
      showToast('Job added successfully ✅', 'success');
    }
    closeModal('jobModal');
    await loadJobs();
    await loadStats();
  } catch (err) {
    console.error('Save job error:', err);
    showToast('Failed to save job: ' + err.message, 'error');
  } finally {
    const btn = document.getElementById('saveJobBtn');
    if (btn) { btn.disabled = false; btn.textContent = 'Save Job'; }
  }
});

// ─── TOGGLE PREMIUM ──────────────────────────────────────────────────────────
window.toggleJobPremium = async function(jobId, isPremium) {
  try {
    await updateDoc(doc(db, 'jobs', jobId), { isPremium });
    const job = allJobs.find(j => j.id === jobId);
    if (job) job.isPremium = isPremium;
    showToast(`Job marked as ${isPremium ? 'Premium' : 'Free'}`, 'success');
    await loadStats();
  } catch (err) {
    showToast('Update failed: ' + err.message, 'error');
  }
};

// ─── DELETE JOB ──────────────────────────────────────────────────────────────
window.confirmDeleteJob = function(jobId, jobTitle) {
  document.getElementById('deleteJobTitle').textContent = jobTitle;
  document.getElementById('confirmDeleteBtn').onclick = () => deleteJob(jobId);
  openModal('deleteModal');
};

async function deleteJob(jobId) {
  try {
    await deleteDoc(doc(db, 'jobs', jobId));
    closeModal('deleteModal');
    showToast('Job deleted', 'success');
    await loadJobs();
    await loadStats();
  } catch (err) {
    showToast('Delete failed: ' + err.message, 'error');
  }
}

// ─── JOB SEARCH (ADMIN) ──────────────────────────────────────────────────────
window.adminSearchJobs = function() {
  const q = document.getElementById('adminJobSearch').value.toLowerCase();
  const filtered = q
    ? allJobs.filter(j =>
        j.title?.toLowerCase().includes(q) ||
        j.company?.toLowerCase().includes(q) ||
        j.category?.toLowerCase().includes(q))
    : allJobs;
  renderJobsTable(filtered);
};

window.adminFilterCategory = function(cat) {
  document.querySelectorAll('.admin-cat-filter').forEach(b => b.classList.remove('active'));
  event.currentTarget.classList.add('active');
  const filtered = cat === 'all' ? allJobs : allJobs.filter(j => j.category === cat);
  renderJobsTable(filtered);
};

// ─── RECENT TRANSACTIONS ─────────────────────────────────────────────────────
async function loadRecentTransactions() {
  try {
    const snap = await getDocs(
      query(collection(db, 'transactions'), orderBy('createdAt', 'desc'), limit(20))
    );
    const txns = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderTransactionTable(txns);
  } catch (err) {
    console.error('Transactions load error:', err);
  }
}

function renderTransactionTable(txns) {
  const el = document.getElementById('transactionTableBody');
  if (!el) return;
  if (!txns.length) {
    el.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:32px">No transactions yet</td></tr>`;
    return;
  }
  el.innerHTML = txns.map(t => `
    <tr>
      <td style="font-family:monospace;font-size:0.78rem">${(t.razorpayPaymentId||t.id||'—').substring(0,18)}</td>
      <td>${escHtml(t.userId?.substring(0,12))}…</td>
      <td>${escHtml(t.jobTitle||t.jobId||'—')}</td>
      <td style="color:var(--amber-admin);font-weight:700">₹${t.amount||0}</td>
      <td>
        <span class="tbl-badge ${t.status==='success'?'tbl-badge-free':'tbl-badge-premium'}">
          ${t.status||'—'}
        </span>
      </td>
      <td style="color:var(--text-muted-admin);font-size:0.82rem">
        ${t.createdAt?.toDate ? t.createdAt.toDate().toLocaleDateString('en-IN') : '—'}
      </td>
    </tr>
  `).join('');
}

// ─── USER LIST ────────────────────────────────────────────────────────────────
window.loadUsersTab = async function() {
  try {
    const snap = await getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc')));
    const users = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const el = document.getElementById('usersTableBody');
    if (!el) return;
    el.innerHTML = users.map(u => `
      <tr>
        <td>${escHtml(u.name||'—')}</td>
        <td>${escHtml(u.email||'—')}</td>
        <td>
          <span class="tbl-badge ${u.role==='admin'?'tbl-badge-premium':'tbl-badge-free'}">
            ${u.role||'user'}
          </span>
        </td>
        <td style="color:var(--text-muted-admin);font-size:0.82rem">
          ${u.createdAt?.toDate ? u.createdAt.toDate().toLocaleDateString('en-IN') : '—'}
        </td>
        <td>
          ${u.role !== 'admin' ? `<button class="tbl-btn tbl-btn-edit" onclick="promoteToAdmin('${u.id}')">Make Admin</button>` : '<span style="color:var(--amber-admin)">Admin</span>'}
        </td>
      </tr>
    `).join('');
  } catch (err) {
    showToast('Users load failed: ' + err.message, 'error');
  }
};

window.promoteToAdmin = async function(uid) {
  if (!confirm('Promote this user to Admin?')) return;
  try {
    await updateDoc(doc(db, 'users', uid), { role: 'admin' });
    showToast('User promoted to admin', 'success');
    loadUsersTab();
  } catch (err) {
    showToast('Promotion failed: ' + err.message, 'error');
  }
};

// ─── BULK IMPORT FROM APIFY ───────────────────────────────────────────────────
window.bulkImportApify = async function() {
  const token   = document.getElementById('apifyToken').value.trim();
  const actorId = document.getElementById('apifyActorId').value.trim();
  if (!token || !actorId) { showToast('Enter Apify token and actor ID', 'error'); return; }

  const btn = document.getElementById('importApifyBtn');
  btn.disabled = true; btn.textContent = 'Importing…';
  try {
    const res = await fetch(
      `https://api.apify.com/v2/acts/${actorId}/runs/last/dataset/items?token=${token}&limit=100`
    );
    const items = await res.json();
    if (!Array.isArray(items) || !items.length) {
      showToast('No items found in last Apify run', 'error'); return;
    }
    let count = 0;
    for (const item of items) {
      const jobData = {
        title:       item.title || item.positionName || 'Job Title',
        company:     item.company || item.companyName || 'Company',
        location:    item.location || item.city || 'Remote',
        salary:      item.salary || item.salaryText || '',
        description: item.description || item.jobText || '',
        url:         item.url || item.jobUrl || '#',
        category:    inferCategory(item.title || ''),
        isPremium:   false,
        price:       99,
        isNew:       true,
        apifyId:     item.id || '',
        createdAt:   serverTimestamp()
      };
      await addDoc(collection(db, 'jobs'), jobData);
      count++;
    }
    showToast(`✅ Imported ${count} jobs from Apify`, 'success');
    closeModal('apifyModal');
    await loadJobs(); await loadStats();
  } catch (err) {
    showToast('Import failed: ' + err.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Import Jobs';
  }
};

// ─── TAB SWITCHING ────────────────────────────────────────────────────────────
window.switchAdminTab = function(tabId) {
  document.querySelectorAll('.admin-tab-panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(tabId)?.classList.add('active');
  event.currentTarget.classList.add('active');
  // Lazy load users tab
  if (tabId === 'tabUsers') loadUsersTab();
  if (tabId === 'tabTransactions') loadRecentTransactions();
};

// ─── MODAL HELPERS ───────────────────────────────────────────────────────────
window.openModal  = id => { document.getElementById(id)?.classList.add('open'); document.body.style.overflow = 'hidden'; };
window.closeModal = id => { document.getElementById(id)?.classList.remove('open'); document.body.style.overflow = ''; };
document.querySelectorAll('.modal-overlay').forEach(o => {
  o.addEventListener('click', e => { if (e.target === o) closeModal(o.id); });
});

// ─── TOAST ───────────────────────────────────────────────────────────────────
window.showToast = function(msg, type='success') {
  const c = document.getElementById('toastContainer');
  if (!c) return;
  const t = document.createElement('div');
  t.className = `admin-toast ${type}`;
  t.innerHTML = `<span>${type==='success'?'✅':'❌'}</span><span>${msg}</span>`;
  c.appendChild(t);
  setTimeout(() => t.remove(), 3500);
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────
function escHtml(s) {
  return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function getAuthError(code) {
  const m = {
    'auth/invalid-email':'Invalid email.','auth/user-not-found':'No account found.',
    'auth/wrong-password':'Incorrect password.','auth/too-many-requests':'Too many attempts.'
  };
  return m[code] || 'Login failed. Check credentials.';
}
function inferCategory(title) {
  const t = (title||'').toLowerCase();
  if (/software|developer|engineer|it|data|cloud|devops|react|python|java/i.test(t)) return 'IT';
  if (/government|govt|psc|upsc|ssc|railway|bank|post|defense/i.test(t)) return 'Government';
  if (/finance|account|ca|chartered|audit|tax|banking/i.test(t)) return 'Finance';
  if (/remote|work from home|wfh/i.test(t)) return 'Remote';
  if (/doctor|nurse|pharma|health|medical/i.test(t)) return 'Healthcare';
  if (/teach|professor|education|school/i.test(t)) return 'Education';
  if (/sales|marketing|business development/i.test(t)) return 'Sales';
  if (/design|ui|ux|graphic/i.test(t)) return 'Design';
  return 'Other';
}
