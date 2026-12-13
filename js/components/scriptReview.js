/**
 * Content OS for Doctors — Flashcard Script Review Deck
 * 1 card at a time. Zero spreadsheets. Accept, in-place Edit, Reject, Review Later.
 */

import { db } from '../db.js';
import { getFormatById } from '../formats.js';
import { scheduleAcceptedScript } from '../scheduler.js';
import { showToast, escapeHtml, formatRelativeDate } from '../utils.js';

export const ScriptReviewView = {
  queue: [],
  currentIndex: 0,
  isEditing: false,
  acceptedCount: 0,

  async render(container, navigateTo, openModal) {
    // 1. Fetch pending scripts
    const pending = await db.getPendingReviewScripts();
    this.queue = pending;
    this.currentIndex = 0;
    this.isEditing = false;
    this.acceptedCount = 0;
    const profile = await db.getProfile();
    this.enableTrialReelWorkflow = profile.enableTrialReelWorkflow !== false;

    this.renderCurrentCard(container, navigateTo, openModal);
  },

  /**
   * Under the deck: the doctor's notes and the scripts they junked, so
   * nothing they wrote or rejected is lost from view.
   */
  async renderExtras(container, navigateTo, openModal) {
    const host = document.createElement('div');
    host.className = 'review-extras';
    host.id = 'review-extras';
    container.querySelector('#review-extras')?.remove();
    container.appendChild(host);

    const [notes, scripts] = await Promise.all([db.getNotes(), db.getScripts()]);
    if (!host.isConnected) return;
    const activeNotes = notes.filter((note) => !note.is_archived).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const junked = scripts.filter((script) => script.status === 'rejected').sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));

    host.innerHTML = `
      <section class="card review-extra-card">
        <div class="review-extra-head">
          <h3>📝 Your notes <span class="review-extra-count">${activeNotes.length}</span></h3>
          <button class="btn btn-ghost btn-sm" data-review-act="all-notes">Open Notes</button>
        </div>
        ${activeNotes.length ? `<div class="review-extra-list">${activeNotes.slice(0, 6).map((note) => `
          <div class="review-note">
            <p>${escapeHtml(note.text)}</p>
            <div class="review-extra-row"><span>${escapeHtml(formatRelativeDate(note.created_at))}</span><button class="btn btn-accent btn-sm" data-review-act="note-to-idea" data-id="${escapeHtml(note.id)}">Turn into scripts</button></div>
          </div>`).join('')}</div>${activeNotes.length > 6 ? `<p class="review-extra-more">+ ${activeNotes.length - 6} more in Notes</p>` : ''}`
          : '<p class="review-extra-empty">No notes yet. Quick thoughts you jot down show up here while you review.</p>'}
      </section>
      <section class="card review-extra-card">
        <div class="review-extra-head">
          <h3>🗑️ Junked scripts <span class="review-extra-count">${junked.length}</span></h3>
        </div>
        ${junked.length ? `<div class="review-extra-list">${junked.map((script) => `
          <details class="review-junk">
            <summary><span class="review-junk-title">${escapeHtml(script.title || 'Untitled script')}</span><span class="review-junk-meta">${escapeHtml(script.format || '')}${script.updated_at ? ` · ${escapeHtml(formatRelativeDate(script.updated_at))}` : ''}</span></summary>
            <div class="review-junk-body">
              ${script.hook ? `<p><strong>Hook:</strong> ${escapeHtml(script.hook)}</p>` : ''}
              <p>${escapeHtml(script.script || '')}</p>
              ${script.cta ? `<p><strong>CTA:</strong> ${escapeHtml(script.cta)}</p>` : ''}
              <div class="review-extra-row"><button class="btn btn-ghost btn-sm" data-review-act="junk-delete" data-id="${escapeHtml(script.id)}">Delete forever</button><button class="btn btn-secondary btn-sm" data-review-act="junk-restore" data-id="${escapeHtml(script.id)}">Back to review</button></div>
            </div>
          </details>`).join('')}</div>`
          : '<p class="review-extra-empty">Scripts you reject land here, so you can look at them again or bring them back.</p>'}
      </section>`;

    host.querySelectorAll('[data-review-act]').forEach((btn) => btn.addEventListener('click', async (event) => {
      const { reviewAct: act, id } = event.currentTarget.dataset;
      if (act === 'all-notes') navigateTo('notes');
      else if (act === 'note-to-idea') {
        const note = activeNotes.find((item) => item.id === id);
        if (note) openModal('insightCreate', { prefillTitle: note.text, noteId: note.id });
      } else if (act === 'junk-restore') {
        const script = junked.find((item) => item.id === id);
        if (!script) return;
        script.status = 'pending_review';
        script.updated_at = new Date().toISOString();
        await db.updateScript(script);
        showToast('Back in your review deck.', 'success');
        this.render(container, navigateTo, openModal);
      } else if (act === 'junk-delete') {
        if (!confirm('Delete this script for good? This cannot be undone.')) return;
        await db.deleteScript(id);
        showToast('Script deleted.', 'success');
        this.renderExtras(container, navigateTo, openModal);
      }
    }));
  },

  renderCurrentCard(container, navigateTo, openModal) {
    if (this.queue.length === 0 || this.currentIndex >= this.queue.length) {
      this.renderCompletionScreen(container, navigateTo);
      this.renderExtras(container, navigateTo, openModal);
      return;
    }

    const script = this.queue[this.currentIndex];
    const formatMeta = getFormatById(script.format);
    const progressPercent = Math.round(((this.currentIndex) / this.queue.length) * 100);

    let html = `
      <div class="flashcard-wrapper">
        
        <!-- Progress & Deck Counter -->
        <div>
          <div class="flashcard-progress-bar">
            <span>Script Review Deck</span>
            <span>Card ${this.currentIndex + 1} of ${this.queue.length}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width: ${progressPercent}%;"></div>
          </div>
        </div>

        <!-- The Single Flashcard -->
        <div class="flashcard" id="active-flashcard">
          
          <!-- Card Top Format Header -->
          <div class="flashcard-header">
            <div class="flex items-center gap-2">
              <span style="font-size: 18px;">${formatMeta.icon || '💡'}</span>
              <span style="font-family: var(--font-heading); font-size: 14px; font-weight: 700; color: var(--text-primary);">
                ${escapeHtml(script.format)}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <span class="action-card-badge badge-gray">${script.estimated_duration || '45s'}</span>
              <span class="action-card-badge badge-blue">AI Score ${script.confidence || 9.0}</span>
            </div>
          </div>

          <!-- Card Content Body (Readable or In-place Editable) -->
          <div class="flashcard-body ${this.isEditing ? 'flashcard-editable' : ''}">
            
            <!-- Title -->
            <div class="flashcard-section">
              <span class="section-label">Script Title</span>
              ${
                this.isEditing
                  ? `<input type="text" id="edit-title" value="${escapeHtml(script.title)}" />`
                  : `<h2 style="font-family: var(--font-heading); font-size: 18px; font-weight: 700; color: var(--text-primary);">${escapeHtml(script.title)}</h2>`
              }
            </div>

            <!-- Body Spoken Script -->
            <div class="flashcard-section">
              <span class="section-label">Script</span>
              ${
                this.isEditing
                  ? `<textarea id="edit-script" rows="6">${escapeHtml(script.script)}</textarea>`
                  : `<div class="flashcard-script-text">${escapeHtml(script.script)}</div>`
              }
            </div>

            <!-- Call-To-Action -->
            <div class="flashcard-section">
              <span class="section-label">Call-To-Action (CTA)</span>
              ${
                this.isEditing
                  ? `<input type="text" id="edit-cta" value="${escapeHtml(script.cta)}" />`
                  : `<div class="flashcard-cta">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
                      <span>${escapeHtml(script.cta)}</span>
                    </div>`
              }
            </div>
          </div>

          <!-- Clear acceptance choices: trial or main, plus edit/reject/later. -->
          <div class="flashcard-actions">
            <button class="btn btn-reject btn-lg" id="btn-card-reject" title="Archive and remove from workflow" ${this.isEditing ? 'disabled aria-disabled="true"' : ''}>
              <span>✕ Reject</span>
            </button>

            <button class="btn btn-later btn-lg" id="btn-card-later" title="Skip for now and return later" ${this.isEditing ? 'disabled aria-disabled="true"' : ''}>
              <span>⏱ Later</span>
            </button>

            <button class="btn btn-edit btn-lg" id="btn-card-edit">
              <span>${this.isEditing ? '✓ Done Editing' : '✎ Edit'}</span>
            </button>

            <button class="btn btn-secondary btn-lg" id="btn-card-accept-trial" title="Schedule this as a trial to compare with other trials for the same insight" ${this.isEditing ? 'disabled aria-disabled="true"' : ''}>
              <span>Accept as Trial</span>
            </button>
            <button class="btn btn-accept btn-lg" id="btn-card-accept-main" title="Schedule this directly as a main reel; it will not enter trial feedback" ${this.isEditing ? 'disabled aria-disabled="true"' : ''}>
              <span>Accept as Main Reel →</span>
            </button>
          </div>
        </div>
      </div>
    `;

    container.innerHTML = html;
    this.renderExtras(container, navigateTo, openModal);

    const acceptScript = async (reelType) => {
      // If was editing, capture latest changes first
      if (this.isEditing) {
        this.saveCurrentEdits(script);
      }

      script.status = 'accepted';
      script.updated_at = new Date().toISOString();
      await db.updateScript(script);

      await scheduleAcceptedScript(script, reelType);
      this.acceptedCount++;

      showToast(reelType === 'main' ? 'Accepted as a Main Reel.' : 'Accepted as a Trial Reel.', 'success');
      this.isEditing = false;
      this.currentIndex++;
      this.renderCurrentCard(container, navigateTo, openModal);
    };
    document.getElementById('btn-card-accept-trial')?.addEventListener('click', () => acceptScript('trial'));
    document.getElementById('btn-card-accept-main')?.addEventListener('click', () => acceptScript('main'));

    // 2. IN-PLACE EDIT ACTION (No page jump!)
    document.getElementById('btn-card-edit')?.addEventListener('click', async () => {
      if (this.isEditing) {
        // Save inline edits
        this.saveCurrentEdits(script);
        await db.updateScript(script);
        this.isEditing = false;
        showToast('Changes saved to script!', 'success');
        this.renderCurrentCard(container, navigateTo, openModal);
      } else {
        this.isEditing = true;
        this.renderCurrentCard(container, navigateTo, openModal);
      }
    });

    // 3. REJECT ACTION (Archives script cleanly)
    document.getElementById('btn-card-reject')?.addEventListener('click', async () => {
      script.status = 'rejected';
      script.updated_at = new Date().toISOString();
      await db.updateScript(script);

      showToast('Script junked. Find it under Junked scripts below.', 'info');
      this.isEditing = false;
      this.currentIndex++;
      this.renderCurrentCard(container, navigateTo, openModal);
    });

    // 4. REVIEW LATER ACTION (persists outside of today's review queue)
    document.getElementById('btn-card-later')?.addEventListener('click', async () => {
      script.status = 'review_later';
      script.updated_at = new Date().toISOString();
      await db.updateScript(script);
      this.queue.splice(this.currentIndex, 1);

      showToast('Saved for later. You can return to it from your Content Library.', 'info');
      this.isEditing = false;
      this.renderCurrentCard(container, navigateTo, openModal);
    });
  },

  saveCurrentEdits(script) {
    const titleInput = document.getElementById('edit-title');
    const scriptInput = document.getElementById('edit-script');
    const ctaInput = document.getElementById('edit-cta');

    if (titleInput) script.title = titleInput.value.trim();
    if (scriptInput) script.script = scriptInput.value.trim();
    if (ctaInput) script.cta = ctaInput.value.trim();
  },

  renderCompletionScreen(container, navigateTo) {
    container.innerHTML = `
      <div class="action-deck">
        <div class="card text-center" style="padding: 40px 24px; max-width: 560px; margin: 20px auto;">
          <div style="width: 56px; height: 56px; border-radius: 50%; background: var(--accent-green-subtle); color: var(--accent-green); display: flex; align-items: center; justify-content: center; margin: 0 auto 16px;">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
          </div>
          
          <h2 style="font-family: var(--font-heading); font-size: 22px; font-weight: 700; color: var(--text-primary); margin-bottom: 8px;">
            All Scripts Reviewed!
          </h2>

          <p style="font-size: 14.5px; color: var(--text-secondary); line-height: 1.5; margin-bottom: 24px;">
            Your accepted scripts have been added to the calendar using the choices you made.
          </p>

          <div class="flex gap-3 justify-center" style="flex-wrap: wrap;">
            <button class="btn btn-primary btn-lg" id="btn-completion-view-schedule">
              <span>View Auto-Balanced Schedule →</span>
            </button>
            <button class="btn btn-secondary btn-lg" id="btn-completion-go-today">
              <span>Back to Today</span>
            </button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('btn-completion-view-schedule')?.addEventListener('click', () => navigateTo('schedule'));
    document.getElementById('btn-completion-go-today')?.addEventListener('click', () => navigateTo('dashboard'));
  }
};
