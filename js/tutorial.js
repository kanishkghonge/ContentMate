/** Guided first-use tour. It points at, and waits for, the real application controls. */

import { db } from './db.js';
import { showToast } from './utils.js';
import { queueInstallPrompt } from './installPrompt.js';

const FATIGUE_TITLE = 'Many people complain of fatigue but keep ignoring it. When should you actually see a doctor for fatigue?';
const FATIGUE_DETAILS = "Not every fatigue needs a doctor, but persistent or unexplained fatigue can sometimes point to problems like anemia, thyroid disease, poor sleep, or nutritional deficiencies. Explain when fatigue becomes concerning, what warning signs people should look out for, and when they should get evaluated. Mention simple things they can notice themselves, like pallor, while making it clear that self-checks don't replace a medical evaluation.";
const FATIGUE_RESPONSE = {
  version: 1,
  insight_title: FATIGUE_TITLE,
  scripts: [
    { format: 'Talking Head', title: 'When tiredness needs a doctor', hook: 'Feeling tired all the time is not always something to push through.', script: 'A busy week can make anyone tired. But fatigue that lasts, feels unexplained, or comes with breathlessness, weight change, fever, or looking unusually pale deserves a medical review. Conditions such as anemia, thyroid problems, poor sleep, and nutritional deficiencies can all play a part. Notice the pattern, but do not rely on self-checks alone.', cta: 'Save this for the next time fatigue feels different.', estimated_duration: '40s', confidence: 9.2 },
    { format: 'Myth vs Fact', title: 'Myth: fatigue is always normal', hook: 'Myth: if you can get through the day, fatigue is nothing to worry about.', script: 'Fact: ongoing fatigue can be your body asking for attention. Look for changes that persist despite rest, or fatigue alongside paleness, shortness of breath, dizziness, or changes in weight. A doctor can help work out what is behind it.', cta: 'Share this with someone who keeps saying they are just tired.', estimated_duration: '30s', confidence: 8.9 },
    { format: 'Patient Question', title: 'When should I see a doctor for fatigue?', hook: 'A question I hear often: when is tiredness more than just tiredness?', script: 'Start with how long it has been going on and whether it is changing your normal routine. If it is persistent, unexplained, or comes with warning signs, please get evaluated. The answer may be simple, but it is worth checking.', cta: 'Comment with a health question you want explained simply.', estimated_duration: '30s', confidence: 8.7 }
  ]
};

export class WorkflowTutorial {
  constructor(app) {
    this.app = app;
    this.step = 0;
    this.completed = false;
    this.handlers = [];
    // Overlay-wide listeners (resize/scroll) that survive step changes.
    this.persistentHandlers = [];
    // Steps 0–18 in next(); the wake-up screen before them is not counted.
    this.totalSteps = 19;
    this.exitMessage = 'Are you sure you want to exit the tutorial? You can restart it anytime from Settings.';
  }

  async start() {
    // Snapshot the workspace before any tutorial actions so every script
    // created during this session can be removed reliably, even if it becomes
    // orphaned or is linked differently by a future workflow change.
    const [initialScripts, initialInsights] = await Promise.all([db.getScripts(), db.getInsights()]);
    this.tutorialInitialScriptIds = new Set(initialScripts.map((script) => script.id));
    this.tutorialInitialInsightIds = new Set(initialInsights.map((insight) => insight.id));
    this.mount();
    this.showWakeup();
  }

  /** Builds the overlay (shade, highlight ring, movable card). */
  mount() {
    document.querySelector('.workflow-tutorial')?.remove();
    this.cleanup();
    this.step = 0;
    this.completed = false;
    this.root = document.createElement('div');
    this.root.className = 'workflow-tutorial';
    this.root.innerHTML = '<div class="workflow-tutorial-shade"></div><div class="workflow-tutorial-ring"></div><section class="workflow-tutorial-card tutorial-centered" role="dialog" aria-live="polite"></section>';
    document.body.appendChild(this.root);
    this.card = this.root.querySelector('.workflow-tutorial-card');
    this.makeCardMovable();
    
    // Add resize listener to reposition card
    this.resizeHandler = () => {
      const target = document.querySelector('.workflow-tutorial-target');
      if (target && target.isConnected && !this.card.classList.contains('tutorial-centered')) {
        const rect = target.getBoundingClientRect();
        this.positionCardAwayFromTarget(rect);
      }
    };
    this.listenPersistent(window, 'resize', this.resizeHandler);
    this.trackScroll();
  }

  /** Keeps the ring on the highlighted control when the page or a panel scrolls. */
  trackScroll() {
    let queued = false;
    this.listenPersistent(document, 'scroll', () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        const target = [...document.querySelectorAll('.workflow-tutorial-target')].find((node) => node.offsetParent !== null);
        const ring = this.root?.querySelector('.workflow-tutorial-ring');
        if (!target || !ring) return;
        const rect = target.getBoundingClientRect();
        ring.style.left = `${Math.max(6, rect.left - 7)}px`;
        ring.style.top = `${Math.max(6, rect.top - 7)}px`;
      });
    }, true);
  }

  cleanup() {
    [...this.handlers, ...this.persistentHandlers].forEach(([target, type, fn, options]) => target.removeEventListener(type, fn, options));
    this.handlers = [];
    this.persistentHandlers = [];
    this.targetObserver?.disconnect();
    this.targetObserver = null;
    document.querySelectorAll('.workflow-tutorial-target').forEach((node) => node.classList.remove('workflow-tutorial-target'));
    document.querySelectorAll('.workflow-tutorial-host').forEach((node) => node.classList.remove('workflow-tutorial-host'));
    this.root?.remove();
    this.root = null;
  }

  listen(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    this.handlers.push([target, type, fn, options]);
  }

  listenPersistent(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    this.persistentHandlers.push([target, type, fn, options]);
  }

  makeCardMovable() {
    let drag = null;
    this.card.addEventListener('pointerdown', (event) => {
      // Don't start dragging if clicking on a button
      if (event.target.closest('button')) return;
      const rect = this.card.getBoundingClientRect();
      drag = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      this.card.setPointerCapture(event.pointerId);
      this.card.classList.add('is-dragging');
      this.card.style.transition = 'none';
      event.preventDefault();
    });
    this.card.addEventListener('pointermove', (event) => {
      if (!drag) return;
      const maxX = window.innerWidth - this.card.offsetWidth - 8;
      const maxY = window.innerHeight - this.card.offsetHeight - 8;
      this.card.style.left = `${Math.max(8, Math.min(maxX, event.clientX - drag.x))}px`;
      this.card.style.top = `${Math.max(8, Math.min(maxY, event.clientY - drag.y))}px`;
      this.card.style.right = 'auto';
      this.card.style.bottom = 'auto';
    });
    const stopDragging = () => {
      drag = null;
      this.card.classList.remove('is-dragging');
      this.card.style.transition = 'none';
    };
    this.card.addEventListener('pointerup', stopDragging);
    this.card.addEventListener('pointercancel', stopDragging);
  }

  async finish(skipped = false) {
    const profile = await db.getProfile();
    const initialScriptIds = this.tutorialInitialScriptIds || new Set();
    const sessionScripts = (await db.getScripts()).filter((script) => !initialScriptIds.has(script.id));
    for (const script of sessionScripts) await db.deleteScript(script.id);
    // Remove tutorial-created practice insights and any associated reels.
    const initialInsightIds = this.tutorialInitialInsightIds || new Set();
    const tutorialInsights = (await db.getInsights()).filter((insight) => !initialInsightIds.has(insight.id) && insight.title === FATIGUE_TITLE);
    for (const insight of tutorialInsights) {
      const reels = (await db.getScheduledReels()).filter((reel) => reel.insight_id === insight.id);
      for (const reel of reels) await db.deleteScheduledReel(reel.id);
      await db.deleteInsight(insight.id);
    }
    // Saving the practice insight also copied it into the IdeaMate bank.
    const tutorialInsightIds = new Set(tutorialInsights.map((insight) => insight.id));
    if (tutorialInsightIds.size) {
      const ideas = JSON.parse(localStorage.getItem('ideaBank_ideas') || '[]');
      const kept = ideas.filter((idea) => !tutorialInsightIds.has(idea.externalId));
      if (kept.length !== ideas.length) localStorage.setItem('ideaBank_ideas', JSON.stringify(kept));
    }
    await db.saveProfile({ ...profile, tutorialSeen: true, tutorialSkipped: skipped, onboarded: true });
    this.completed = true;
    this.cleanup();
    // The page reloads below, so ask for the home-screen prompt on the next load.
    queueInstallPrompt();
    showToast(skipped ? 'Tutorial closed. You can replay it from Settings.' : 'You are ready to use Content Mate.', 'success');
    // Reload after cleanup so the workspace immediately reflects the scripts
    // removed from the tutorial session instead of showing stale cards.
    setTimeout(() => window.location.reload(), 150);
  }

  show({ eyebrow = 'Your first workflow', title, body, target, additionalTargets = [], primary, onPrimary, secondary, onSecondary, back = true, diagram = '', centered = false, showBlackScreen = true, counter = true }) {
    this.handlers.forEach(([node, type, fn, options]) => node.removeEventListener(type, fn, options));
    this.handlers = [];
    document.querySelectorAll('.workflow-tutorial-target').forEach((node) => node.classList.remove('workflow-tutorial-target'));
    document.querySelectorAll('.workflow-tutorial-host').forEach((node) => node.classList.remove('workflow-tutorial-host'));
    
    // Support multiple targets (for desktop + mobile highlighting)
    const allTargets = target ? [target, ...additionalTargets] : additionalTargets;
    let mainTargetNode = null;
    
    if (allTargets.length > 0) {
      this.root.classList.add('has-target');
      this.root.querySelector('.workflow-tutorial-ring')?.style.removeProperty('display');
      
      // Add highlight class to all targets
      allTargets.forEach(selector => {
        const nodes = document.querySelectorAll(selector);
        nodes.forEach(node => {
          if (node && node.isConnected) {
            node.classList.add('workflow-tutorial-target');
            node.closest('.flashcard')?.classList.add('workflow-tutorial-host');
            if (!mainTargetNode) mainTargetNode = node;
          }
        });
      });
      
      // Views re-render (e.g. the review card after import), replacing the
      // highlighted node. Re-apply the highlight to the replacement.
      this.watchTargets(allTargets);

      // Scroll to first visible target
      if (mainTargetNode) {
        // Measure the target after its final device-specific layout, rather than
        // while smooth scrolling is still moving it.
        mainTargetNode.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'center' });
        requestAnimationFrame(() => this.positionTarget(mainTargetNode));
      }
    } else {
      this.watchTargets([]);
      this.root.classList.remove('has-target');
      this.root.querySelector('.workflow-tutorial-ring')?.style.setProperty('display', 'none');
      // Set default position when no target
      if (!centered) {
        const bottomNavHeight = window.innerWidth < 860 ? 68 : 0;
        this.card.style.right = window.innerWidth < 640 ? '16px' : 'clamp(16px, 5vw, 64px)';
        this.card.style.bottom = window.innerWidth < 640 ? `${bottomNavHeight + 16}px` : '24px';
        this.card.style.left = 'auto';
        this.card.style.top = 'auto';
      }
    }
    
    // Handle centering
    this.card.classList.toggle('tutorial-centered', centered);
    
    // Reset positioning for centered cards
    if (centered) {
      this.card.style.left = '';
      this.card.style.right = '';
      this.card.style.top = '';
      this.card.style.bottom = '';
      this.card.style.transform = '';
    }
    
    // Show an instruction when there's a target but no primary button
    const showLookButton = allTargets.length > 0 && !primary;
    
    // Control black screen visibility
    const shade = this.root.querySelector('.workflow-tutorial-shade');
    if (shade) {
      if (showBlackScreen && !showLookButton && !primary?.includes('Use example') && !primary?.includes('Got it')) {
        shade.classList.add('active');
      } else {
        shade.classList.remove('active');
      }
    }
    
    this.card.innerHTML = `
      <div class="workflow-tutorial-top workflow-tutorial-grab">
        <span>${eyebrow}</span>
        <button class="btn btn-ghost btn-sm tutorial-exit-btn" type="button">Exit tutorial</button>
        <span>${counter ? `${Math.min(this.step + 1, this.totalSteps)} / ${this.totalSteps}` : ''}</span>
      </div>
      <h2>${title}</h2><p>${body}</p>${diagram}
      <div class="workflow-tutorial-actions">${back && this.step > 0 ? '<button class="btn btn-ghost btn-sm" data-tutorial-back>Back</button>' : '<span></span>'}<div>${secondary ? `<button class="btn btn-ghost btn-sm" data-tutorial-secondary>${secondary}</button>` : ''}${primary ? `<button class="btn btn-primary btn-sm" data-tutorial-next>${primary}</button>` : showLookButton ? `<button class="btn btn-primary btn-sm tutorial-no-animation" data-tutorial-look disabled>Press blue highlighted button</button><button class="btn btn-ghost btn-sm tutorial-failsafe-next" data-tutorial-failsafe>Next</button>` : ''}</div></div>`;

    // Attach event listeners using direct DOM references
    const exitBtn = this.card.querySelector('.tutorial-exit-btn');
    if (exitBtn) {
      const exitHandler = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (confirm(this.exitMessage)) {
          this.finish(true);
        }
      };
      this.listen(exitBtn, 'click', exitHandler);
    }

    const secondaryBtn = this.card.querySelector('[data-tutorial-secondary]');
    if (secondaryBtn && onSecondary) this.listen(secondaryBtn, 'click', onSecondary);
    
    const backBtn = this.card.querySelector('[data-tutorial-back]');
    if (backBtn) {
      const backHandler = () => { this.step = Math.max(0, this.step - 1); this.next(); };
      this.listen(backBtn, 'click', backHandler);
    }
    
    const nextBtn = this.card.querySelector('[data-tutorial-next]');
    if (nextBtn) {
      const nextHandler = onPrimary || (() => { this.step++; this.next(); });
      this.listen(nextBtn, 'click', nextHandler);
    }
    
    const failsafeBtn = this.card.querySelector('[data-tutorial-failsafe]');
    if (failsafeBtn) {
      const failsafeHandler = () => { this.step++; this.next(); };
      this.listen(failsafeBtn, 'click', failsafeHandler);
    }
  }

  watchTargets(selectors) {
    this.targetObserver?.disconnect();
    this.targetObserver = null;
    if (!selectors.length) return;
    let queued = false;
    const observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        // A later step may have replaced this observer before the frame ran.
        if (!this.root || this.targetObserver !== observer) return;
        let first = null;
        selectors.forEach((selector) => document.querySelectorAll(selector).forEach((node) => {
          if (!node.classList.contains('workflow-tutorial-target')) {
            node.classList.add('workflow-tutorial-target');
            node.closest('.flashcard')?.classList.add('workflow-tutorial-host');
          }
          if (!first && node.offsetParent !== null) first = node;
        }));
        if (first) this.positionTarget(first);
      });
    });
    this.targetObserver = observer;
    observer.observe(document.body, { childList: true, subtree: true });
  }

  positionTarget(node) {
    if (!this.root || !node.isConnected) return;
    const rect = node.getBoundingClientRect();
    const ring = this.root.querySelector('.workflow-tutorial-ring');
    ring.style.cssText = `left:${Math.max(6, rect.left - 7)}px;top:${Math.max(6, rect.top - 7)}px;width:${rect.width + 14}px;height:${rect.height + 14}px;`;
    
    // Position tutorial card to avoid covering the target
    this.positionCardAwayFromTarget(rect);
  }

  positionCardAwayFromTarget(targetRect) {
    if (!this.card || this.card.classList.contains('tutorial-centered')) return;
    
    // Get fresh measurements
    const cardRect = this.card.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const padding = 16;
    const bottomNavHeight = window.innerWidth < 860 ? 68 : 0;
    
    // Calculate available space in each direction
    const spaceLeft = targetRect.left;
    const spaceRight = viewportWidth - targetRect.right;
    const spaceTop = targetRect.top;
    const spaceBottom = viewportHeight - targetRect.bottom - bottomNavHeight;
    
    // Determine best position
    let newLeft, newTop, newRight, newBottom;
    
    // On mobile, prefer top/bottom positioning
    const isMobile = viewportWidth < 640;
    
    if (isMobile) {
      // Mobile: position above or below, spanning most of the width
      if (spaceBottom > cardRect.height + padding * 2) {
        // Position below
        newTop = Math.max(padding, Math.min(targetRect.bottom + padding, viewportHeight - cardRect.height - padding - bottomNavHeight));
        newBottom = 'auto';
        newLeft = padding;
        newRight = 'auto';
      } else if (spaceTop > cardRect.height + padding * 2) {
        // Position above
        newTop = Math.max(padding, targetRect.top - cardRect.height - padding);
        newBottom = 'auto';
        newLeft = padding;
        newRight = 'auto';
      } else {
        // Default mobile position if no good space
        newLeft = padding;
        newRight = 'auto';
        newTop = Math.max(padding, Math.min(padding, viewportHeight - cardRect.height - padding - bottomNavHeight));
        newBottom = 'auto';
      }
    } else {
      // Desktop: try horizontal first, then vertical
      if (spaceRight > cardRect.width + padding * 2) {
        // Position to the right
        newLeft = Math.min(targetRect.right + padding, viewportWidth - cardRect.width - padding);
        newRight = 'auto';
        // Center vertically relative to target
        newTop = Math.max(padding, Math.min(
          targetRect.top + (targetRect.height / 2) - (cardRect.height / 2),
          viewportHeight - cardRect.height - padding - bottomNavHeight
        ));
        newBottom = 'auto';
      } else if (spaceLeft > cardRect.width + padding * 2) {
        // Position to the left
        newLeft = Math.max(padding, targetRect.left - cardRect.width - padding);
        newRight = 'auto';
        // Center vertically relative to target
        newTop = Math.max(padding, Math.min(
          targetRect.top + (targetRect.height / 2) - (cardRect.height / 2),
          viewportHeight - cardRect.height - padding - bottomNavHeight
        ));
        newBottom = 'auto';
      } else {
        // Position vertically (above or below target)
        if (spaceBottom > spaceTop && spaceBottom > cardRect.height + padding) {
          // Position below
          newTop = Math.max(padding, Math.min(targetRect.bottom + padding, viewportHeight - cardRect.height - padding - bottomNavHeight));
          newBottom = 'auto';
        } else if (spaceTop > cardRect.height + padding) {
          // Position above
          newTop = Math.max(padding, Math.min(targetRect.top - cardRect.height - padding, viewportHeight - cardRect.height - padding - bottomNavHeight));
          newBottom = 'auto';
        } else {
          // Default position if no good space (bottom right but constrained)
          newRight = padding;
          newLeft = 'auto';
          newBottom = bottomNavHeight + padding;
          newTop = 'auto';
        }
        
        // For vertical positioning, try to align horizontally
        if (newTop !== undefined || newBottom !== undefined) {
          if (spaceRight > spaceLeft) {
            newLeft = Math.max(padding, Math.min(targetRect.left, viewportWidth - cardRect.width - padding));
            newRight = 'auto';
          } else {
            newLeft = Math.max(padding, Math.min(targetRect.right - cardRect.width, viewportWidth - cardRect.width - padding));
            newRight = 'auto';
          }
        }
      }
    }
    
    // Final boundary checks to ensure the card stays within viewport
    if (newLeft !== 'auto' && newLeft !== undefined) {
      newLeft = Math.max(padding, Math.min(newLeft, viewportWidth - cardRect.width - padding));
    }
    if (newTop !== 'auto' && newTop !== undefined) {
      newTop = Math.max(padding, Math.min(newTop, viewportHeight - cardRect.height - padding - bottomNavHeight));
    }
    
    // Apply positioning with smooth transition
    if (!this.card.classList.contains('is-dragging')) this.card.style.transition = 'all 0.3s ease';
    this.card.style.left = newLeft === 'auto' ? 'auto' : `${newLeft}px`;
    this.card.style.right = newRight === 'auto' ? 'auto' : `${newRight}px`;
    this.card.style.top = newTop === 'auto' ? 'auto' : `${newTop}px`;
    this.card.style.bottom = newBottom === 'auto' ? 'auto' : `${newBottom}px`;
  }

  positionMultipleTargets(selectors) {
    // Remove existing highlights
    document.querySelectorAll('.workflow-tutorial-target').forEach((node) => node.classList.remove('workflow-tutorial-target'));
    
    // Add highlights to all matching elements
    selectors.forEach(selector => {
      const nodes = document.querySelectorAll(selector);
      nodes.forEach(node => {
        if (node && node.isConnected) {
          node.classList.add('workflow-tutorial-target');
        }
      });
    });
    
    // Position ring on the first visible element
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (node && node.isConnected && node.offsetParent !== null) {
        this.positionTarget(node);
        break;
      }
    }
  }

  waitForElement(selector, timeout = 8000) {
    return new Promise((resolve) => {
      const existing = document.querySelector(selector);
      if (existing) { resolve(existing); return; }
      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) { observer.disconnect(); clearTimeout(timer); resolve(found); }
      });
      const timer = setTimeout(() => { observer.disconnect(); resolve(null); }, timeout);
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  /**
   * Resolves with the element matching `selector` once it is a different node
   * from `staleNode` (the review card re-renders after every decision, and the
   * old card's buttons share the same ids). Resolves null on timeout.
   */
  waitForFresh(selector, staleNode, timeout = 8000) {
    return new Promise((resolve) => {
      const check = () => {
        const found = document.querySelector(selector);
        return found && found !== staleNode && found.isConnected ? found : null;
      };
      const existing = check();
      if (existing) { resolve(existing); return; }
      const observer = new MutationObserver(() => {
        const found = check();
        if (found) { observer.disconnect(); clearTimeout(timer); resolve(found); }
      });
      const timer = setTimeout(() => { observer.disconnect(); resolve(null); }, timeout);
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  waitForClick(selector, advance, nextStateSelector = null) {
    const handler = (event) => {
      if (!event.target.closest(selector)) return;
      if (nextStateSelector) {
        this.waitForElement(nextStateSelector).then((found) => { if (found) advance(); });
      } else {
        setTimeout(() => advance(), 0);
      }
    };
    this.listen(document, 'click', handler, true);
  }

  showWakeup() {
    this.show({
      eyebrow: 'Content Mate is waking up',
      title: 'Hi, I\'m Content Mate.',
      body: 'I can help you script, schedule, and evaluate your videos - faster, sharper, and more consistently than any social media intern could.',
      diagram: `<div class="tutorial-awakening" aria-hidden="true"><span class="tutorial-awakening-core">✦</span></div>`,
      primary: 'Wake up Content Mate',
      onPrimary: () => this.next(),
      back: false,
      centered: true,
      showBlackScreen: true,
      counter: false
    });
  }

  next() {
    switch (this.step) {
      case 0:
        this.show({ 
          eyebrow: 'Welcome', 
          title: 'STOP - one rule before we start', 
          body: 'Content Mate is simple when you follow the path. Read each screen, do the action it points to, then continue. Skip ahead and the workflow will feel confusing.', 
          primary: 'Show me the system', 
          onPrimary: () => { 
            this.card.classList.remove('tutorial-centered');
            this.step++; 
            this.next(); 
          }, 
          back: false,
          centered: true,
          showBlackScreen: true
        });
        break;
      case 1:
        this.show({ 
          title: 'Quick tip: move me out of the way', 
          body: 'Am I blocking something? Drag this box anywhere by grabbing its surface. Buttons stay clickable.',
          primary: 'I am ready',
          showBlackScreen: true
        });
        break;
      case 2:
        this.show({ 
          title: 'One insight can do more than one job', 
          body: 'You bring the clinical expertise. Content Mate helps you turn one strong idea into several ways to connect with your audience.', 
          primary: 'Show me the playbook'
        });
        break;
      case 3:
        this.show({ 
          title: 'More angles. More chances to land.', 
          body: 'Your idea becomes several scripts in different formats. Keep the strongest, skip the rest, and let real viewers show you what works.', 
          primary: 'Show me the test' 
        });
        break;
      case 4:
        this.show({ 
          title: 'Test first. Double down later.', 
          body: 'After three days, add the results. Content Mate helps you spot the winner and turn it into your next main reel.', 
          primary: 'Start the walkthrough' 
        });
        break;
      case 5:
        this.show({ 
          title: 'Have an idea? Catch it before it disappears.',
          body: 'Tap Record Idea whenever inspiration strikes - a patient question, a pattern you noticed, or a point worth explaining.', 
          target: '#header-btn-insight',
          showBlackScreen: false
        });
        this.waitForClick('#header-btn-insight', () => { this.step++; this.next(); }, '#insight-title');
        break;
      case 6:
        this.show({ 
          title: 'Start with the thought, not the script', 
          body: 'Write the core idea in your own words. You do not need a polished script - that is what the next steps are for.', 
          target: '#insight-title',
          primary: 'Use practice example',
          // Going back would wait for the Record Idea button behind this open form.
          back: false,
          onPrimary: () => { 
            const input = document.getElementById('insight-title'); 
            input.value = FATIGUE_TITLE; 
            input.dispatchEvent(new Event('input', { bubbles: true })); 
            this.step++; 
            this.next(); 
          },
          showBlackScreen: false
        });
        break;
      case 7:
        this.show({ 
          title: 'Add the guardrails only you know', 
          body: 'List the facts, caveats, and warning signs that matter. These details keep every version accurate and true to your expertise.', 
          target: '#insight-details', 
          primary: 'Use practice example', 
          onPrimary: () => { 
            const input = document.getElementById('insight-details'); 
            input.value = FATIGUE_DETAILS; 
            input.dispatchEvent(new Event('input', { bubbles: true })); 
            this.step++; 
            this.next(); 
          },
          showBlackScreen: false
        });
        break;
      case 8:
        this.show({ 
          title: 'Turn your expertise into an AI-ready brief', 
          body: 'Tap here and Content Mate shapes your idea and key points into clear instructions for the AI.', 
          target: '#btn-generate-prompt',
          showBlackScreen: false
        });
        this.waitForClick('#btn-generate-prompt', () => { this.step++; this.next(); }, '#generated-prompt-box');
        break;
      case 9:
        this.show({ 
          title: 'Four moves from idea to script options', 
          body: 'Copy the brief, paste it into ChatGPT or Claude, copy the response, then bring it back here. That is the whole handoff.', 
          target: '#btn-copy-prompt-hero',
          back: false,
          diagram: `<div class="ai-workflow-compact">
            <div class="ai-compact-step">Copy</div>
            <div class="ai-compact-arrow">→</div>
            <div class="ai-compact-step">Paste AI</div>
            <div class="ai-compact-arrow">→</div>
            <div class="ai-compact-step">Get response</div>
            <div class="ai-compact-arrow">→</div>
            <div class="ai-compact-step">Paste here</div>
          </div>`,
          showBlackScreen: false
        });
        this.waitForClick('#btn-copy-prompt-hero', () => { this.step++; this.next(); });
        break;
      case 10:
        this.show({ 
          title: 'Let AI do the heavy lifting', 
          body: 'Paste the brief into your AI tool, copy the complete response, and come back here. We will use a practice response for this walkthrough.', 
          primary: 'Use the practice response'
        });
        break;
      case 11:
        this.show({ 
          title: 'Bring the full response back', 
          body: 'Paste the complete AI response here. Leave it intact - Content Mate will turn it into ready-to-review script options.', 
          target: '#btn-proceed-to-import',
          showBlackScreen: false
        });
        this.waitForClick('#btn-proceed-to-import', () => { this.step++; this.next(); }, '#ai-pasted-text');
        break;
      case 12: {
        const input = document.getElementById('ai-pasted-text');
        let advanced = false;
        const advanceFromPaste = () => {
          if (advanced || !input?.value.trim()) return;
          advanced = true;
          this.step++;
          this.next();
        };
        this.show({
          title: 'This is your practice run',
          body: 'Use the example response or paste your own AI response here. Either way, once this box has content, the tutorial will take you to the next step.',
          target: '#ai-pasted-text',
          primary: 'Use practice response',
          back: false,
          onPrimary: () => {
            if (!input) { this.step++; this.next(); return; }
            input.value = JSON.stringify(FATIGUE_RESPONSE, null, 2);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            advanceFromPaste();
          },
          showBlackScreen: false
        });
        if (input) {
          // Clipboard paste normally emits input, but change/paste cover
          // browsers and paste methods that do not reliably emit both.
          const detectPastedResponse = () => setTimeout(advanceFromPaste, 0);
          this.listen(input, 'input', detectPastedResponse);
          this.listen(input, 'change', detectPastedResponse);
          this.listen(input, 'paste', detectPastedResponse);
          if (input.value.trim()) detectPastedResponse();
        }
        break;
      }
      case 13:
        this.show({
          title: 'One response in. A menu of scripts out.',
          body: 'Tap here and Content Mate separates the response into distinct formats you can compare, review, and choose from.',
          target: '#btn-submit-import',
          back: false,
          showBlackScreen: false
        });
        this.waitForClick('#btn-submit-import', () => { this.step++; this.next(); }, '#btn-card-accept-trial');
        break;
      case 14:
        this.showReviewDecisions();
        break;
      case 15:
        this.show({ 
          title: 'Your chosen ideas are ready for a real-world test', 
          body: 'Accepted scripts become trial reels on your calendar. After three days, add the performance data and we will find the winner.', 
          target: '#nav-d-schedule',
          additionalTargets: ['#bnav-schedule'],
          back: false,
          showBlackScreen: false
        });
        this.waitForClick('#nav-d-schedule', async () => { await this.app.navigateTo('schedule'); this.step++; this.next(); });
        this.waitForClick('#bnav-schedule', async () => { await this.app.navigateTo('schedule'); this.step++; this.next(); });
        break;
      case 16:
        this.show({ 
          title: 'This is where the learning compounds', 
          body: 'Your trial reels live here. After posting, return in three days, enter the results, and use the evidence to guide your next post.', 
          target: '#nav-d-dashboard',
          additionalTargets: ['#bnav-dashboard'],
          back: false,
          showBlackScreen: false
        });
        this.waitForClick('#nav-d-dashboard', () => this.showDashboardAndNotes());
        this.waitForClick('#bnav-dashboard', () => this.showDashboardAndNotes());
        break;
      case 17:
        this.show({ 
          title: 'Busy? Save the thought now. Shape it later.', 
          body: 'Tap here for a quick note when you are between patients or on the move. Find it in Notes later and turn it into scripts when you have time.', 
          target: '#header-btn-note',
          back: false,
          showBlackScreen: false
        });
        this.waitForClick('#header-btn-note', async () => { 
          // Wait for modal to open
          await this.waitForElement('#modal-input-note');
          // Close the modal
          this.app.closeModal();
          // Move to final step
          this.step++; 
          this.next(); 
        }, '#modal-input-note');
        break;
      case 18:
        this.show({ 
          title: 'You are ready to turn ideas into consistency', 
          body: 'Capture one insight, create a few angles, test them, and repeat what works. Ready to make your first set of scripts?', 
          primary: 'Take me to my workspace', 
          onPrimary: () => this.finish(false), 
          back: false, 
          centered: true,
          showBlackScreen: false
        });
        break;
      default:
        this.showDashboardAndNotes();
    }
  }

  async showDashboardAndNotes() {
    await this.app.navigateTo('dashboard');
    this.show({ 
      title: 'Your content control center', 
      body: 'Everything that needs your attention is gathered here. Check in, follow the next step, and keep your momentum without feeling overwhelmed.', 
      primary: 'Got it',
      onPrimary: () => { this.step = 17; this.next(); },
      back: false,
      showBlackScreen: false
    });
  }

  /**
   * Step 14: accept → reject → later on consecutive review cards. Each card
   * re-renders with the same button ids, so every sub-step waits for the new
   * card before highlighting it. If the response had fewer cards than the
   * walkthrough needs, it moves on instead of waiting forever.
   */
  async showReviewDecisions() {
    const step = this.step;
    const stillHere = () => this.root && this.step === step;
    const moveOn = () => { if (!stillHere()) return; this.step = 15; this.next(); };
    const acceptSelector = '#btn-card-accept-trial, #btn-card-accept-main';

    const accept = await this.waitForElement('#btn-card-accept-trial');
    if (!stillHere()) return;
    if (!accept) { moveOn(); return; }
    this.show({
      title: 'Pick the angle worth testing',
      body: 'Each card is a different way to tell the same story. Press <span class="tutorial-action-word tutorial-action-accept">Accept as Trial</span> to test this one as a trial reel.',
      target: '#btn-card-accept-trial',
      back: false,
      showBlackScreen: false
    });

    this.waitForClick(acceptSelector, async () => {
      const staleReject = document.getElementById('btn-card-reject');
      const reject = await this.waitForFresh('#btn-card-reject', staleReject);
      if (!stillHere()) return;
      if (!reject) { moveOn(); return; }
      this.show({
        title: 'Not every angle deserves a slot',
        body: 'Your time is valuable. Press <span class="tutorial-action-word tutorial-action-reject">Reject</span> on this card to remove a version that does not fit your voice or audience.',
        target: '#btn-card-reject',
        back: false,
        showBlackScreen: false
      });

      this.waitForClick('#btn-card-reject', async () => {
        const staleLater = document.getElementById('btn-card-later');
        const later = await this.waitForFresh('#btn-card-later', staleLater);
        if (!stillHere()) return;
        if (!later) { moveOn(); return; }
        this.show({
          title: 'Keep a maybe for later',
          body: 'Good ideas do not have to be decided today. Press <span class="tutorial-action-word tutorial-action-later">Later</span> to save this version without putting it into the test yet.',
          target: '#btn-card-later',
          back: false,
          showBlackScreen: false
        });
        this.waitForClick('#btn-card-later', moveOn);
      });
    });
  }
}

/**
 * IdeaMate walkthrough: same spotlight card as the Content Mate tutorial,
 * pointing at the real IdeaMate controls. It never changes the idea bank.
 */
export class IdeaMateTutorial extends WorkflowTutorial {
  constructor(app) {
    super(app);
    this.totalSteps = 7;
    this.exitMessage = 'Exit the IdeaMate tour? You can replay it anytime with the "Take the tour" button in IdeaMate.';
  }

  async start() {
    if (this.app.currentView !== 'ideamate') await this.app.navigateTo('ideamate');
    await this.waitForElement('#btn-ideamate-random');
    this.mount();
    this.next();
  }

  async finish(skipped = false, { openContentMateTour = false } = {}) {
    localStorage.setItem('ideamate_tutorial_seen', '1');
    this.completed = true;
    this.cleanup();
    if (openContentMateTour) {
      window.dispatchEvent(new Event('contentmate-replay-tutorial'));
      return;
    }
    showToast(skipped ? 'Tour closed. Replay it anytime from IdeaMate.' : 'IdeaMate is ready when inspiration is not.', 'success');
  }

  next() {
    const eyebrow = 'IdeaMate tour';
    switch (this.step) {
      case 0:
        this.show({
          eyebrow,
          title: 'Hi, I\'m IdeaMate.',
          body: 'Never stare at a blank screen again. I keep a bank of content ideas for your specialty, plus every idea you record, so you always know what to make next.',
          diagram: `<div class="tutorial-awakening" aria-hidden="true"><span class="tutorial-awakening-core">💡</span></div>`,
          primary: 'Show me around',
          onPrimary: () => { this.card.classList.remove('tutorial-centered'); this.step++; this.next(); },
          back: false,
          centered: true,
          showBlackScreen: true
        });
        break;
      case 1:
        this.show({
          eyebrow,
          title: 'Your whole idea bank, at a glance',
          body: '<strong>Fresh</strong> ideas are waiting, <strong>Saved</strong> ones you have bookmarked, and <strong>Used</strong> ones you already turned into scripts - so the same idea does not keep coming back.',
          target: '.ideamate-stats',
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 2:
        this.show({
          eyebrow,
          title: 'Every idea, with its trail',
          body: 'Each row shows the idea, its status, and how many times you used it. Use <strong>Save</strong> to bookmark one, <strong>Edit</strong> to reword it, or <strong>Use</strong> to start working on it.',
          target: '#ideamate-table',
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 3:
        this.show({
          eyebrow,
          title: 'Stuck? Let me pick one for you.',
          body: 'Tap <strong>Give me an idea</strong> and I will pull a random fresh idea from your bank. Try it now.',
          target: '#btn-ideamate-random',
          showBlackScreen: false
        });
        this.waitForClick('#btn-ideamate-random', () => {
          // With no fresh ideas the app shows a toast instead of a card; skip ahead.
          const card = document.getElementById('ideamate-discovery');
          this.step = card && card.style.display !== 'none' ? 4 : 5;
          this.next();
        });
        break;
      case 4:
        this.show({
          eyebrow,
          title: 'Decide in one tap',
          body: '<strong>I will use this</strong> marks it used and opens Content Mate with the idea filled in. <strong>Other idea</strong> shuffles again, and <strong>Trash</strong> removes ideas that are not for you. No need to decide now.',
          target: '#ideamate-discovery',
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 5:
        this.show({
          eyebrow,
          title: 'Your own ideas live here too',
          body: 'Heard a great patient question? Tap <strong>Record an idea</strong> to save it. <strong>Show my ideas</strong> filters to only the ones you recorded.',
          target: '#btn-ideamate-new',
          additionalTargets: ['#btn-ideamate-mine'],
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 6:
        this.show({
          eyebrow,
          title: 'From idea to script',
          body: 'When an idea clicks, choose <strong>I will use this</strong>. Content Mate takes it from there: add your clinical points, generate scripts, and test them as trial reels. Want to see how?',
          primary: 'Show me Content Mate',
          onPrimary: () => this.finish(false, { openContentMateTour: true }),
          secondary: 'Start exploring',
          onSecondary: () => this.finish(false),
          centered: true,
          showBlackScreen: true
        });
        break;
      default:
        this.finish(false);
    }
  }
}

/**
 * Content Mate Lite tour: five short stops on the real Lite screens, ending
 * with an invitation to try Pro. It never creates scripts or ideas.
 */
export class LiteTutorial extends WorkflowTutorial {
  constructor(app, lite) {
    super(app);
    this.lite = lite;
    this.totalSteps = 6;
    this.exitMessage = 'Exit the tour? You can replay it anytime from your settings (tap your initials).';
  }

  async start() {
    if (this.lite.tab !== 'ideas') await this.lite.go('ideas');
    await this.waitForElement('.lite-ideas');
    this.mount();
    this.next();
  }

  async finish(skipped = false, { openPro = false } = {}) {
    const profile = await db.getProfile();
    await db.saveProfile({ ...profile, liteTutorialSeen: true });
    this.completed = true;
    this.cleanup();
    if (openPro) {
      window.dispatchEvent(new CustomEvent('contentmate-set-mode', { detail: { mode: 'pro' } }));
      return;
    }
    showToast(skipped ? 'Tour closed. Replay it from your settings anytime.' : 'You’re all set. Pick a few ideas to start!', 'success');
  }

  /** The first selector that is actually on screen (desktop and phone use different tab bars). */
  visible(...selectors) {
    return selectors.find((selector) => [...document.querySelectorAll(selector)].some((node) => node.offsetParent !== null)) || selectors[0];
  }

  next() {
    const eyebrow = 'How Lite works';
    switch (this.step) {
      case 0:
        this.show({
          eyebrow,
          title: 'Hi! I’m your content intern.',
          body: 'Posting regularly takes about 5 minutes a week with me. Here’s the whole routine:',
          diagram: `<ol class="lite-tour-flow">
            <li><span>1</span>Pick patient questions</li>
            <li><span>2</span>Answer them in your words</li>
            <li><span>3</span>ChatGPT writes, you check</li>
            <li><span>4</span>I schedule. You film.</li></ol>`,
          primary: 'Show me',
          onPrimary: () => { this.card.classList.remove('tutorial-centered'); this.step++; this.next(); },
          back: false,
          centered: true,
          showBlackScreen: true
        });
        break;
      case 1:
        this.show({
          eyebrow,
          title: 'Real questions your patients ask',
          body: 'I already picked a few for this week. Tap one to select or unselect it. Tap <strong>×</strong> to swap one you don’t like.',
          target: '#lite-ideas-first',
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 2:
        this.show({
          eyebrow,
          title: 'Then tap Write',
          body: 'You’ll jot down how <em>you</em> would answer each question, a few lines is plenty. I turn that into a ChatGPT prompt you can read and edit, and you check every script before it’s scheduled.',
          target: this.visible('#lite-write', '.lite-add'),
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 3:
        this.show({
          eyebrow,
          title: 'Your calendar fills itself',
          body: 'Scripts and captions land on your posting days automatically. Missed a day? I quietly move it to the next free one.',
          target: this.visible('.lite-tab[data-tab="calendar"]', '.lite-tab-d[data-tab="calendar"]'),
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 4:
        this.show({
          eyebrow,
          title: 'Home tells you what to film today',
          body: 'Open the app, see today’s script, film it, tap done. Your settings (language, how often you post, video length) live behind your initials.',
          target: this.visible('.lite-tab[data-tab="home"]', '.lite-tab-d[data-tab="home"]'),
          additionalTargets: ['#lite-avatar'],
          primary: 'Next',
          showBlackScreen: false
        });
        break;
      case 5:
        this.show({
          eyebrow: 'One more thing',
          title: 'Want to learn about more features?',
          body: 'Check out <strong>Content Mate Pro</strong>: test several versions of a script as trial reels, review scripts card by card, keep clinic notes, a script library, cloud sync and more. It’s only called Pro because it has a lot more in it. <strong>It’s free too</strong>, and you can come back to Lite anytime.',
          diagram: '<div class="tutorial-awakening" aria-hidden="true"><span class="tutorial-awakening-core">⚡</span></div>',
          primary: 'Check out Pro',
          onPrimary: () => this.finish(false, { openPro: true }),
          secondary: 'Stay in Lite',
          onSecondary: () => this.finish(false),
          back: true,
          centered: true,
          showBlackScreen: true
        });
        break;
      default:
        this.finish(false);
    }
  }
}
