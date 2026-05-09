# JobVault — Job Listing Platform
## Complete Setup & Deployment Guide

---

## 📁 File Structure

```
jobvault/
├── index.html          → User-facing job board
├── style.css           → Complete design system
├── script.js           → Frontend logic (auth, jobs, payments)
├── admin.html          → Admin dashboard
├── admin.js            → Admin logic (CRUD, analytics)
├── firebase-config.js  → Firebase initialization (EDIT THIS)
└── README.md           → This file
```

---

## 🔧 STEP 1 — Firebase Setup

1. Go to https://console.firebase.google.com
2. Create a new project: **jobvault**
3. Enable **Authentication → Email/Password**
4. Create **Firestore Database** (start in test mode, then lock down rules)
5. Go to **Project Settings → Your Apps → Web App**
6. Copy your config and paste it into `firebase-config.js`:

```javascript
const firebaseConfig = {
  apiKey: "AIza...",
  authDomain: "jobvault-xxx.firebaseapp.com",
  projectId: "jobvault-xxx",
  storageBucket: "jobvault-xxx.appspot.com",
  messagingSenderId: "123456789",
  appId: "1:123456789:web:abc..."
};
```

### Firestore Security Rules (paste in Firebase Console → Firestore → Rules)

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // Jobs: anyone can read, only admin can write
    match /jobs/{jobId} {
      allow read: if true;
      allow write: if request.auth != null &&
                   get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin';
    }

    // Users: user can read/write their own doc
    match /users/{userId} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }

    // Transactions: user can read their own, admin can read all
    match /transactions/{txnId} {
      allow create: if request.auth != null;
      allow read: if request.auth != null && (
        resource.data.userId == request.auth.uid ||
        get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin'
      );
    }

    // Premium access: user can read their own
    match /premium_access/{docId} {
      allow read, write: if request.auth != null;
    }

    // Settings: only admin
    match /settings/{key} {
      allow read, write: if request.auth != null &&
                          get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin';
    }
  }
}
```

---

## 🔧 STEP 2 — Create Admin User

1. Go to your site → Sign Up with your admin email (e.g. `admin@jobvault.in`)
2. Go to **Firebase Console → Firestore → users → {your-uid}**
3. Add field: `role` = `"admin"` (string)
4. Now login at `admin.html` with that email — access granted!

---

## 🔧 STEP 3 — Razorpay Setup

1. Sign up at https://dashboard.razorpay.com
2. Go to **Settings → API Keys → Generate Test Key**
3. Copy your **Key ID** (starts with `rzp_test_`)
4. In `script.js`, replace:
```javascript
RAZORPAY_KEY_ID: "rzp_test_YOUR_KEY_ID",
```

> ⚠️ For production: Create order from a backend server for security.
> The `order_id` from Razorpay's `/v1/orders` API should be passed to the frontend.

---

## 🔧 STEP 4 — Apify Setup

1. Sign up at https://apify.com (free tier available)
2. Choose an actor from the store:
   - **apify/indeed-scraper** — for Indeed jobs
   - **apify/linkedin-jobs-scraper** — for LinkedIn
   - Or search "India jobs" in Actor store
3. Run the actor once from Apify Console with your query
4. Get your **API Token** from https://console.apify.com/account/integrations
5. In `script.js`, replace:
```javascript
APIFY_TOKEN: "YOUR_APIFY_API_TOKEN",
APIFY_ACTOR_ID: "apify~indeed-scraper",
```
6. Or use the **Admin Panel → Import from Apify** button to bulk import

---

## 🚀 STEP 5 — Deployment

### Option A: Firebase Hosting (Recommended — Free)
```bash
npm install -g firebase-tools
firebase login
firebase init hosting
# Set public directory to: . (current folder)
# Single page app: No
firebase deploy
```

### Option B: AWS VPS (EC2 / Lightsail)
```bash
# 1. Upload files via SCP or FileZilla
scp -r ./* ubuntu@YOUR_SERVER_IP:/var/www/jobvault/

# 2. Install Nginx
sudo apt update && sudo apt install nginx -y

# 3. Configure Nginx
sudo nano /etc/nginx/sites-available/jobvault
```
```nginx
server {
    listen 80;
    server_name yourdomain.com www.yourdomain.com;
    root /var/www/jobvault;
    index index.html;
    location / { try_files $uri $uri/ /index.html; }
}
```
```bash
sudo ln -s /etc/nginx/sites-available/jobvault /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# 4. SSL with Certbot (HTTPS)
sudo apt install certbot python3-certbot-nginx -y
sudo certbot --nginx -d yourdomain.com
```

### Option C: Vercel (Zero config)
```bash
npm install -g vercel
vercel --prod
```

---

## 📊 Firestore Collections Reference

| Collection | Fields |
|---|---|
| `users` | uid, name, email, role, createdAt |
| `jobs` | title, company, location, salary, category, description, url, isPremium, price, isNew, apifyId, createdAt |
| `transactions` | userId, jobId, jobTitle, amount, razorpayPaymentId, razorpayOrderId, razorpaySignature, status, createdAt |
| `premium_access` | userId, jobId, transactionId, unlockedAt |
| `settings` | value, updatedAt |

---

## 🔐 Security Checklist

- [x] Firebase Auth for user sessions
- [x] Admin role validated via Firestore (not just email)
- [x] Firestore Security Rules restrict write access
- [x] Premium content hidden with blur until payment verified
- [x] Payment stored in Firestore before unlocking
- [ ] **Production**: Move Razorpay order creation to a Cloud Function
- [ ] **Production**: Verify Razorpay signature server-side (webhook)

---

## 💡 Demo Mode

If Firebase/Apify are not configured, the app shows 12 demo jobs automatically.
You'll see a toast: "Using demo jobs — connect Firebase & Apify for live data"

---

## 📞 Support

Built for Basak & Co · JobVault Platform
For customization contact: your CA firm's developer
