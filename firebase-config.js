// ============================================================
// firebase-config.js — Firebase initialization
// Replace the firebaseConfig values with your own project keys
// from: https://console.firebase.google.com
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ─── REPLACE THESE WITH YOUR FIREBASE PROJECT CREDENTIALS ───
const const firebaseConfig = {
  apiKey: "AIzaSyBgGUDNpmrM9Vi4FzP-DMCmM_llfoh5FT0",
  authDomain: "jobvault-4955f.firebaseapp.com",
  projectId: "jobvault-4955f",
  storageBucket: "jobvault-4955f.firebasestorage.app",
  messagingSenderId: "289830967372",
  appId: "1:289830967372:web:6c972c9cb88092d9a3fce9"
};
// ─────────────────────────────────────────────────────────────

// Initialize Firebase app
const app = initializeApp(firebaseConfig);

// Export auth and firestore instances for use across files
export const auth = getAuth(app);
export const db   = getFirestore(app);

// ─── Firestore Collections Reference ───────────────────────
// users          → { uid, email, name, role, createdAt }
// jobs           → { title, company, location, salary, category, description, isPremium, price, apifyId, createdAt }
// transactions   → { userId, jobId, amount, razorpayOrderId, razorpayPaymentId, status, createdAt }
// premium_access → { userId, jobId, unlockedAt }
// ────────────────────────────────────────────────────────────
