/**
 * Content OS for Doctors — Main Application Coordinator & Router
 * Orchestrates local-first database, mobile bottom-nav, modal sheets, and views.
 */

import { db } from './db.js';
import { DashboardView } from './components/dashboard.js';
import { NotesView } from './components/notes.js';
import { InsightCreateModal } from './components/insightCreate.js';
import { AIImportModal } from './components/aiImport.js';
import { ScriptReviewView } from './components/scriptReview.js';
import { ScheduleView } from './components/scheduleView.js';
import { TrialFeedbackModal } from './components/trialFeedback.js';
import { ManualScriptModal } from './components/manualScript.js';
import { FeedbackView } from './components/feedbackView.js';
import { LibraryView } from './components/library.js';
import { SettingsView } from './components/settings.js';
import { IdeaMateView } from './components/ideaMateView.js';
import { syncInsightToIdeaMate } from './ideamate.js';
import { WorkflowTutorial, IdeaMateTutorial } from './tutorial.js';
import { showInstallPrompt, showQueuedInstallPrompt } from './installPrompt.js';
import { rescheduleMissedPosts } from './scheduler.js';
import { formatDate, getSystemDate, escapeHtml, showToast, copyToClipboard } from './utils.js';
import { WebDAVClient } from './webdav.js';
import { EditRequestModal, EditedReelModal } from './components/editRequest.js';
import { resumeEditJobs } from './editService.js';
import { LiteApp, submitOnboardingLead } from './lite.js';
import { startClaudeBridge } from './claudeBridge.js';

const PRO_UNLOCK_KEY = 'cm_pro_unlock';

/**
 * The "unleashing Pro" moment after switching from Lite. Resolves with what
 * the doctor chose: 'tour', 'explore' or 'lite'.
 */
function showProUnlock() {
  const features = ['Trial reels', 'Script review deck', 'Clinic notes', 'Script library', 'Performance feedback', 'IdeaMate', 'Cloud sync', 'Fine-grained schedule'];
  const overlay = document.createElement('div');
  overlay.className = 'pro-unlock';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Content Mate Pro unlocked');
  overlay.innerHTML = `
    <div class="pro-unlock-rays" aria-hidden="true"></div>
    <div class="pro-unlock-stage">
      <div class="pro-unlock-orb" aria-hidden="true"><span class="pro-unlock-ring r1"></span><span class="pro-unlock-ring r2"></span><span class="pro-unlock-ring r3"></span><span class="pro-unlock-bolt">⚡</span></div>
      <p class="pro-unlock-line l1">Nice!</p>
      <h1 class="pro-unlock-line l2">Unleashing the full power of <span>Content Mate</span></h1>
      <div class="pro-unlock-chips" aria-hidden="true">${features.map((f, i) => `<span style="--i:${i}">${f}</span>`).join('')}</div>
      <p class="pro-unlock-line l3">Hope it doesn’t overwhelm you 😅 You can switch back to Lite anytime from Settings.</p>
      <div class="pro-unlock-actions pro-unlock-line l4">
        <button class="btn btn-primary btn-lg" data-unlock="tour">Show me around →</button>
        <button class="btn btn-ghost" data-unlock="explore">I’ll explore myself</button>
      </div>
      <button class="pro-unlock-back pro-unlock-line l4" data-unlock="lite">Take me back to Lite</button>
    </div>`;
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('go'));
  return new Promise((resolve) => {
    overlay.querySelectorAll('[data-unlock]').forEach((btn) => btn.addEventListener('click', () => {
      overlay.classList.add('leaving');
      setTimeout(() => { overlay.remove(); resolve(btn.dataset.unlock); }, 450);
    }));
  });
}

class ContentOSApp {
  constructor() {
    this.currentView = 'dashboard';
    this.modalActive = false;
    this.activeModalType = null;
    this.onboardingActive = false;
    this.viewContainer = document.getElementById('view-container');
    this.modalOverlay = document.getElementById('modal-overlay');
    this.modalBody = document.getElementById('modal-body');
    this.modalTitle = document.getElementById('modal-title');
    this.modalCard = document.getElementById('modal-card');
    this.headerViewTitle = document.getElementById('header-view-title');
    this.headerDate = document.getElementById('header-today-date');
    this.tutorial = new WorkflowTutorial(this);
    this.ideaMateTutorial = new IdeaMateTutorial(this);
  }

  async init() {
    // 1. A clean workspace starts with a short, guided setup—not demo data.
    const profile = await db.getProfile();
    if (!profile || !profile.onboarded) {
      await db.saveProfile({
        ...profile,
        name: profile?.name === 'Dr. Sarah Chen' ? '' : (profile?.name || ''),
        specialty: profile?.specialty === 'Cardiologist & Preventative Health' ? '' : (profile?.specialty || ''),
        clinicName: profile?.clinicName === 'Heart & Vascular Institute' ? '' : (profile?.clinicName || ''),
        audience: profile?.audience || 'Patients',
        onboarded: false,
        tutorialSeen: false
      });
    }

    const updatedProfile = await db.getProfile();
    // New workspaces start in Lite. Workspaces set up in Pro before Lite
    // existed (onboarded, no mode saved) stay in Pro.
    if (updatedProfile.appMode === 'lite' || updatedProfile.appMode === 'pro') this.mode = updatedProfile.appMode;
    else this.mode = updatedProfile.onboarded ? 'pro' : 'lite';
    const unlockingPro = this.mode === 'pro' && localStorage.getItem(PRO_UNLOCK_KEY) === '1';
    localStorage.removeItem(PRO_UNLOCK_KEY);
    if (unlockingPro) this.proUnlock = showProUnlock();
    document.documentElement.classList.remove('cm-unlocking');
    window.addEventListener('contentmate-set-mode', (event) => this.setMode(event.detail?.mode));
    const sideName = document.getElementById('sidebar-dr-name');
    if (sideName) sideName.textContent = updatedProfile.name || 'Doctor Workspace';

    // 2. Set dynamic header date
    if (this.headerDate) {
      this.headerDate.textContent = formatDate(getSystemDate());
    }

    // 3. Setup Navigation & Routing
    this.setupNavigation();
    window.addEventListener('contentmate-replay-tutorial', () => this.tutorial.start());
    window.addEventListener('ideamate-start-tutorial', () => this.ideaMateTutorial.start());
    window.addEventListener('contentmate-show-install-prompt', () => showInstallPrompt({ force: true }));
    window.addEventListener('doctor-os-system-date-change', () => {
      if (this.headerDate) this.headerDate.textContent = formatDate(getSystemDate());
      this.updateBadges();
    });

    // 4. Setup Modal listeners
    this.setupModals();

    // 5. Setup WebDAV Sync & listeners
    this.setupWebDAV();
    window.addEventListener('contentmate-data-changed', () => {
      WebDAVClient.scheduleAutoPush();
    });

    // Edit service: a finished edit becomes a post task on the dashboard.
    window.addEventListener('contentmate-edit-updated', (event) => {
      const status = event.detail?.status;
      if (status !== 'ready' && status !== 'failed') return;
      if (status === 'ready') showToast('Your edited reel is ready to post.', 'success', 5000);
      else showToast('An edit could not be completed. Open it on the dashboard for details.', 'error', 6000);
      if (this.mode !== 'lite' && !this.modalActive && ['dashboard', 'schedule'].includes(this.currentView)) this.navigateTo(this.currentView);
    });
    resumeEditJobs().catch((error) => console.error('Could not resume edit jobs', error));

    if (this.mode === 'lite') {
      await LiteApp.init(this);
      return;
    }

    // 6. Initial View Load
    const hash = window.location.hash.replace(/^#/, '');
    await this.navigateTo(hash || 'dashboard');

    if (unlockingPro) {
      // Just switched from Lite: let the animation finish, then guide them.
      const choice = await this.proUnlock;
      if (!updatedProfile.onboarded) await this.startOnboarding();
      else if (choice === 'tour') this.tutorial.start();
      else if (choice === 'lite') this.setMode('lite');
    } else if (!updatedProfile.onboarded) {
      await this.startOnboarding();
    } else {
      // Queued by the tutorial just before it reloaded the page.
      showQueuedInstallPrompt();
    }

    // 7. Update Badge Counts
    this.updateBadges();
  }

  setupWebDAV() {
    const syncBtn = document.getElementById('header-btn-sync');
    const syncDot = document.getElementById('header-sync-dot');

    const updateSyncIndicator = () => {
      const isConfigured = WebDAVClient.isConfigured();
      if (syncBtn) {
        syncBtn.classList.toggle('is-configured', isConfigured);
        syncBtn.title = isConfigured ? 'WebDAV Cloud Sync: Connected (Click to sync now)' : 'WebDAV Cloud Sync: Offline / Local only';
      }
      if (syncDot) {
        syncDot.classList.toggle('hidden', !isConfigured);
      }
    };

    updateSyncIndicator();

    window.addEventListener('contentmate-webdav-status-change', updateSyncIndicator);
    window.addEventListener('contentmate-webdav-synced', updateSyncIndicator);

    syncBtn?.addEventListener('click', async () => {
      if (!WebDAVClient.isConfigured()) {
        window.location.hash = 'settings';
        setTimeout(() => {
          document.getElementById('section-webdav-sync')?.scrollIntoView({ behavior: 'smooth' });
        }, 100);
        showToast('Configure your WebDAV server in Settings.', 'info');
        return;
      }

      syncBtn.classList.add('syncing');
      try {
        const res = await WebDAVClient.syncNow();
        showToast(res.message || 'Synced with cloud.', res.action === 'skipped' ? 'info' : 'success');
        this.navigateTo(this.currentView);
        this.updateBadges();
      } catch (err) {
        showToast(`WebDAV Sync Error: ${err.message}`, 'error');
      } finally {
        syncBtn.classList.remove('syncing');
      }
    });

    // Check startup auto-sync if enabled
    const config = WebDAVClient.getConfig();
    if (config?.autoSync && WebDAVClient.isConfigured()) {
      WebDAVClient.syncNow().then((res) => {
        if (res.action === 'pulled') {
          showToast('Updated workspace from WebDAV cloud.', 'info');
          this.navigateTo(this.currentView);
          this.updateBadges();
        }
      }).catch((e) => {
        console.warn('[WebDAV startup sync]:', e.message);
      });
    }
  }

  async setMode(mode) {
    if (mode !== 'lite' && mode !== 'pro') return;
    const profile = await db.getProfile();
    await db.saveProfile({ ...profile, appMode: mode });
    if (mode === 'pro') localStorage.setItem(PRO_UNLOCK_KEY, '1');
    history.replaceState(null, '', window.location.pathname + window.location.search);
    window.location.reload();
  }

  setupNavigation() {
    window.addEventListener('hashchange', () => {
      if (this.mode === 'lite') return;
      const hash = window.location.hash.replace(/^#/, '');
      this.navigateTo(hash || 'dashboard');
    });

    // Mobile FAB capture
    document.getElementById('bnav-fab-capture')?.addEventListener('click', () => {
      this.openModal('insightCreate');
    });

    document.getElementById('header-btn-note')?.addEventListener('click', () => {
      this.openModal('quickNote');
    });

    document.getElementById('header-btn-insight')?.addEventListener('click', () => {
      this.openModal('insightCreate');
    });

  }

  async navigateTo(viewName) {
    this.currentView = viewName;
    window.location.hash = viewName;

    if (viewName === 'dashboard') {
      const profile = await db.getProfile();
      if (profile.missedPostRescheduleMode === 'auto') await rescheduleMissedPosts();
    }

    // Update active nav links (sidebar & mobile bottom nav)
    document.querySelectorAll('.nav-link, .bnav-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.view === viewName);
    });

    // Update header title
    const titles = {
      dashboard: "Today's Workspace",
      review: "Script Review Deck",
      schedule: "Content Schedule",
      feedback: "Feedback Due",
      notes: "Quick Thoughts",
      library: "Content Library",
      settings: "Doctor Profile"
    };

    if (this.headerViewTitle) {
      this.headerViewTitle.textContent = titles[viewName] || "Doctor Workspace";
    }

    // Render corresponding view
    if (viewName === 'dashboard') {
      await DashboardView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'review') {
      await ScriptReviewView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'schedule') {
      await ScheduleView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'feedback') {
      await FeedbackView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'notes') {
      await NotesView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'library') {
      await LibraryView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'settings') {
      await SettingsView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    } else if (viewName === 'ideamate') {
      IdeaMateView.render(this.viewContainer, this.navigateTo.bind(this), this.openModal.bind(this));
    }

    this.updateBadges();
  }

  setupModals() {
    document.getElementById('modal-close-btn')?.addEventListener('click', () => this.closeModal());
    this.modalOverlay?.addEventListener('click', (e) => {
      if (e.target === this.modalOverlay) this.closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.modalActive) this.closeModal();
    });
  }

  openModal(modalType, options = {}) {
    this.modalActive = true;
    this.activeModalType = modalType;
    this.onboardingActive = modalType === 'onboarding';
    this.modalOverlay.classList.remove('hidden');
    this.modalCard?.classList.toggle('onboarding-card', modalType === 'onboarding');

    const titles = {
      insightCreate: 'Record New Idea',
      quickNote: 'Quick Thought / Scratchpad',
      aiImport: 'Import AI Script Pack',
      manualScript: 'Add Your Own Script',
      trialFeedback: '3-Day Trial Reel Feedback',
      scriptDetail: 'Reel Script',
      editRequest: 'Send Footage for Editing',
      editedReel: 'Edited Reel',
      onboarding: 'Welcome to Content Mate'
    };

    this.modalTitle.textContent = options.title || titles[modalType] || 'Action Sheet';

    if (modalType === 'custom') {
      this.modalBody.scrollTop = 0;
      options.render?.(this.modalBody, this.closeModal.bind(this));
    } else if (modalType === 'insightCreate') {
      InsightCreateModal.render(this.modalBody, options, this.closeModal.bind(this), this.openModal.bind(this));
    } else if (modalType === 'quickNote') {
      this.modalBody.innerHTML = `
        <form id="modal-form-quick-note" class="flex flex-col gap-3">
          <p style="font-size: 13px; color: var(--text-secondary);">Capture an incomplete clinical spark. Convert it into a prompt whenever ready.</p>
          <textarea id="modal-input-note" class="form-textarea" rows="3" placeholder="e.g. I should explain Vitamin D deficiency..." required></textarea>
          <div class="flex justify-between items-center" style="margin-top: 6px;">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-modal-cancel-note">Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save Thought</button>
          </div>
        </form>
      `;

      document.getElementById('btn-modal-cancel-note')?.addEventListener('click', () => this.closeModal());
      document.getElementById('modal-form-quick-note')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = document.getElementById('modal-input-note').value.trim();
        if (text) {
          const note = { id: 'note-' + Date.now(), text, created_at: new Date().toISOString(), is_archived: false };
          await db.addNote(note);
          syncInsightToIdeaMate({ id: note.id, title: text, description: text, supporting_points: text, created_at: note.created_at }, 'quick-note');
          this.closeModal();
          this.navigateTo(this.currentView);
        }
      });
    } else if (modalType === 'aiImport') {
      AIImportModal.render(this.modalBody, options, this.closeModal.bind(this), this.openModal.bind(this), this.navigateTo.bind(this));
    } else if (modalType === 'trialFeedback') {
      TrialFeedbackModal.render(this.modalBody, options, this.closeModal.bind(this), this.openModal.bind(this), this.navigateTo.bind(this));
    } else if (modalType === 'manualScript') {
      ManualScriptModal.render(this.modalBody, options, this.closeModal.bind(this), this.navigateTo.bind(this));
    } else if (modalType === 'scriptDetail') {
      const reel = options.reel || {};
      
      // Combine hook, script body, and CTA into one script
      const scriptContent = [reel.hook, reel.script, reel.cta].filter(Boolean).join('\n\n');
      const displayScript = `Title: ${reel.title || 'Untitled script'}\n\nScript:\n${scriptContent}`;

      this.modalBody.innerHTML = `
        <div class="reel-script-detail">
          <div class="reel-script-detail-meta">
            <span>${escapeHtml(reel.format || 'Reel')}</span>
            ${reel.estimated_duration ? `<span>• ${escapeHtml(reel.estimated_duration)}</span>` : ''}
          </div>
          <div id="script-view-mode">
            <div class="reel-script-detail-box" style="white-space: pre-wrap;">${escapeHtml(displayScript)}</div>
            <div class="flex justify-between items-center" style="margin-top: 16px; gap: 8px;">
              <button type="button" class="btn btn-danger btn-sm" id="btn-delete-script-detail" data-id="${reel.id}">
                🗑️ Delete Script
              </button>
              <div class="flex gap-2">
                <button type="button" class="btn btn-secondary" id="btn-edit-script">Edit Script</button>
                <button type="button" class="btn btn-ghost" id="btn-close-script-detail">Close</button>
                <button type="button" class="btn btn-primary" id="btn-copy-full-script">Copy Script</button>
              </div>
            </div>
          </div>
          <div id="script-edit-mode" class="hidden">
            <div class="form-group" style="margin-bottom: 12px;">
              <label class="form-label" for="edit-script-title">Title</label>
              <input type="text" id="edit-script-title" class="form-input" value="${escapeHtml(reel.title || '')}" />
            </div>
            <div class="form-group" style="margin-bottom: 12px;">
              <label class="form-label" for="edit-script-content">Script</label>
              <textarea id="edit-script-content" class="form-textarea" rows="12" style="font-family: var(--font-body); font-size: 14px; line-height: 1.6;">${escapeHtml(scriptContent)}</textarea>
            </div>
            <div class="flex justify-end gap-2">
              <button type="button" class="btn btn-ghost" id="btn-cancel-edit">Cancel</button>
              <button type="button" class="btn btn-primary" id="btn-save-edit">Save Changes</button>
            </div>
          </div>
        </div>
      `;

      document.getElementById('btn-close-script-detail')?.addEventListener('click', () => this.closeModal());
      
      // Copy only the script content (not the title)
      document.getElementById('btn-copy-full-script')?.addEventListener('click', () => {
        copyToClipboard(scriptContent);
        showToast('Script copied (without title)', 'success');
      });
      
      document.getElementById('btn-delete-script-detail')?.addEventListener('click', async (e) => {
        const id = e.currentTarget.dataset.id;
        if (confirm('Are you sure you want to delete this script? This cannot be undone.')) {
          await db.deleteScheduledReel(id);
          showToast('Script deleted successfully', 'success');
          this.closeModal();
          await this.navigateTo(this.currentView);
        }
      });

      // Edit functionality
      document.getElementById('btn-edit-script')?.addEventListener('click', () => {
        document.getElementById('script-view-mode').classList.add('hidden');
        document.getElementById('script-edit-mode').classList.remove('hidden');
      });

      document.getElementById('btn-cancel-edit')?.addEventListener('click', () => {
        document.getElementById('script-edit-mode').classList.add('hidden');
        document.getElementById('script-view-mode').classList.remove('hidden');
      });

      document.getElementById('btn-save-edit')?.addEventListener('click', async () => {
        const newTitle = document.getElementById('edit-script-title').value.trim();
        const newScriptContent = document.getElementById('edit-script-content').value.trim();
        
        if (!newTitle || !newScriptContent) {
          showToast('Title and script cannot be empty', 'error');
          return;
        }

        // Parse the script content back into hook, body, and CTA
        // For simplicity, we'll store the entire content in the script field
        // and extract the first paragraph as hook if it exists
        const paragraphs = newScriptContent.split('\n\n').filter(p => p.trim());
        const newHook = paragraphs[0] || '';
        const newBody = paragraphs.slice(1, -1).join('\n\n') || newScriptContent;
        const newCta = paragraphs.length > 1 ? paragraphs[paragraphs.length - 1] : '';

        reel.title = newTitle;
        reel.hook = newHook;
        reel.script = newBody;
        reel.cta = newCta;
        reel.updated_at = new Date().toISOString();

        await db.saveScheduledReel(reel);
        showToast('Script updated successfully', 'success');
        this.closeModal();
        await this.navigateTo(this.currentView);
      });
    } else if (modalType === 'editRequest' || modalType === 'editedReel') {
      const refresh = () => this.navigateTo(this.currentView);
      const Modal = modalType === 'editRequest' ? EditRequestModal : EditedReelModal;
      this.modalBody.scrollTop = 0;
      Modal.render(this.modalBody, { ...options, openModal: this.openModal.bind(this) }, this.closeModal.bind(this), refresh).then(() => { this.modalBody.scrollTop = 0; });
    } else if (modalType === 'onboarding') {
      this.renderOnboarding(options.profile);
    }
  }

  async startOnboarding() {
    const profile = await db.getProfile();
    this.openModal('onboarding', { profile });
  }

  renderOnboarding(profile) {
    let step = 0;
    let draft = {
      name: profile?.name || '',
      specialty: profile?.specialty || '',
      phone: profile?.phone || '',
      audience: profile?.audience || 'Patients'
    };

    const updateSidebarName = (name) => {
      const sideName = document.getElementById('sidebar-dr-name');
      if (sideName) sideName.textContent = name || 'Doctor Workspace';
    };

    const finish = async (skipped = false) => {
      const currentProfile = await db.getProfile();
      await db.saveProfile({
        ...currentProfile,
        ...draft,
        onboarded: true,
        tutorialSeen: false,
        tutorialSkipped: skipped
      });
      
      // Send data to Split Forms if not skipped
      if (!skipped) await submitOnboardingLead({ ...draft, mode: 'pro' });
      
      updateSidebarName(draft.name);
      this.onboardingActive = false;
      this.closeModal();
      await this.navigateTo('dashboard');
      
      if (skipped) {
        showToast('You can complete your profile anytime in Settings.', 'success');
      } else {
        // Ask if user wants to start tutorial after onboarding
        setTimeout(() => {
          this.showTutorialPrompt();
        }, 300);
      }
    };

    const steps = [
      () => `
        <div class="onboarding-intro">
          <div class="onboarding-mark">✦</div>
          <p class="onboarding-eyebrow">Let's get started</p>
          <h2>Turn clinical insights into content that works.</h2>
          <p>Package ideas in multiple formats, test them as trial reels, and post the winners.</p>
        </div>
        <form id="onboarding-profile-form" class="onboarding-form">
          <div class="form-group"><label class="form-label" for="onboarding-name">Your name</label><input id="onboarding-name" class="form-input" value="${escapeHtml(draft.name)}" placeholder="e.g. Dr. Ananya Shah" required autofocus></div>
          <div class="form-group"><label class="form-label" for="onboarding-specialty">Your specialty</label><input id="onboarding-specialty" class="form-input" value="${escapeHtml(draft.specialty)}" placeholder="e.g. Dermatology" required></div>
          <div class="form-group"><label class="form-label" for="onboarding-phone">Phone number</label><input id="onboarding-phone" type="tel" class="form-input" value="${escapeHtml(draft.phone)}" placeholder="e.g. +91 98765 43210" required></div>
          <div class="form-group"><label class="form-label" for="onboarding-audience">Who do you want to reach?</label><select id="onboarding-audience" class="form-select"><option value="Patients" ${draft.audience === 'Patients' ? 'selected' : ''}>Patients</option><option value="Doctors" ${draft.audience === 'Doctors' ? 'selected' : ''}>Other doctors</option><option value="Both" ${draft.audience === 'Both' ? 'selected' : ''}>Both</option></select></div>
          <div class="onboarding-actions"><button class="btn btn-primary btn-lg" type="submit">Build my workflow <span aria-hidden="true">→</span></button></div>
        </form>`,
      () => `
        <div class="onboarding-intro onboarding-centered">
          <div class="onboarding-mark">⌁</div>
          <p class="onboarding-eyebrow">One insight, multiple angles</p>
          <h2>Test different formats. Post what works.</h2>
          <p>Your intern packages one idea into multiple video formats so your audience can tell you what lands.</p>
        </div>
        <div class="onboarding-highlight"><span>Trial reels</span><strong>Different packaging, same trusted insight</strong></div>
        <div class="onboarding-actions"><button class="btn btn-ghost" id="onboarding-back">Back</button><button class="btn btn-primary btn-lg" id="onboarding-next">Show me the workflow <span aria-hidden="true">→</span></button></div>`,
      () => `
        <div class="onboarding-intro">
          <p class="onboarding-eyebrow">Quick routine</p>
          <h2>From clinic thought to scheduled content.</h2>
          <p>Capture ideas fast, develop them when you're free.</p>
        </div>
        <ol class="onboarding-timeline">
          <li><span>1</span><div><strong>Quick Note</strong><p>Jot down the thought in seconds.</p></div></li>
          <li><span>2</span><div><strong>Add details</strong><p>Develop the insight when you have time.</p></div></li>
          <li><span>3</span><div><strong>Generate scripts</strong><p>Copy prompt, paste in AI, bring back results.</p></div></li>
          <li><span>4</span><div><strong>Review & accept</strong><p>Keep the strongest, reject the rest.</p></div></li>
        </ol>
        <div class="onboarding-actions"><button class="btn btn-ghost" id="onboarding-back">Back</button><button class="btn btn-primary btn-lg" id="onboarding-next">See how it learns <span aria-hidden="true">→</span></button></div>`,
      () => `
        <div class="onboarding-intro onboarding-centered">
          <div class="onboarding-mark">↗</div>
          <p class="onboarding-eyebrow">Test and learn</p>
          <h2>Post trial reels. Promote the winners.</h2>
          <p>Three days after posting, log each reel’s performance. The best-performing version becomes a main reel and is scheduled on your profile—so good ideas get the reach they deserve.</p>
        </div>
        <div class="onboarding-loop"><div>Clinical insight</div><i>→</i><div>Trial reels</div><i>→</i><div>3-day results</div><i>→</i><div class="onboarding-loop-winner">Main reel</div></div>
        <p class="onboarding-closing">Content Mate organizes the system. You focus on clinical insights.</p>
        <div class="onboarding-actions"><button class="btn btn-ghost" id="onboarding-back">Back</button><button class="btn btn-primary btn-lg" id="onboarding-finish">Open my workspace <span aria-hidden="true">→</span></button></div>`
    ];

    const renderStep = () => {
      this.modalBody.innerHTML = `<div class="onboarding-flow"><div class="onboarding-progress" aria-label="Step ${step + 1} of ${steps.length}">${steps.map((_, index) => `<span class="${index <= step ? 'active' : ''}"></span>`).join('')}</div>${steps[step]()}`;
      document.getElementById('onboarding-profile-form')?.addEventListener('submit', (event) => {
        event.preventDefault();
        const submitButton = event.currentTarget.querySelector('button[type="submit"]');
        if (submitButton?.disabled) return;
        if (submitButton) {
          submitButton.disabled = true;
          submitButton.setAttribute('aria-busy', 'true');
          submitButton.innerHTML = 'Getting your workspace ready<span aria-hidden="true">…</span>';
        }
        draft = { name: document.getElementById('onboarding-name').value.trim(), specialty: document.getElementById('onboarding-specialty').value.trim(), phone: document.getElementById('onboarding-phone').value.trim(), audience: document.getElementById('onboarding-audience').value };
        finish(false).catch((error) => {
          console.error('Onboarding error:', error);
          if (submitButton) {
            submitButton.disabled = false;
            submitButton.removeAttribute('aria-busy');
            submitButton.innerHTML = 'Build my workflow <span aria-hidden="true">→</span>';
          }
          showToast('We could not finish setting up your workspace. Please try again.', 'error');
        });
      });
      document.getElementById('onboarding-back')?.addEventListener('click', () => { step -= 1; renderStep(); });
      document.getElementById('onboarding-next')?.addEventListener('click', () => { step += 1; renderStep(); });
      document.getElementById('onboarding-finish')?.addEventListener('click', () => finish(false));
    };

    renderStep();
  }

  showTutorialPrompt() {
    const promptOverlay = document.createElement('div');
    promptOverlay.className = 'tutorial-prompt-overlay';
    promptOverlay.innerHTML = `
      <div class="tutorial-prompt-card">
        <h3>Start Tutorial?</h3>
        <p>Get a quick walkthrough of Content Mate's workflow (estimated time: 2 min)</p>
        <div class="tutorial-prompt-actions">
          <button class="btn btn-ghost" id="tutorial-prompt-skip">Start using</button>
          <button class="btn btn-primary" id="tutorial-prompt-start">Start tutorial</button>
        </div>
        <p class="tutorial-prompt-hint">You can do it anytime from Settings</p>
      </div>
    `;
    document.body.appendChild(promptOverlay);

    document.getElementById('tutorial-prompt-start')?.addEventListener('click', () => {
      promptOverlay.remove();
      this.tutorial.start();
    });

    document.getElementById('tutorial-prompt-skip')?.addEventListener('click', async () => {
      promptOverlay.remove();
      const profile = await db.getProfile();
      await db.saveProfile({ ...profile, tutorialSeen: true, tutorialSkipped: true });
      showToast('You can start the tutorial anytime from Settings.', 'success');
      showInstallPrompt();
    });
  }

  async closeModal() {
    if (this.onboardingActive) return;

    if (this.activeModalType === 'insightCreate') {
      const title = document.getElementById('insight-title')?.value.trim() || '';
      const details = document.getElementById('insight-details')?.value.trim() || '';
      const cta = document.getElementById('insight-cta')?.value.trim() || '';
      const references = document.getElementById('insight-references')?.value.trim() || '';
      const hasUnfinishedIdea = Boolean(title || details || cta || references);

      if (hasUnfinishedIdea) {
        const shouldSave = confirm('Your idea is not finished. Save your progress to Notes before leaving?\n\nSelect OK to save it, or Cancel to keep working.');
        if (!shouldSave) return;

        const noteText = [
          title && `Idea: ${title}`,
          details && `Details: ${details}`,
          cta && `CTA: ${cta}`,
          references && `Extra context: ${references}`
        ].filter(Boolean).join('\n\n');
        await db.addNote({
          id: `note-${Date.now()}`,
          text: noteText,
          created_at: new Date().toISOString(),
          is_archived: false,
          source: 'unfinished_insight'
        });
        showToast('Unfinished idea saved to Notes.', 'success');
      }
    }

    this.modalActive = false;
    this.activeModalType = null;
    this.modalOverlay.classList.add('hidden');
    this.modalCard?.classList.remove('onboarding-card');
    this.modalBody.innerHTML = '';
    this.updateBadges();
  }

  async updateBadges() {
    const pendingScripts = await db.getPendingReviewScripts();
    const profile = await db.getProfile();
    const allReels = await db.getScheduledReels();
    const allNotes = await db.getNotes();

    // Review badge
    const reviewCount = pendingScripts.length;
    const badgeReviewD = document.getElementById('badge-review-count');
    const badgeReviewM = document.getElementById('bnav-badge-review');
    if (badgeReviewD && badgeReviewM) {
      badgeReviewD.textContent = reviewCount;
      badgeReviewM.textContent = reviewCount;
      badgeReviewD.classList.toggle('hidden', reviewCount === 0);
      badgeReviewM.classList.toggle('hidden', reviewCount === 0);
    }

    // Feedback badge (posted >= 3 days ago)
    const systemDate = getSystemDate();
    const trialCountByInsight = allReels.reduce((counts, reel) => {
      if (reel.is_trial_reel && reel.insight_id) counts[reel.insight_id] = (counts[reel.insight_id] || 0) + 1;
      return counts;
    }, {});
    const feedbackDueCount = allReels.filter((r) => {
      if (profile.enableTrialReelWorkflow === false || !r.is_trial_reel || !r.insight_id || trialCountByInsight[r.insight_id] < 2 || r.status !== 'posted' || r.feedback_logged) return false;
      const diff = Math.floor((systemDate - new Date(r.posted_date || r.scheduled_date)) / (1000 * 60 * 60 * 24));
      return diff >= 3;
    }).length;

    const badgeFeedD = document.getElementById('badge-feedback-count');
    const badgeFeedM = document.getElementById('bnav-badge-feedback');
    if (badgeFeedD && badgeFeedM) {
      badgeFeedD.textContent = feedbackDueCount;
      badgeFeedM.textContent = feedbackDueCount;
      badgeFeedD.classList.toggle('hidden', feedbackDueCount === 0);
      badgeFeedM.classList.toggle('hidden', feedbackDueCount === 0);
    }

    // Notes badge
    const activeNotesCount = allNotes.filter((n) => !n.is_archived).length;
    const badgeNotesD = document.getElementById('badge-notes-count');
    const badgeNotesM = document.getElementById('bnav-badge-notes');
    if (badgeNotesD && badgeNotesM) {
      badgeNotesD.textContent = activeNotesCount;
      badgeNotesM.textContent = activeNotesCount;
      badgeNotesD.classList.toggle('hidden', activeNotesCount === 0);
      badgeNotesM.classList.toggle('hidden', activeNotesCount === 0);
    }
  }
}

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', () => {
  startClaudeBridge();
  const app = new ContentOSApp();
  app.init().catch((error) => {
    console.error('[Content Mate startup]', error);
    document.documentElement.classList.remove('cm-unlocking');
    const container = document.getElementById('view-container');
    if (!container) return;
    container.innerHTML = `
      <div class="loading-state startup-error" role="alert">
        <h2>We couldn’t open your workspace</h2>
        <p>${escapeHtml(error?.message || 'The local workspace could not be loaded.')}</p>
        <div class="flex justify-center gap-2">
          <button class="btn btn-primary" id="startup-retry">Try again</button>
          <button class="btn btn-secondary" id="startup-reset">Reset local workspace</button>
        </div>
        <small>Resetting removes this browser’s local workspace data. Use it only if retrying does not work.</small>
      </div>`;
    document.getElementById('startup-retry')?.addEventListener('click', () => window.location.reload());
    document.getElementById('startup-reset')?.addEventListener('click', () => {
      if (!confirm('Delete this browser\'s local workspace and start over?')) return;
      indexedDB.deleteDatabase('DoctorContentOS_DB').onsuccess = () => window.location.reload();
    });
  });
});
