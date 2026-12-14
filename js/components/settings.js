/** Doctor profile, workflow settings, data controls, and gated developer tools. */

import { db } from '../db.js';
import { recalculateFutureSchedule, mirrorFutureTrialReels, getDailyCap } from '../scheduler.js';
import { populateSampleDoctorWorkspace } from '../sampleData.js';
import { showToast, escapeHtml, getTimeShiftDays, setTimeShiftDays, getDevToolsEnabled, setDevToolsEnabled, getSystemDate, formatDateForInput, uuidv4 } from '../utils.js';
import { getDefaultWritingInstructions } from '../prompt.js';
import { getWebDavSettings } from '../webdav.js';
import { isClaudeLinkEnabled, setClaudeLinkEnabled } from '../claudeBridge.js';
import { getMockDelaySeconds, setMockDelaySeconds, finishAllEditsNow, clearAllEditJobs, generateTestClip, downloadFile, getEditJobsSummary, getServiceConfig, setServiceConfig, getAccountInfo } from '../editService.js';

const DEV_ACCESS_KEYS = new Set(['kg-01', 'sm-01', 'tj-01', 'clinic-growth']);

function cardHead(icon, title, description) {
  return `<div class="settings-card-head"><div class="settings-card-icon" aria-hidden="true">${icon}</div><div><h3 class="settings-card-title">${title}</h3><p class="settings-card-description">${description}</p></div></div>`;
}

export const SettingsView = {
  async render(container, navigateTo, openModal) {
    const profile = await db.getProfile();
    const timeShift = getTimeShiftDays();
    const devToolsEnabled = getDevToolsEnabled();
    const writingInstructions = profile.writingInstructions || getDefaultWritingInstructions();
    const webdav = getWebDavSettings();
    const webdavConfig = webdav;
    const isWebDavConfigured = Boolean(webdav.url && webdav.username && webdav.password);
    const webdavMeta = webdav;
    const editSummary = devToolsEnabled ? await getEditJobsSummary() : null;
    const mockDelay = getMockDelaySeconds();
    const serviceConfig = getServiceConfig();

    container.innerHTML = `
      <div class="settings-shell">
        <header class="settings-hero">
          <p class="settings-eyebrow">Workspace preferences</p>
          <h2 class="settings-title">Settings that stay out of your way</h2>
          <p class="settings-subtitle">Set up your voice, scheduling rules, workflow, and backups in one organized workspace.</p>
        </header>

        <div class="settings-grid">
          <form id="form-doctor-profile" class="card settings-card settings-card-wide">
            ${cardHead('🧑‍⚕️', 'Doctor profile & voice', 'These choices are applied to every new content prompt.')}
            <div class="settings-form-grid">
              <div class="form-group"><label class="form-label" for="prof-name">Doctor name *</label><input type="text" id="prof-name" class="form-input" value="${escapeHtml(profile.name || '')}" required></div>
              <div class="form-group"><label class="form-label" for="prof-specialty">Medical specialty *</label><input type="text" id="prof-specialty" class="form-input" value="${escapeHtml(profile.specialty || '')}" required></div>
              <div class="form-group"><label class="form-label" for="prof-audience">Target audience</label><select id="prof-audience" class="form-select"><option value="Patients" ${profile.audience === 'Patients' ? 'selected' : ''}>Patients</option><option value="Doctors" ${profile.audience === 'Doctors' ? 'selected' : ''}>Doctors</option><option value="Both" ${profile.audience === 'Both' ? 'selected' : ''}>Both</option></select></div>
              <div class="form-group"><label class="form-label" for="prof-lang">Primary language / dialect</label><select id="prof-lang" class="form-select"><option value="English" ${profile.language === 'English' ? 'selected' : ''}>English</option><option value="Hinglish" ${profile.language === 'Hinglish' ? 'selected' : ''}>Hinglish</option><option value="Hindi" ${profile.language === 'Hindi' ? 'selected' : ''}>Hindi</option><option value="Marathi" ${profile.language === 'Marathi' ? 'selected' : ''}>Marathi</option><option value="Telugu" ${profile.language === 'Telugu' ? 'selected' : ''}>Telugu</option><option value="Kannada" ${profile.language === 'Kannada' ? 'selected' : ''}>Kannada</option><option value="Punjabi" ${profile.language === 'Punjabi' ? 'selected' : ''}>Punjabi</option></select></div>
              <div class="form-group"><label class="form-label" for="prof-tone">Preferred tone</label><select id="prof-tone" class="form-select"><option value="Conversational & Empathetic" ${profile.tone === 'Conversational & Empathetic' ? 'selected' : ''}>Conversational & empathetic</option><option value="Authoritative & Evidence-Based" ${profile.tone === 'Authoritative & Evidence-Based' ? 'selected' : ''}>Authoritative & evidence-based</option><option value="Friendly & Approachable" ${profile.tone === 'Friendly & Approachable' ? 'selected' : ''}>Friendly & approachable</option></select></div>
              <div class="form-group"><label class="form-label" for="prof-top-scripts">Include context from best performing scripts</label><select id="prof-top-scripts" class="form-select"><option value="none" ${!profile.topScriptsContext || profile.topScriptsContext === 'none' ? 'selected' : ''}>None - Don't include examples</option><option value="3" ${profile.topScriptsContext === '3' ? 'selected' : ''}>Top 3 performing scripts</option><option value="5" ${profile.topScriptsContext === '5' ? 'selected' : ''}>Top 5 performing scripts</option><option value="10" ${profile.topScriptsContext === '10' ? 'selected' : ''}>Top 10 performing scripts</option></select><p class="settings-helper" style="margin-top:3px;">AI will use your best scripts as style references when generating new prompts (requires logged feedback).</p></div>
              <div class="form-group full-width"><label class="form-label" for="prof-clinic">Clinic / hospital name <span class="form-sublabel">optional</span></label><input type="text" id="prof-clinic" class="form-input" value="${escapeHtml(profile.clinicName || '')}" placeholder="e.g. Heart & Vascular Institute"></div>
            </div><div class="settings-card-actions"><button type="submit" class="btn btn-primary">Save profile</button></div>
          </form>

          <section class="card settings-card settings-card-wide">
            ${cardHead('✦', 'AI writing instructions', 'Shape the creative direction without risking the JSON output.')}
            <div class="prompt-safe-guide"><strong>Only these writing instructions are editable.</strong><p>Your doctor details, selected language and length, CTA, and JSON output contract stay protected so imported scripts remain reliable.</p></div>
            <label class="form-label" for="setting-writing-instructions">Writing instructions</label><p class="settings-helper" style="margin-bottom:8px;">Adjust the creative brief, hook style, storytelling, and clinical-depth guidance. The output structure is locked.</p>
            <textarea id="setting-writing-instructions" class="form-textarea prompt-preview" rows="22">${escapeHtml(writingInstructions)}</textarea>
            <div class="settings-card-actions"><button class="btn btn-primary btn-sm" id="btn-save-writing-instructions">Save writing instructions</button><button class="btn btn-secondary btn-sm" id="btn-restore-writing-instructions">Restore default instructions</button></div>
          </section>

          <section class="card settings-card">
            ${cardHead('🗓️', 'Auto-schedule', 'New scripts reshuffle automatically. Pinned, filmed, posted, and main reels stay exactly where they are.')}
            <div class="form-group"><label class="form-label" for="setting-posting-days">Schedule on</label><select id="setting-posting-days" class="form-select"><option value="daily" ${!profile.postingDays || profile.postingDays.includes('Daily') ? 'selected' : ''}>Every calendar day</option><option value="weekdays" ${profile.postingDays?.join(',') === 'Mon,Tue,Wed,Thu,Fri' ? 'selected' : ''}>Weekdays only</option><option value="mwf" ${profile.postingDays?.join(',') === 'Mon,Wed,Fri' ? 'selected' : ''}>Monday, Wednesday & Friday</option></select></div>
            <div class="form-group"><label class="form-label" for="setting-max-main">Main reels per day</label><select id="setting-max-main" class="form-select"><option value="1" ${getDailyCap(profile, 'main') === 1 ? 'selected' : ''}>1 reel</option><option value="2" ${getDailyCap(profile, 'main') === 2 ? 'selected' : ''}>2 reels</option><option value="3" ${getDailyCap(profile, 'main') === 3 ? 'selected' : ''}>3 reels</option></select></div><div class="form-group"><label class="form-label" for="setting-max-trial">Trial reels per day</label><select id="setting-max-trial" class="form-select"><option value="1" ${getDailyCap(profile, 'trial') === 1 ? 'selected' : ''}>1 reel</option><option value="2" ${getDailyCap(profile, 'trial') === 2 ? 'selected' : ''}>2 reels</option><option value="3" ${getDailyCap(profile, 'trial') === 3 ? 'selected' : ''}>3 reels</option></select><p class="settings-helper">Main and trial reels each have their own daily limit. New reels take the next free day; each week gets one per day first, and a second or third is used only when the week is full. A date you pick yourself is always allowed, even past these limits.</p></div><div class="settings-card-actions"><button class="btn btn-secondary btn-sm" id="btn-resprinkle-now">Tidy unpinned reels</button><button class="btn btn-primary btn-sm" id="btn-save-sprinkle-settings">Save</button></div>
          </section>

          <section class="card settings-card">
            ${cardHead('🎬', 'Workflow', 'Keep only the steps that match how you work.')}
            <div class="settings-choice"><input type="checkbox" id="setting-enable-filming" ${profile.enableFilmingWorkflow ? 'checked' : ''}><div><label for="setting-enable-filming">Enable filming status workflow</label><p>Show filming queues and “Mark filmed” actions before posting.</p></div></div>
            <div class="settings-choice" style="margin-top:16px;"><input type="checkbox" id="setting-enable-trial-reels" ${profile.enableTrialReelWorkflow !== false ? 'checked' : ''}><div><label for="setting-enable-trial-reels">Enable trial reels and performance evaluation</label><p>Test accepted scripts as trial reels, then request a 3-day performance check and main-reel decision. Turn this off for a simpler publishing workflow.</p></div></div>
            <div class="settings-choice" style="margin-top:16px;"><input type="checkbox" id="setting-enable-mirrored-trials" ${profile.enableMirroredTrialWorkflow === true ? 'checked' : ''}><div><label for="setting-enable-mirrored-trials">Create mirrored trial reels</label><p>Also schedule an editable second version of each trial. Versions are sprinkled apart so one script can become a trial, mirrored trial, and (if it wins) a main reel.</p></div></div>
            <div class="form-group" style="margin-top:16px; margin-bottom:0;"><label class="form-label" for="setting-missed-post-mode">When a post is missed</label><select id="setting-missed-post-mode" class="form-select"><option value="manual" ${(profile.missedPostRescheduleMode || 'manual') === 'manual' ? 'selected' : ''}>Ask me first</option><option value="auto" ${profile.missedPostRescheduleMode === 'auto' ? 'selected' : ''}>Automatically reschedule</option></select><p class="settings-helper">Automatic mode moves only missed posts and leaves filmed reels in place.</p></div><div class="settings-card-actions"><button class="btn btn-secondary btn-sm" id="btn-replay-tutorial">Replay guided tutorial</button><button class="btn btn-secondary btn-sm" id="btn-show-install-guide">Add to home screen</button></div>
          </section>

          <!-- WebDAV Cloud Sync Card -->
          <section class="card settings-card settings-card-wide" id="section-webdav-sync">
            ${cardHead('☁️', 'Cloud Sync (WebDAV)', 'Sync your workspace across devices with your own cloud or self-hosted server (Nextcloud, ownCloud, NAS, Caddy/Nginx).')}
            
            <div class="webdav-status-bar ${isWebDavConfigured ? 'status-connected' : 'status-disconnected'}">
              <div class="status-badge-dot"></div>
              <div class="status-badge-text">
                <strong>${isWebDavConfigured ? (webdavConfig.autoSync ? 'Auto-Sync Active' : 'Connected (Manual Sync)') : 'Local-First (Offline)'}</strong>
                <span>${webdavMeta?.lastSync ? `Last synced: ${new Date(webdavMeta.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${webdavMeta.lastSyncAction === 'push' ? 'Uploaded' : 'Downloaded'})` : 'Your workspace stays private in local browser storage until configured.'}</span>
              </div>
            </div>

            <form id="form-webdav-config" style="margin-top:16px;">
              <div class="settings-form-grid">
                <div class="form-group full-width">
                  <label class="form-label" for="webdav-url">WebDAV Server Directory URL</label>
                  <input type="url" id="webdav-url" class="form-input" placeholder="https://app.koofr.net/dav/Koofr/ContentMate/" value="${escapeHtml(webdavConfig.url || '')}">
                  <p class="settings-helper">URL of your WebDAV folder (the folder must already exist). Use the same server, username and app password that work in LeadMate.</p>
                </div>
                <div class="form-group">
                  <label class="form-label" for="webdav-user">Username</label>
                  <input type="text" id="webdav-user" class="form-input" autocomplete="username" value="${escapeHtml(webdavConfig.username || '')}">
                </div>
                <div class="form-group">
                  <label class="form-label" for="webdav-pass">App Password / Token</label>
                  <input type="password" id="webdav-pass" class="form-input" autocomplete="current-password" placeholder="${webdavConfig.password ? '••••••••' : 'App password or token'}" value="${escapeHtml(webdavConfig.password || '')}">
                </div>
                <div class="form-group">
                  <label class="form-label" for="webdav-filename">Remote Sync File Name</label>
                  <input type="text" id="webdav-filename" class="form-input" value="${escapeHtml(webdavConfig.remoteFile || 'contentmate-backup.json')}">
                </div>
                <div class="form-group">
                  <div class="settings-choice" style="margin-top:22px;">
                    <input type="checkbox" id="webdav-autosync" ${webdavConfig.autoSync ? 'checked' : ''}>
                    <div>
                      <label for="webdav-autosync">Enable Background Auto-Sync</label>
                      <p>Syncs on startup and debounces cloud updates after local edits.</p>
                    </div>
                  </div>
                </div>
              </div>

              <div class="settings-card-actions">
                <button type="submit" class="btn btn-primary btn-sm" id="btn-save-webdav">Save Cloud Settings</button>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-test-webdav">Test Connection</button>
                ${isWebDavConfigured ? `
                  <button type="button" class="btn btn-primary btn-sm" id="btn-sync-now" style="background:var(--accent-blue);">⚡ Sync Now</button>
                  <button type="button" class="btn btn-secondary btn-sm" id="btn-push-webdav" title="Upload local state to WebDAV">Push to Cloud</button>
                  <button type="button" class="btn btn-secondary btn-sm" id="btn-pull-webdav" title="Download latest state from WebDAV">Pull from Cloud</button>
                  <button type="button" class="btn btn-danger btn-sm" id="btn-disconnect-webdav">Disconnect</button>
                ` : ''}
              </div>
            </form>

            <details class="webdav-help-details" style="margin-top:14px;">
              <summary style="font-size:12.5px; color:var(--text-secondary); cursor:pointer; font-weight:500;">💡 Self-hosting & CORS setup guide</summary>
              <div style="font-size:12px; color:var(--text-secondary); line-height:1.5; margin-top:8px; padding:10px 12px; background:var(--bg-subtle); border-radius:var(--radius-sm);">
                <p style="margin:0 0 6px;"><strong>Nextcloud / ownCloud:</strong> Go to <em>Settings → Security → Devices & client passwords</em> to generate a dedicated App Password.</p>
                <p style="margin:0 0 6px;"><strong>Self-hosted Nginx / Caddy:</strong> Ensure CORS headers (<code>Access-Control-Allow-Origin: *</code>, <code>Access-Control-Allow-Methods: PROPFIND, GET, PUT, HEAD, OPTIONS, MKCOL, DELETE</code>, <code>Access-Control-Allow-Headers: Authorization, Content-Type, Depth</code>) are configured, or host ContentMate behind the same reverse proxy.</p>
                <p style="margin:0;"><strong>Offline Safety:</strong> All data is stored in browser IndexedDB first. WebDAV operates non-destructively.</p>
              </div>
            </details>
          </section>

          <section class="card settings-card">${cardHead('↥', 'Backup & restore', 'Your workspace stays in this browser. Save a JSON backup before changing devices or resetting data.')}<div class="settings-card-actions"><button class="btn btn-secondary btn-sm" id="btn-export-json">Export backup</button><button class="btn btn-secondary btn-sm" id="btn-import-json-trigger">Restore backup</button><input type="file" id="input-file-backup" accept=".json,application/json" class="hidden"></div></section>

          <section class="card settings-card settings-support-card">
            ${cardHead('📞', 'Call/Text the Founder', 'Need to shout at the person who made this stupid app? Or want to thank them for helping you script your reels? I\'m all ears, any feature request feedback is welcome.')}
            <p class="settings-helper" style="margin-top:12px;">Call, text, or WhatsApp me:</p>
            <a href="https://wa.me/852183292" target="_blank" rel="noopener noreferrer" class="support-contact-btn" id="btn-support-whatsapp" aria-label="WhatsApp founder at 852183292">
              <span class="support-contact-icon">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M20.52 3.48A11.93 11.93 0 0 0 12 0C5.37 0 0 5.37 0 12c0 2.11.55 4.17 1.6 5.98L0 24l6.18-1.62A11.94 11.94 0 0 0 12 24c6.63 0 12-5.37 12-12 0-3.21-1.25-6.22-3.48-8.52zM12 21.94a9.9 9.9 0 0 1-5.04-1.38l-.36-.21-3.67.96.98-3.57-.24-.37A9.9 9.9 0 0 1 2.06 12C2.06 6.49 6.49 2.06 12 2.06c2.67 0 5.18 1.04 7.07 2.93A9.94 9.94 0 0 1 21.94 12c0 5.51-4.43 9.94-9.94 9.94zm5.44-7.44c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07a8.17 8.17 0 0 1-2.4-1.48 9.01 9.01 0 0 1-1.66-2.07c-.17-.3-.02-.46.13-.6.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.6-.91-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.01-1.04 2.47s1.07 2.87 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.31 1.27.49 1.7.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.69.25-1.28.17-1.41-.07-.12-.27-.19-.57-.34z" fill="currentColor"/>
                </svg>
              </span>
              <div class="support-contact-info">
                <span class="support-contact-number">852 183 292</span>
                <span class="support-contact-hint">Open in WhatsApp</span>
              </div>
            </a>
          </section>

          <section class="card settings-card">
            ${cardHead('🌿', 'Content Mate Lite', 'Too much going on? Lite keeps just the essentials.')}
            <p class="settings-helper">Lite is a calmer version: pick patient questions, answer them in your words, and your posts get scripted and scheduled. Same data, nothing is lost, and you can come back to Pro anytime.</p>
            <div class="settings-card-actions"><button class="btn btn-secondary btn-sm" id="btn-switch-lite">Switch to Lite</button></div>
          </section>

          <section class="card settings-card developer-card">
            ${cardHead('⌘', 'Developer options', 'Testing tools are hidden by default so the regular workspace stays clean.')}
            <div class="settings-choice"><input type="checkbox" id="setting-dev-tools" ${devToolsEnabled ? 'checked' : ''}><div><label for="setting-dev-tools">Enable developer options for this session</label><p>Includes 3-day time travel and the Cardiology demo workspace.</p></div></div>
            ${!devToolsEnabled ? `<form class="dev-access-panel hidden" id="dev-access-form"><label class="form-label" for="dev-access-key">Developer access key</label><input id="dev-access-key" type="password" class="form-input" autocomplete="off" autocapitalize="none" spellcheck="false"><div class="settings-card-actions"><button class="btn btn-primary btn-sm" type="submit">Unlock developer options</button></div></form>` : `<div class="dev-tools-panel"><h4>Developer tools are active</h4><p>These testing controls are available only for this browser session.</p><div class="settings-card-actions"><button class="btn btn-accent btn-sm" id="btn-test-time-travel">⏩ Add 3 days</button>${timeShift !== 0 ? '<button class="btn btn-secondary btn-sm" id="btn-reset-time-travel">Reset to today</button>' : ''}<button class="btn btn-secondary btn-sm" id="btn-load-demo-settings">Load Cardiology demo</button></div><p style="margin-top:10px; margin-bottom:0; color:${timeShift ? 'var(--accent-purple)' : 'var(--text-tertiary)'};">${timeShift ? `Time shift active: +${timeShift} days` : 'System date: actual today'}</p></div>`}
          </section>

          ${devToolsEnabled ? `
          <section class="card settings-card settings-card-wide" id="section-edit-service">
            ${cardHead('✂️', 'Edit service <span class="action-card-badge badge-purple" style="margin-left:6px;">Beta · test mode</span>', 'After you mark a reel filmed, upload the raw takes and a style brief. The edited reel comes back as a post task with a Share to Instagram button.')}
            <div class="settings-choice"><input type="checkbox" id="setting-enable-edit-service" ${profile.enableEditService ? 'checked' : ''}><div><label for="setting-enable-edit-service">Enable edit service</label><p>${profile.enableFilmingWorkflow ? 'Mark Filmed will ask for raw footage.' : '<strong>Needs the filming status workflow</strong> (Workflow card) — it is turned on with this.'}</p></div></div>
            <div class="settings-form-grid" style="margin-top:14px;">
              <div class="form-group"><label class="form-label" for="setting-edit-mode">Editor</label><select id="setting-edit-mode" class="form-select"><option value="mock" ${serviceConfig.mode === 'mock' ? 'selected' : ''}>Test mode (returns your clip unchanged)</option><option value="live" ${serviceConfig.mode === 'live' ? 'selected' : ''}>Live (edited by Claude on the editing PC)</option></select></div>
              <div class="form-group"><label class="form-label" for="setting-edit-key">Edit service key</label><input type="password" id="setting-edit-key" class="form-input" autocomplete="off" spellcheck="false" placeholder="cmk_…" value="${escapeHtml(serviceConfig.key)}"></div>
            </div>
            <p class="settings-helper" id="edit-service-status">${serviceConfig.mode === 'live' ? (serviceConfig.key ? 'Checking credits…' : 'Live mode needs a key: create one with edit-worker/admin.mjs.') : 'Test mode: nothing leaves this device.'}</p>
            <div class="settings-card-actions"><button class="btn btn-primary btn-sm" id="btn-save-edit-service">Save editor settings</button></div>
            <div class="dev-tools-panel" style="margin-top:14px;">
              <h4>Test controls (mock editor)</h4>
              <p>No editing happens yet: after the delay, the &ldquo;edited&rdquo; reel is your first uploaded clip, unchanged. Videos stay on this device only.</p>
              <div class="form-group" style="margin-top:10px; max-width:320px;"><label class="form-label" for="setting-edit-mock-delay">Mock edit time</label><select id="setting-edit-mock-delay" class="form-select">${[[0, 'Instant'], [15, '15 seconds'], [60, '1 minute'], [300, '5 minutes']].map(([v, l]) => `<option value="${v}" ${mockDelay === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
              <p style="margin:6px 0 0;">${editSummary.editing.length} editing · ${editSummary.ready.length} ready to post · ${editSummary.posted.length} posted</p>
              <div class="settings-card-actions">
                <button class="btn btn-accent btn-sm" id="btn-edit-test-today">▶ Run test on a new reel for today</button>
                <button class="btn btn-secondary btn-sm" id="btn-edit-test-clip">Download a test clip</button>
                <button class="btn btn-secondary btn-sm" id="btn-edit-finish-now" ${editSummary.editing.length ? '' : 'disabled'}>Finish all edits now</button>
                <button class="btn btn-danger btn-sm" id="btn-edit-clear">Clear edit jobs & videos</button>
              </div>
            </div>
          </section>` : ''}
          <section class="card settings-card settings-card-wide settings-danger">${cardHead('⚠️', 'Reset workspace', 'Permanently delete insights, notes, scripts, and scheduled reels from this browser.')}<div class="settings-card-actions"><button class="btn btn-danger" id="btn-reset-all-data">Delete all data & reset workspace</button></div></section>
        </div>
      </div>`;

    const saveProfile = async (changes, message) => { Object.assign(profile, changes); await db.saveProfile(profile); if (message) showToast(message, 'success'); };

    document.getElementById('form-doctor-profile')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await saveProfile({ name: document.getElementById('prof-name').value.trim(), specialty: document.getElementById('prof-specialty').value.trim(), audience: document.getElementById('prof-audience').value, language: document.getElementById('prof-lang').value, tone: document.getElementById('prof-tone').value, topScriptsContext: document.getElementById('prof-top-scripts').value, clinicName: document.getElementById('prof-clinic').value.trim(), onboarded: true }, 'Doctor profile saved.');
      const sideName = document.getElementById('sidebar-dr-name'); if (sideName) sideName.textContent = profile.name || 'Doctor Workspace';
    });
    document.getElementById('btn-save-writing-instructions')?.addEventListener('click', async () => {
      const updatedInstructions = document.getElementById('setting-writing-instructions').value.trim();
      if (!updatedInstructions) { showToast('Writing instructions cannot be empty.', 'error'); return; }
      await saveProfile({ writingInstructions: updatedInstructions }, 'Writing instructions saved.');
    });
    document.getElementById('btn-restore-writing-instructions')?.addEventListener('click', async () => {
      if (!confirm('Restore the default writing instructions? Your saved edits will be replaced.')) return;
      delete profile.writingInstructions;
      await db.saveProfile(profile);
      document.getElementById('setting-writing-instructions').value = getDefaultWritingInstructions();
      showToast('Default writing instructions restored.', 'success');
    });

    const saveSchedule = async (andRespace = false) => { const postingDayOptions = { daily: ['Daily'], weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], mwf: ['Mon', 'Wed', 'Fri'] }; await saveProfile({ postingDays: postingDayOptions[document.getElementById('setting-posting-days').value], maxMainPerDay: Number(document.getElementById('setting-max-main').value), maxTrialPerDay: Number(document.getElementById('setting-max-trial').value), schedulerVersion: 2 }); const result = await recalculateFutureSchedule(); showToast(andRespace ? `Tidied ${result.updatedCount} unpinned reels.` : 'Schedule settings saved and unpinned reels re-spaced.', 'success'); };
    document.getElementById('btn-save-sprinkle-settings')?.addEventListener('click', () => saveSchedule(false));
    document.getElementById('btn-resprinkle-now')?.addEventListener('click', () => saveSchedule(true));
    document.getElementById('setting-enable-filming')?.addEventListener('change', (event) => saveProfile({ enableFilmingWorkflow: event.target.checked }, event.target.checked ? 'Filming workflow enabled.' : 'Filming workflow disabled.'));
    document.getElementById('setting-enable-trial-reels')?.addEventListener('change', (event) => saveProfile({ enableTrialReelWorkflow: event.target.checked }, event.target.checked ? 'Trial reels and performance evaluation enabled.' : 'Simple publishing workflow enabled.'));
    document.getElementById('setting-enable-mirrored-trials')?.addEventListener('change', async (event) => {
      const enabled = event.target.checked;
      if (!enabled) {
        const mirrored = (await db.getScheduledReels()).filter((reel) => reel.is_mirrored_trial && reel.status === 'scheduled');
        if (mirrored.length && confirm(`Remove ${mirrored.length} scheduled mirrored trial${mirrored.length === 1 ? '' : 's'} as well?`)) {
          for (const reel of mirrored) await db.deleteScheduledReel(reel.id);
        }
        await saveProfile({ enableMirroredTrialWorkflow: false }, 'Mirrored trials disabled.');
        return;
      }

      await saveProfile({ enableMirroredTrialWorkflow: true }, 'Mirrored trials enabled.');
      if (confirm('Also create mirrored versions of all eligible future trial reels?')) {
        const created = await mirrorFutureTrialReels();
        showToast(created ? `Created ${created} mirrored future trial${created === 1 ? '' : 's'}.` : 'No eligible future trial reels to mirror.', 'success');
      }
    });
    document.getElementById('setting-missed-post-mode')?.addEventListener('change', (event) => saveProfile({ missedPostRescheduleMode: event.target.value }, 'Missed-post preference saved.'));
    document.getElementById('btn-switch-lite')?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('contentmate-set-mode', { detail: { mode: 'lite' } })));
    document.getElementById('btn-replay-tutorial')?.addEventListener('click', () => window.dispatchEvent(new Event('contentmate-replay-tutorial')));
    document.getElementById('btn-show-install-guide')?.addEventListener('click', () => window.dispatchEvent(new Event('contentmate-show-install-prompt')));

    // WebDAV Form & Action Listeners
    const getWebDavFormValues = () => ({
      url: document.getElementById('webdav-url')?.value.trim() || '',
      username: document.getElementById('webdav-user')?.value.trim() || '',
      password: document.getElementById('webdav-pass')?.value || '',
      remoteFile: document.getElementById('webdav-filename')?.value.trim() || 'contentmate-backup.json',
      autoSync: Boolean(document.getElementById('webdav-autosync')?.checked)
    });

    document.getElementById('form-webdav-config')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const config = getWebDavFormValues();
      if (!config.url) {
        showToast('Please enter a WebDAV server URL.', 'error');
        return;
      }
      WebDAVClient.saveConfig(config);
      showToast('WebDAV settings saved.', 'success');
      this.render(container, navigateTo, openModal);
    });

    document.getElementById('btn-test-webdav')?.addEventListener('click', async () => {
      const config = getWebDavFormValues();
      if (!config.url) {
        showToast('Please enter a WebDAV server URL first.', 'error');
        return;
      }
      const testBtn = document.getElementById('btn-test-webdav');
      if (testBtn) { testBtn.disabled = true; testBtn.textContent = 'Testing...'; }
      try {
        const result = await WebDAVClient.testConnection(config);
        showToast(result.message || 'Successfully connected to WebDAV server!', 'success');
      } catch (err) {
        showToast(`Connection test failed: ${err.message}`, 'error');
      } finally {
        if (testBtn) { testBtn.disabled = false; testBtn.textContent = 'Test Connection'; }
      }
    });

    document.getElementById('btn-sync-now')?.addEventListener('click', async () => {
      const syncBtn = document.getElementById('btn-sync-now');
      if (syncBtn) { syncBtn.disabled = true; syncBtn.textContent = 'Syncing...'; }
      try {
        const result = await WebDAVClient.syncNow();
        showToast(result.message || 'Sync completed successfully.', result.action === 'skipped' ? 'info' : 'success');
        this.render(container, navigateTo, openModal);
      } catch (err) {
        showToast(`Sync failed: ${err.message}`, 'error');
      } finally {
        if (syncBtn) { syncBtn.disabled = false; syncBtn.textContent = '⚡ Sync Now'; }
      }
    });

    document.getElementById('btn-push-webdav')?.addEventListener('click', async () => {
      if (!confirm('Push your local workspace to WebDAV cloud? This will overwrite the remote backup.')) return;
      const pushBtn = document.getElementById('btn-push-webdav');
      if (pushBtn) { pushBtn.disabled = true; pushBtn.textContent = 'Uploading...'; }
      try {
        const result = await WebDAVClient.pushToCloud();
        showToast(result.message, 'success');
        this.render(container, navigateTo, openModal);
      } catch (err) {
        showToast(`Push failed: ${err.message}`, 'error');
      } finally {
        if (pushBtn) { pushBtn.disabled = false; pushBtn.textContent = 'Push to Cloud'; }
      }
    });

    document.getElementById('btn-pull-webdav')?.addEventListener('click', async () => {
      if (!confirm('Pull workspace from WebDAV cloud? This will overwrite local changes with the cloud copy.')) return;
      const pullBtn = document.getElementById('btn-pull-webdav');
      if (pullBtn) { pullBtn.disabled = true; pullBtn.textContent = 'Downloading...'; }
      try {
        const result = await WebDAVClient.pullFromCloud();
        if (result.found) {
          showToast(result.message, 'success');
          this.render(container, navigateTo, openModal);
        } else {
          showToast(result.message, 'info');
        }
      } catch (err) {
        showToast(`Pull failed: ${err.message}`, 'error');
      } finally {
        if (pullBtn) { pullBtn.disabled = false; pullBtn.textContent = 'Pull from Cloud'; }
      }
    });

    document.getElementById('btn-disconnect-webdav')?.addEventListener('click', () => {
      if (confirm('Disconnect WebDAV sync? Your local data will remain intact in this browser.')) {
        WebDAVClient.clearConfig();
        showToast('WebDAV disconnected. App is now local-first only.', 'info');
        this.render(container, navigateTo, openModal);
      }
    });

    document.getElementById('setting-dev-tools')?.addEventListener('change', (event) => {
      if (event.target.checked && !getDevToolsEnabled()) { event.target.checked = false; document.getElementById('dev-access-form')?.classList.remove('hidden'); document.getElementById('dev-access-key')?.focus(); }
      else if (!event.target.checked) { setDevToolsEnabled(false); showToast('Developer options locked.', 'info'); this.render(container, navigateTo, openModal); }
    });
    document.getElementById('dev-access-form')?.addEventListener('submit', async (event) => {
      event.preventDefault(); const key = document.getElementById('dev-access-key').value.trim();
      // Hidden switch: LITE turns this workspace into Content Mate Lite (same data).
      // Hidden switch: CLAUDE toggles the local Claude link (MCP bridge) for this browser.
      if (key.toLowerCase() === 'claude') { const on = !isClaudeLinkEnabled(); setClaudeLinkEnabled(on); showToast(on ? 'Claude link on. Claude can now use Content Mate on this PC.' : 'Claude link off.', on ? 'success' : 'info'); document.getElementById('dev-access-key').value = ''; return; }
      if (key.toLowerCase() === 'lite') { showToast('Switching to Content Mate Lite…', 'success'); window.dispatchEvent(new CustomEvent('contentmate-set-mode', { detail: { mode: 'lite' } })); return; }
      if (!DEV_ACCESS_KEYS.has(key.toLowerCase())) { showToast('Incorrect access key.', 'error'); return; }
      setDevToolsEnabled(true);
      if (key.toLowerCase() === 'clinic-growth') { await populateSampleDoctorWorkspace(); showToast('Clinic growth insights loaded.', 'success'); navigateTo('dashboard'); return; }
      showToast('Developer options unlocked for this session.', 'success'); this.render(container, navigateTo, openModal);
    });
    document.getElementById('btn-test-time-travel')?.addEventListener('click', () => { setTimeShiftDays(getTimeShiftDays() + 3); showToast('System date advanced by 3 days.', 'success'); this.render(container, navigateTo, openModal); });
    document.getElementById('btn-reset-time-travel')?.addEventListener('click', () => { setTimeShiftDays(0); showToast('System date reset to today.', 'info'); this.render(container, navigateTo, openModal); });
    document.getElementById('btn-load-demo-settings')?.addEventListener('click', async () => { await populateSampleDoctorWorkspace(); showToast('Cardiology demo workspace loaded.', 'success'); navigateTo('dashboard'); });

    // Edit service (developer-gated beta)
    document.getElementById('setting-enable-edit-service')?.addEventListener('change', async (event) => {
      const enabled = event.target.checked;
      await saveProfile(enabled ? { enableEditService: true, enableFilmingWorkflow: true } : { enableEditService: false }, enabled ? 'Edit service enabled (test mode).' : 'Edit service disabled.');
      this.render(container, navigateTo, openModal);
    });
    document.getElementById('btn-save-edit-service')?.addEventListener('click', async () => {
      const mode = document.getElementById('setting-edit-mode').value;
      const key = document.getElementById('setting-edit-key').value.trim();
      setServiceConfig({ mode, key });
      if (mode === 'live' && key) {
        try { const info = await getAccountInfo(); showToast(`Connected as ${info.name}: ${info.credits} credits.`, 'success'); }
        catch (error) { showToast(`Saved, but the edit service said: ${error.message}`, 'error', 6000); }
      } else showToast(mode === 'live' ? 'Add your edit service key to use live mode.' : 'Test mode saved.', 'info');
      this.render(container, navigateTo, openModal);
    });
    if (devToolsEnabled && serviceConfig.mode === 'live' && serviceConfig.key) {
      getAccountInfo()
        .then((info) => { const el = document.getElementById('edit-service-status'); if (el) el.textContent = `Live · ${info.name} · ${info.credits} credits (1 credit = ₹100)`; })
        .catch((error) => { const el = document.getElementById('edit-service-status'); if (el) el.textContent = `Live mode, but the edit service is unreachable: ${error.message}`; });
    }
    document.getElementById('setting-edit-mock-delay')?.addEventListener('change', (event) => { setMockDelaySeconds(Number(event.target.value)); showToast('Mock edit time saved.', 'success'); });
    document.getElementById('btn-edit-test-today')?.addEventListener('click', async () => {
      if (!profile.enableEditService || !profile.enableFilmingWorkflow) await saveProfile({ enableEditService: true, enableFilmingWorkflow: true });
      const now = new Date().toISOString();
      const reel = {
        id: uuidv4(), script_id: null, insight_id: null, source: 'edit_service_test',
        title: `Edit service test ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        format: 'Custom Script', hook: 'This is a test hook for the edit service.', script: 'Test script body.', cta: 'Comment TEST for more.',
        estimated_duration: '', scheduled_date: formatDateForInput(getSystemDate()), status: 'filmed', is_filmed: true,
        is_locked: true, is_main_reel: false, created_at: now, updated_at: now
      };
      await db.saveScheduledReel(reel);
      await navigateTo('dashboard');
      openModal?.('editRequest', { reel });
    });
    document.getElementById('btn-edit-test-clip')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget; btn.disabled = true; btn.textContent = 'Recording…';
      try { downloadFile(await generateTestClip()); } catch (error) { showToast(error.message, 'error'); }
      finally { btn.disabled = false; btn.textContent = 'Download a test clip'; }
    });
    document.getElementById('btn-edit-finish-now')?.addEventListener('click', async () => { const count = await finishAllEditsNow(); showToast(`${count} edit${count === 1 ? '' : 's'} finished.`, 'success'); this.render(container, navigateTo, openModal); });
    document.getElementById('btn-edit-clear')?.addEventListener('click', async () => {
      if (!confirm('Remove every edit job and delete the stored videos from this device? Reels stay on the calendar.')) return;
      const count = await clearAllEditJobs();
      showToast(`Cleared ${count} edit job${count === 1 ? '' : 's'}.`, 'info');
      this.render(container, navigateTo, openModal);
    });

    document.getElementById('btn-export-json')?.addEventListener('click', async () => { const backup = await db.exportFullDatabase(); const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })); const link = document.createElement('a'); link.href = url; link.download = `doctor-content-os-backup-${new Date().toISOString().slice(0, 10)}.json`; link.click(); URL.revokeObjectURL(url); showToast('Backup JSON downloaded.', 'success'); });
    document.getElementById('btn-import-json-trigger')?.addEventListener('click', () => document.getElementById('input-file-backup')?.click());
    document.getElementById('input-file-backup')?.addEventListener('change', async (event) => { const file = event.target.files[0]; if (!file) return; try { await db.importFullDatabase(JSON.parse(await file.text())); showToast('Workspace restored from JSON.', 'success'); navigateTo('dashboard'); } catch (error) { showToast(`Restore failed: ${error.message}`, 'error'); } });
    document.getElementById('btn-reset-all-data')?.addEventListener('click', async () => { if (confirm('Delete all workspace data? This cannot be undone.')) { await db.resetAllData(); showToast('Workspace reset.', 'info'); window.location.reload(); } });
  }
};
