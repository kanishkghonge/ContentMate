/**
 * Content Mate — Edit Service modals
 *  - EditRequestModal: after "Mark Filmed", upload raw footage + style brief.
 *  - EditedReelModal: preview the edited reel, Share to Instagram, mark posted.
 */

import { db } from '../db.js';
import { showToast, escapeHtml, formatDate, getDevToolsEnabled } from '../utils.js';
import { EDIT_STYLE_OPTIONS, DEFAULT_EDIT_BRIEF, submitEditJob, getMediaFile, shareToInstagram, markEditedReelShared, downloadFile, discardEditJob, buildCaption, generateTestClip, getMockDelaySeconds, isLiveMode, getAccountInfo, creditsFor, requestRevision, FREE_REVISIONS, CREDIT_MENU } from '../editService.js';

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 1 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

function radioGroup(name, options, selected) {
  return options.map(([value, label]) => `
    <label class="edit-option">
      <input type="radio" name="${name}" value="${value}" ${value === selected ? 'checked' : ''}>
      <span>${escapeHtml(label)}</span>
    </label>`).join('');
}

export const EditRequestModal = {
  async render(container, options, closeModal, refresh) {
    const reel = options.reel ? await db.getScheduledReel(options.reel.id) : null;
    if (!reel) { container.innerHTML = '<p>This reel could not be found.</p>'; return; }

    const profile = await db.getProfile();
    const brief = { ...DEFAULT_EDIT_BRIEF, ...(profile.editStyleDefaults || {}) };
    const isDev = getDevToolsEnabled();
    const live = isLiveMode();
    let files = [];
    let balance = null;
    // Pre-pick the length tier from the script's estimated duration when there is one.
    const seconds = parseInt(String(reel.estimated_duration || '').match(/\d+/g)?.pop() || '', 10);
    if (seconds) brief.length = seconds <= 30 ? 'short' : seconds <= 60 ? 'standard' : 'long';

    container.innerHTML = `
      <form id="edit-request-form" class="edit-request">
        <div class="edit-request-reel">
          <span class="action-card-badge badge-blue">✓ Filmed</span>
          <strong>${escapeHtml(reel.title || 'Untitled reel')}</strong>
          <span class="edit-request-meta">Posting ${formatDate(reel.scheduled_date)}</span>
        </div>

        <section class="edit-step">
          <h4><span class="edit-step-num">1</span> Upload raw footage</h4>
          <p class="settings-helper">Add every take straight from your phone — retakes and mistakes are fine, the editor picks the best ones.</p>
          <label class="edit-dropzone" for="edit-raw-files">
            <input type="file" id="edit-raw-files" accept="video/*" multiple class="hidden">
            <span class="edit-dropzone-icon" aria-hidden="true">🎞️</span>
            <span class="edit-dropzone-text">Tap to choose video clips</span>
          </label>
          ${isDev ? '<button type="button" class="btn btn-ghost btn-sm" id="edit-dev-test-clip">⌘ Dev: add a generated 4-second test clip</button>' : ''}
          <ul class="edit-file-list" id="edit-file-list"></ul>
        </section>

        <section class="edit-step">
          <h4><span class="edit-step-num">2</span> How should it feel?</h4>
          <p class="form-label">Length of the finished reel</p>
          <div class="edit-option-grid">${radioGroup('edit-length', EDIT_STYLE_OPTIONS.length, brief.length)}</div>
          <p class="form-label" style="margin-top:12px;">Pace</p>
          <div class="edit-option-grid">${radioGroup('edit-pace', EDIT_STYLE_OPTIONS.pace, brief.pace)}</div>
          <p class="form-label" style="margin-top:12px;">Captions</p>
          <div class="edit-option-grid">${radioGroup('edit-captions', EDIT_STYLE_OPTIONS.captions, brief.captions)}</div>
          <p class="form-label" style="margin-top:12px;">Music</p>
          <div class="edit-option-grid">${radioGroup('edit-music', EDIT_STYLE_OPTIONS.music, brief.music)}</div>
          <p class="form-label" style="margin-top:12px;">Extras</p>
          <div class="edit-option-grid">
            ${EDIT_STYLE_OPTIONS.extras.map(([value, label]) => `
              <label class="edit-option"><input type="checkbox" name="edit-extras" value="${value}" ${brief.extras?.includes(value) ? 'checked' : ''}><span>${escapeHtml(label)}</span></label>`).join('')}
          </div>
          <label class="form-label" for="edit-notes" style="margin-top:12px;">Anything specific? <span class="form-sublabel">optional</span></label>
          <textarea id="edit-notes" class="form-textarea" rows="3" placeholder="e.g. Use take 2 for the hook, cut the part where I cough, show an X-ray at 'fracture'">${escapeHtml(options.notes || '')}</textarea>
          <label class="edit-option" style="margin-top:10px;"><input type="checkbox" id="edit-save-default" ${profile.editStyleDefaults ? '' : 'checked'}><span>Remember this style for my next reels</span></label>
        </section>

        <label class="edit-option edit-consent"><input type="checkbox" id="edit-consent"><span>Anyone else on camera (patients, staff) has agreed to appear in a public reel. I understand my footage is edited with AI (Anthropic's Claude), stored on Cloudflare, and deleted 30 days after upload.</span></label>

        ${live
          ? '<div class="edit-credit-line" id="edit-credit-line">Checking your credits…</div>'
          : `<p class="edit-mock-note">🧪 Test mode: the edit finishes in ${getMockDelaySeconds()}s and returns your first clip unchanged.</p>`}

        <div class="flex justify-between items-center" style="gap:8px;">
          <button type="button" class="btn btn-ghost btn-sm" id="edit-skip">I'll edit it myself</button>
          <button type="submit" class="btn btn-primary" id="edit-submit" disabled>Send for editing</button>
        </div>
      </form>`;

    const fileList = container.querySelector('#edit-file-list');
    const submitBtn = container.querySelector('#edit-submit');
    const currentBrief = () => {
      const chosen = (name) => container.querySelector(`input[name="${name}"]:checked`)?.value;
      return {
        length: chosen('edit-length'),
        pace: chosen('edit-pace'),
        captions: chosen('edit-captions'),
        music: chosen('edit-music'),
        extras: Array.from(container.querySelectorAll('input[name="edit-extras"]:checked')).map((el) => el.value),
        notes: container.querySelector('#edit-notes').value.trim()
      };
    };
    const cost = () => creditsFor(currentBrief());
    const notEnough = () => live && balance !== null && cost() > balance;
    const consented = () => container.querySelector('#edit-consent')?.checked === true;
    const canSend = () => files.length > 0 && !notEnough() && consented();
    const renderCredits = () => {
      const line = container.querySelector('#edit-credit-line');
      if (!line || balance === null) return;
      line.innerHTML = notEnough()
        ? `This edit uses <strong>${cost()} credits</strong> but you have ${balance}. Top up to send it.`
        : `This edit uses <strong>${cost()} credits</strong> · you have ${balance}. First change request is free.`;
      line.classList.toggle('edit-credit-short', notEnough());
      submitBtn.disabled = !canSend();
    };
    container.querySelectorAll('input[name="edit-length"], input[name="edit-extras"]').forEach((el) => el.addEventListener('change', renderCredits));
    if (live) {
      getAccountInfo()
        .then((info) => { balance = info.credits; renderCredits(); })
        .catch((error) => { const line = container.querySelector('#edit-credit-line'); if (line) { line.textContent = `Could not reach the edit service: ${error.message}`; line.classList.add('edit-credit-short'); } });
    }
    const renderFiles = () => {
      fileList.innerHTML = files.map((file, index) => `
        <li><span>🎬 ${escapeHtml(file.name)}</span><span class="edit-file-size">${formatBytes(file.size)}</span><button type="button" class="btn btn-ghost btn-sm edit-file-remove" data-index="${index}" aria-label="Remove ${escapeHtml(file.name)}">✕</button></li>`).join('');
      submitBtn.disabled = !canSend();
      submitBtn.textContent = files.length ? `Send ${files.length} clip${files.length === 1 ? '' : 's'} for editing` : 'Send for editing';
      fileList.querySelectorAll('.edit-file-remove').forEach((btn) => btn.addEventListener('click', () => {
        files.splice(Number(btn.dataset.index), 1);
        renderFiles();
      }));
    };

    container.querySelector('#edit-consent').addEventListener('change', () => { submitBtn.disabled = !canSend(); });
    container.querySelector('#edit-raw-files').addEventListener('change', (event) => {
      const picked = Array.from(event.target.files || []).filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(f.name));
      if (picked.length < (event.target.files?.length || 0)) showToast('Only video files were added.', 'info');
      files = files.concat(picked);
      event.target.value = '';
      renderFiles();
    });

    container.querySelector('#edit-dev-test-clip')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Recording test clip…';
      try {
        files.push(await generateTestClip(reel.title || 'Raw footage test'));
        renderFiles();
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '⌘ Dev: add a generated 4-second test clip';
      }
    });

    container.querySelector('#edit-skip').addEventListener('click', () => { closeModal(); refresh(); });

    container.querySelector('#edit-request-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!canSend()) return;
      const newBrief = currentBrief();
      submitBtn.disabled = true;
      submitBtn.textContent = live ? 'Uploading… 0%' : 'Saving footage…';
      try {
        await submitEditJob(reel.id, files, newBrief, (fraction) => { submitBtn.textContent = `Uploading… ${Math.round(fraction * 100)}%`; });
        if (container.querySelector('#edit-save-default').checked) {
          const { notes, ...styleOnly } = newBrief;
          await db.saveProfile({ ...profile, editStyleDefaults: styleOnly });
        }
        showToast(live ? `Footage sent: ${creditsFor(newBrief)} credits used. You'll get a post task when it's ready.` : 'Footage sent for editing. You\'ll get a post task when it\'s ready.', 'success', 5000);
        closeModal();
        refresh();
      } catch (error) {
        showToast(error.message || 'Could not save the footage.', 'error');
        submitBtn.disabled = false;
        renderFiles();
      }
    });
  }
};

export const EditedReelModal = {
  async render(container, options, closeModal, refresh) {
    const reel = options.reel ? await db.getScheduledReel(options.reel.id) : null;
    const job = reel?.edit_job;
    if (!job) { container.innerHTML = '<p>No edit found for this reel.</p>'; return; }

    if (job.status === 'failed') {
      container.innerHTML = `
        <div class="edit-request">
          <p><strong>${escapeHtml(reel.title)}</strong> could not be edited.</p>
          <p class="edit-error">${escapeHtml(job.error || 'The edit failed.')}</p>
          <p class="settings-helper">${job.mode === 'live' ? 'Your credits were refunded.' : ''} You can send the footage again.</p>
          <div class="flex justify-between" style="margin-top:12px;">
            <button class="btn btn-secondary btn-sm" id="edited-close">Close</button>
            <button class="btn btn-primary btn-sm" id="edited-resend">Send footage again</button>
          </div>
        </div>`;
      container.querySelector('#edited-close').addEventListener('click', closeModal);
      container.querySelector('#edited-resend').addEventListener('click', () => { closeModal(); options.openModal?.('editRequest', { reel }); });
      return;
    }

    if (job.status === 'editing') {
      container.innerHTML = `
        <div class="edit-request">
          <p><strong>${escapeHtml(reel.title)}</strong> ${job.revision ? 'is being re-edited with your changes' : 'is being edited'}.</p>
          <p class="settings-helper">Sent ${new Date(job.submitted_at).toLocaleString()} · ${job.raw_file_names.length} clip${job.raw_file_names.length === 1 ? '' : 's'} (${formatBytes(job.raw_total_bytes)})</p>
          <p class="settings-helper">${job.mode === 'live' ? 'Usually ready within a few hours. You\'ll get a post task when it\'s done.' : `Expected ready: ${new Date(job.ready_at).toLocaleTimeString()}`}</p>
          <div class="flex justify-between" style="margin-top:12px;">
            ${job.mode === 'live' && job.revision ? '<span></span>' : '<button class="btn btn-danger btn-sm" id="edited-cancel">Cancel edit</button>'}
            <button class="btn btn-secondary btn-sm" id="edited-close">Close</button>
          </div>
        </div>`;
      container.querySelector('#edited-close').addEventListener('click', closeModal);
      container.querySelector('#edited-cancel')?.addEventListener('click', async () => {
        if (!confirm(job.mode === 'live' ? 'Cancel this edit? Credits are refunded only if editing has not started yet.' : 'Cancel this edit and delete the uploaded footage from this device?')) return;
        await discardEditJob(reel);
        showToast('Edit cancelled.', 'info');
        closeModal();
        refresh();
      });
      return;
    }

    const file = await getMediaFile(job.output_media_key);
    const caption = buildCaption(reel);
    const isPosted = reel.status === 'posted';
    const videoUrl = file ? URL.createObjectURL(file) : '';
    const b = job.brief || {};
    const label = (group, value) => (EDIT_STYLE_OPTIONS[group].find(([v]) => v === value) || [, value])[1];

    container.innerHTML = `
      <div class="edit-request">
        ${file
          ? `<video class="edited-video" src="${videoUrl}" controls playsinline preload="metadata"></video>`
          : '<div class="edit-missing">The edited video is stored on the device it was uploaded from.</div>'}
        <div class="edit-request-reel">
          <span class="action-card-badge ${isPosted ? 'badge-green' : 'badge-purple'}">${isPosted ? '✓ Posted' : '✨ Edited'}</span>
          <strong>${escapeHtml(reel.title)}</strong>
          <span class="edit-request-meta">Scheduled ${formatDate(reel.scheduled_date)}</span>
        </div>
        <details class="edit-brief-summary">
          <summary>Style brief used</summary>
          <ul>
            <li>${escapeHtml(label('pace', b.pace))}</li>
            <li>${escapeHtml(label('captions', b.captions))}</li>
            <li>${escapeHtml(label('music', b.music))}</li>
            ${(b.extras || []).map((x) => `<li>${escapeHtml(label('extras', x))}</li>`).join('')}
            ${b.notes ? `<li>Notes: ${escapeHtml(b.notes)}</li>` : ''}
          </ul>
          ${job.mode === 'live' ? '' : '<p class="edit-mock-note">🧪 Test mode: this is your first uploaded clip, unedited.</p>'}
        </details>
        ${job.error ? `<p class="edit-error">${escapeHtml(job.error)}</p>` : ''}
        ${caption ? `<label class="form-label" for="edited-caption">Caption (copied when you share)</label><textarea id="edited-caption" class="form-textarea" rows="4">${escapeHtml(caption)}</textarea>` : ''}
        ${job.mode === 'live' && !isPosted ? `
          <details class="edit-revise" id="edited-revise-box">
            <summary>Request changes ${(job.revision || 0) < FREE_REVISIONS ? '(free)' : `(${CREDIT_MENU.revision} credit)`}</summary>
            ${Date.now() - new Date(job.submitted_at).getTime() > 28 * 86400000 ? '<p class="edit-error">Your raw footage is deleted 30 days after upload, so changes may no longer be possible.</p>' : ''}
            <textarea id="edited-revise-notes" class="form-textarea" rows="3" placeholder="e.g. Captions bigger, cut the second sentence, keep my opening smile"></textarea>
            <div class="flex justify-end" style="margin-top:8px;"><button class="btn btn-secondary btn-sm" id="edited-revise-send">Send changes</button></div>
          </details>` : ''}
        <div class="edited-actions">
          ${file ? '<button class="btn btn-secondary btn-sm" id="edited-download">Download</button>' : ''}
          ${!isPosted ? '<button class="btn btn-secondary btn-sm" id="edited-mark-posted">Mark as Posted</button>' : ''}
          ${file ? '<button class="btn btn-primary" id="edited-share">📲 Share to Instagram</button>' : ''}
        </div>
      </div>`;

    const cleanup = () => { if (videoUrl) URL.revokeObjectURL(videoUrl); };
    const finishPosted = async () => {
      await markEditedReelShared(reel.id);
      showToast('Marked as posted.', 'success');
      cleanup();
      closeModal();
      refresh();
    };

    container.querySelector('#edited-download')?.addEventListener('click', () => downloadFile(file));
    container.querySelector('#edited-revise-send')?.addEventListener('click', async (event) => {
      const notes = container.querySelector('#edited-revise-notes').value.trim();
      if (!notes) { showToast('Say what should change.', 'error'); return; }
      event.currentTarget.disabled = true;
      try {
        await requestRevision(reel.id, notes);
        showToast('Changes sent. You\'ll get the new edit when it\'s ready.', 'success');
        cleanup();
        closeModal();
        refresh();
      } catch (error) {
        showToast(error.message, 'error');
        event.currentTarget.disabled = false;
      }
    });
    container.querySelector('#edited-mark-posted')?.addEventListener('click', finishPosted);
    container.querySelector('#edited-share')?.addEventListener('click', async () => {
      // Keep any caption edits for this share.
      const editedCaption = container.querySelector('#edited-caption')?.value ?? null;
      try {
        const result = await shareToInstagram(reel, file, editedCaption);
        if (result === 'cancelled') return;
        if (result === 'fallback') showToast('Video downloaded and caption copied. Upload it as a Reel on Instagram.', 'info', 6000);
        if (!isPosted && confirm('Did the reel go live on Instagram? Select OK to mark it posted.')) await finishPosted();
      } catch (error) {
        showToast(error.message || 'Sharing failed.', 'error');
      }
    });
  }
};
