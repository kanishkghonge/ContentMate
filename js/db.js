/**
 * Content OS for Doctors — Local-First IndexedDB Persistence Layer
 * Calm, fast, offline-first storage for doctor knowledge, notes, scripts & reels.
 */

const DB_NAME = 'DoctorContentOS_DB';
const DB_VERSION = 1;

let dbInstance = null;

export function openDatabase() {
  if (dbInstance) return Promise.resolve(dbInstance);

  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onerror = (e) => {
      console.error('IndexedDB open error:', e.target.error);
      dbInstance = null;
      reject(e.target.error);
    };

    req.onblocked = () => reject(new Error('The workspace database is blocked by another tab. Please close other Content Mate tabs and try again.'));

    req.onsuccess = (e) => {
      dbInstance = e.target.result;
      resolve(dbInstance);
    };

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      // 1. Profile Store (holds doctor settings & preferences)
      if (!db.objectStoreNames.contains('profile')) {
        db.createObjectStore('profile');
      }

      // 2. Notes Store (lightweight thoughts)
      if (!db.objectStoreNames.contains('notes')) {
        const noteStore = db.createObjectStore('notes', { keyPath: 'id' });
        noteStore.createIndex('by_created', 'created_at', { unique: false });
        noteStore.createIndex('by_archived', 'is_archived', { unique: false });
      }

      // 3. Insights Store (core clinical ideas)
      if (!db.objectStoreNames.contains('insights')) {
        const insightStore = db.createObjectStore('insights', { keyPath: 'id' });
        insightStore.createIndex('by_status', 'status', { unique: false });
        insightStore.createIndex('by_created', 'created_at', { unique: false });
      }

      // 4. Scripts Store (generated script cards for flashcard review)
      if (!db.objectStoreNames.contains('scripts')) {
        const scriptStore = db.createObjectStore('scripts', { keyPath: 'id' });
        scriptStore.createIndex('by_insight', 'insight_id', { unique: false });
        scriptStore.createIndex('by_status', 'status', { unique: false });
      }

      // 5. Scheduled Reels Store (Trial Reels & Main Reels on the calendar)
      if (!db.objectStoreNames.contains('scheduled_reels')) {
        const reelStore = db.createObjectStore('scheduled_reels', { keyPath: 'id' });
        reelStore.createIndex('by_insight', 'insight_id', { unique: false });
        reelStore.createIndex('by_date', 'scheduled_date', { unique: false });
        reelStore.createIndex('by_status', 'status', { unique: false });
        reelStore.createIndex('by_main_reel', 'is_main_reel', { unique: false });
      }
    };
  });
}

// Transaction Helper
async function performTx(storeName, mode, callback) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result = null;

    tx.oncomplete = () => resolve(result);
    tx.onerror = (e) => reject(e.target.error);

    try {
      result = callback(store);
    } catch (err) {
      reject(err);
    }
  });
}

// Default Doctor Profile
export const defaultDoctorProfile = {
  name: 'Dr. Sarah Chen',
  specialty: 'Cardiologist & Preventative Health',
  audience: 'Patients', // 'Patients' | 'Doctors' | 'Both'
  language: 'English', // English | Hinglish | Hindi | Marathi | Telugu | Kannada | Punjabi
  tone: 'Conversational & Empathetic', // 'Conversational' | 'Authoritative' | 'Friendly'
  cta: 'both', // 'caption' | 'comment' | 'both'
  reelLength: '45-60s',
  postingDays: ['Daily'], // Calendar days on which auto-scheduling may place posts
  maxMainPerDay: 1, // Auto-scheduling limit for main reels on one day (hand-picked dates may go over).
  maxTrialPerDay: 2, // Auto-scheduling limit for trial reels on one day.
  schedulerVersion: 2,
  enableFilmingWorkflow: true, // Keep filming tasks visible for new workspaces
  enableTrialReelWorkflow: true, // Test-and-evaluate workflow stays on by default
  // When enabled, each accepted trial also gets an editable mirrored trial.
  // Kept opt-in so existing publishing behavior is unchanged.
  enableMirroredTrialWorkflow: false,
  missedPostRescheduleMode: 'manual', // 'manual' | 'auto'
  clinicName: 'Heart & Vascular Institute',
  website: 'drsarahchen.com',
  instagram: '@drsarahchen_md',
  onboarded: true
};


function notifyDataChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('contentmate-data-changed'));
  }
}

export const db = {
  // PROFILE
  async getProfile() {
    return performTx('profile', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.get('doctor_profile');
        // Merge defaults so older workspaces receive newly introduced defaults.
        req.onsuccess = () => {
          if (!req.result) {
            resolve({ ...defaultDoctorProfile, onboarded: false });
            return;
          }
          // Version 2 replaces the old one-post, Mon/Wed/Fri sprinkle with
          // the compact daily batch scheduler. Later changes remain entirely
          // user-controlled through Settings.
          const isLegacySchedule = !req.result.schedulerVersion;
          resolve({
            ...defaultDoctorProfile,
            ...req.result,
            ...(isLegacySchedule ? { postingDays: ['Daily'], schedulerVersion: 2 } : {})
          });
        };
        req.onerror = () => reject(req.error || new Error('Could not read the workspace profile.'));
      });
    });
  },

  async saveProfile(profile) {
    const res = await performTx('profile', 'readwrite', (store) => {
      store.put(profile, 'doctor_profile');
    });
    notifyDataChanged();
    return res;
  },

  // NOTES (Lightweight thoughts)
  async getNotes() {
    return performTx('notes', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.getAll();
        req.onsuccess = () => {
          const notes = req.result || [];
          notes.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
          resolve(notes);
        };
        req.onerror = () => reject(req.error || new Error('Could not read workspace notes.'));
      });
    });
  },  async addNote(note) {
    const res = await performTx('notes', 'readwrite', (store) => {
      store.put(note);
    });
    notifyDataChanged();
    return res;
  },

  async updateNote(note) {
    const res = await performTx('notes', 'readwrite', (store) => {
      store.put(note);
    });
    notifyDataChanged();
    return res;
  },

  async deleteNote(id) {
    const res = await performTx('notes', 'readwrite', (store) => {
      store.delete(id);
    });
    notifyDataChanged();
    return res;
  },

  // INSIGHTS (Core clinical ideas)
  async getInsights() {
    return performTx('insights', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.getAll();
        req.onsuccess = () => {
          const items = req.result || [];
          items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
          resolve(items);
        };
      });
    });
  },

  async getInsight(id) {
    return performTx('insights', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
      });
    });
  },

  async saveInsight(insight) {
    const res = await performTx('insights', 'readwrite', (store) => {
      store.put(insight);
    });
    notifyDataChanged();
    return res;
  },

  async deleteInsight(id) {
    // Delete insight and associated scripts
    await performTx('insights', 'readwrite', (store) => {
      store.delete(id);
    });
    const scripts = await this.getScriptsByInsight(id);
    for (const s of scripts) {
      await this.deleteScript(s.id);
    }
    notifyDataChanged();
  },

  // SCRIPTS (Flashcard review queue)
  async getScripts() {
    return performTx('scripts', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
      });
    });
  },

  async getScriptsByInsight(insightId) {
    return performTx('scripts', 'readonly', (store) => {
      return new Promise((resolve) => {
        const index = store.index('by_insight');
        const req = index.getAll(insightId);
        req.onsuccess = () => resolve(req.result || []);
      });
    });
  },

  async getPendingReviewScripts() {
    return performTx('scripts', 'readonly', (store) => {
      return new Promise((resolve) => {
        const index = store.index('by_status');
        const req = index.getAll('pending_review');
        req.onsuccess = () => {
          const scripts = req.result || [];
          resolve(scripts);
        };
      });
    });
  },

  async saveScript(script) {
    const res = await performTx('scripts', 'readwrite', (store) => {
      store.put(script);
    });
    notifyDataChanged();
    return res;
  },

  async saveScripts(scriptsArray) {
    const database = await openDatabase();
    const res = await new Promise((resolve, reject) => {
      const tx = database.transaction('scripts', 'readwrite');
      const store = tx.objectStore('scripts');
      scriptsArray.forEach((script) => store.put(script));
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
    notifyDataChanged();
    return res;
  },

  async updateScript(script) {
    const res = await performTx('scripts', 'readwrite', (store) => {
      store.put(script);
    });
    notifyDataChanged();
    return res;
  },

  async deleteScript(id) {
    const res = await performTx('scripts', 'readwrite', (store) => {
      store.delete(id);
    });
    notifyDataChanged();
    return res;
  },

  // SCHEDULED REELS (Trial Reels & Main Reels on Calendar)
  async getScheduledReels() {
    return performTx('scheduled_reels', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.getAll();
        req.onsuccess = () => {
          const items = req.result || [];
          items.sort((a, b) => new Date(a.scheduled_date) - new Date(a.scheduled_date));
          resolve(items);
        };
      });
    });
  },

  async getScheduledReel(id) {
    return performTx('scheduled_reels', 'readonly', (store) => {
      return new Promise((resolve) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
      });
    });
  },

  async saveScheduledReel(reel) {
    const res = await performTx('scheduled_reels', 'readwrite', (store) => {
      store.put(reel);
    });
    notifyDataChanged();
    return res;
  },

  async saveScheduledReels(reelsArray) {
    const database = await openDatabase();
    const res = await new Promise((resolve, reject) => {
      const tx = database.transaction('scheduled_reels', 'readwrite');
      const store = tx.objectStore('scheduled_reels');
      reelsArray.forEach((reel) => store.put(reel));
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
    notifyDataChanged();
    return res;
  },

  async updateScheduledReel(reel) {
    const res = await performTx('scheduled_reels', 'readwrite', (store) => {
      store.put(reel);
    });
    notifyDataChanged();
    return res;
  },

  async deleteScheduledReel(id) {
    const res = await performTx('scheduled_reels', 'readwrite', (store) => {
      store.delete(id);
    });
    notifyDataChanged();
    return res;
  },

  // FULL EXPORT & IMPORT (Zero-loss JSON Backup)
  async exportFullDatabase() {
    const profile = await this.getProfile();
    const notes = await this.getNotes();
    const insights = await this.getInsights();
    const scripts = await this.getScripts();
    const scheduledReels = await this.getScheduledReels();
    const ideaMateIdeas = JSON.parse(localStorage.getItem('ideaBank_ideas') || '[]');

    return {
      appName: 'Content Mate',
      exportedAt: new Date().toISOString(),
      version: 1,
      profile,
      notes,
      insights,
      scripts,
      scheduledReels,
      ideaMateIdeas
    };
  },

  async importFullDatabase(data) {
    if (!data || !data.version) {
      throw new Error('Invalid backup file format');
    }

    if (data.profile) await this.saveProfile(data.profile);
    if (Array.isArray(data.ideaMateIdeas)) localStorage.setItem('ideaBank_ideas', JSON.stringify(data.ideaMateIdeas));
    
    // Clear and restore notes
    if (Array.isArray(data.notes)) {
      for (const n of data.notes) await this.addNote(n);
    }

    // Clear and restore insights
    if (Array.isArray(data.insights)) {
      for (const i of data.insights) await this.saveInsight(i);
    }

    // Clear and restore scripts
    if (Array.isArray(data.scripts)) {
      await this.saveScripts(data.scripts);
    }

    // Clear and restore scheduled reels
    if (Array.isArray(data.scheduledReels)) {
      await this.saveScheduledReels(data.scheduledReels);
    }

    return true;
  },

  async resetAllData() {
    const database = await openDatabase();
    const stores = ['profile', 'notes', 'insights', 'scripts', 'scheduled_reels'];
    for (const storeName of stores) {
      await new Promise((resolve, reject) => {
        const tx = database.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = (e) => reject(e.target.error);
      });
    }
    // Clear localStorage
    localStorage.clear();
    // Edit service videos live in their own database.
    try { indexedDB.deleteDatabase('ContentMate_EditMedia'); } catch { /* ignore */ }

    // A reset returns to first-run onboarding with a clean workspace.
    await this.saveProfile({
      name: '',
      specialty: '',
      audience: 'Patients',
      language: 'English',
      tone: 'Conversational & Empathetic',
      cta: 'both',
      postingDays: ['Mon', 'Wed', 'Fri'],
      onboarded: false,
      tutorialSeen: false
    });
  },

  async clearAll() {
    return this.resetAllData();
  }
};
