(function initMainChatModels() {
  'use strict';

  const bridge = window.avaCompanionChatBridge;
  const chat = document.getElementById('sec-chat');
  const controls = document.getElementById('synChatModels');
  if (!bridge || !chat || !controls || document.documentElement.classList.contains('ava-app-mode')) return;

  const toggle = document.getElementById('synChatModelToggle');
  const menu = document.getElementById('synChatModelMenu');
  const qwen = document.getElementById('synChatModelQwen');
  const gemini = document.getElementById('synChatModelGemini');
  const composer = document.getElementById('inputBox');
  const transcript = document.getElementById('synChatModelTranscript');
  const messages = document.getElementById('synChatModelMessages');
  const status = document.getElementById('synChatModelStatus');
  const recover = document.getElementById('synChatModelRecover');
  const geminiId = 'gemini-4-hydrogen';
  let preview = null;
  let modelOwner = null;
  let checking = false;
  let checkedAt = 0;
  let observedAccount = '';

  function setMenu(open) {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) (preview ? gemini : qwen).focus();
  }

  function paint() {
    toggle.textContent = preview ? 'Models · Gemini' : 'Models';
    qwen.setAttribute('aria-pressed', String(!preview));
    gemini.setAttribute('aria-pressed', String(!!preview));
    transcript.hidden = !preview;
    chat.dataset.modelPreview = preview ? 'true' : 'false';
    if (typeof _syncLlmThreadClass === 'function') _syncLlmThreadClass();
  }

  function leave() {
    setMenu(false);
    if (!preview) return;
    const previous = preview;
    preview = null;
    previous.controller?.abort();
    composer.value = bridge.isCurrent(previous.owner) ? previous.originalDraft : '';
    composer.style.height = previous.originalHeight;
    messages.replaceChildren();
    status.textContent = '';
    recover.hidden = true;
    recover.onclick = null;
    paint();
    if (previous.askWasClosed && typeof setAskBarVisible === 'function') {
      setAskBarVisible(false, { silent: true });
    }
  }

  async function refreshModels(force = false) {
    const account = bridge.uiKey();
    if (account !== observedAccount) {
      observedAccount = account;
      checkedAt = 0;
      modelOwner = null;
      controls.hidden = true;
      leave();
    }
    if (checking || account === 'guest' || document.hidden || !chat.classList.contains('active')) return;
    if (!force && Date.now() - checkedAt < 20000) return;
    checking = true;
    checkedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const owner = bridge.current() || await bridge.verify();
      if (!owner || !bridge.isCurrent(owner)) return;
      const models = await bridge.listModels(owner, controller.signal);
      if (!models.length || !bridge.isCurrent(owner) || account !== bridge.uiKey()) return;
      modelOwner = models.some(model => model?.id === geminiId) ? owner : null;
      controls.hidden = !modelOwner;
      if (!modelOwner) leave();
    } finally {
      clearTimeout(timeout);
      checking = false;
      if (account !== bridge.uiKey()) refreshModels(true);
    }
  }

  function chooseGemini() {
    if (!modelOwner || !bridge.isCurrent(modelOwner)) return;
    if (typeof isSending !== 'undefined' && isSending) {
      if (typeof showToast === 'function') showToast('Wait for the current chat reply to finish.');
      return;
    }
    if (!preview) {
      preview = {
        owner: modelOwner,
        originalDraft: composer.value,
        originalHeight: composer.style.height,
        askWasClosed: chat.classList.contains('askbar-off'),
        draft: '',
        history: [],
        controller: null,
      };
      composer.value = '';
      composer.style.height = '52px';
      if (typeof setAskBarVisible === 'function') setAskBarVisible(true, { silent: true });
      paint();
    }
    setMenu(false);
    toggle.focus();
  }

  function message(author, text) {
    const row = document.createElement('div');
    row.className = author === 'You' ? 'message-group message-group-user' : 'message-group';
    const body = document.createElement('div');
    body.className = 'message-body';
    const name = document.createElement('div');
    name.className = author === 'You' ? 'message-name message-name-user' : 'message-name';
    name.textContent = author;
    const wrap = document.createElement('div');
    wrap.className = 'message-text';
    const content = document.createElement('p');
    content.textContent = text;
    wrap.append(content);
    body.append(name, wrap);
    row.append(body);
    messages.append(row);
    transcript.scrollTop = transcript.scrollHeight;
    return { row, content };
  }

  async function send(event, attachmentCount) {
    const turn = preview;
    if (!turn || !event?.isTrusted || !bridge.isCurrent(turn.owner)) return;
    if (turn.controller) return;
    if (attachmentCount) {
      status.textContent = 'Gemini preview accepts text only. Switch to Qwen to send your files.';
      return;
    }
    if (composer.value !== turn.draft) {
      composer.value = turn.draft;
      status.textContent = 'Type a sample prompt directly in this chat.';
      return;
    }
    const prompt = composer.value.trim();
    if (!prompt) return;
    if (prompt.length > 48000) {
      status.textContent = 'This prompt is too long. Shorten it and try again.';
      return;
    }
    const earlier = turn.history.slice(-24);
    let length = earlier.reduce((total, message) => total + message.content.length, prompt.length);
    while (earlier.length && length > 48000) {
      length -= earlier.shift().content.length + earlier.shift().content.length;
    }
    const history = earlier.concat({ role: 'user', content: prompt });
    const controller = new AbortController();
    turn.controller = controller;
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 90000);
    const current = () => preview === turn && bridge.isCurrent(turn.owner);
    composer.value = '';
    composer.style.height = '52px';
    turn.draft = '';
    status.textContent = 'Gemini is thinking…';
    recover.hidden = true;
    recover.onclick = null;
    const userMessage = message('You', prompt);
    const replyMessage = message('Gemini', '');
    replyMessage.row.hidden = true;
    try {
      const reply = await bridge.sendGemini(turn.owner, history, controller.signal, partial => {
        if (!current()) return;
        replyMessage.row.hidden = false;
        replyMessage.content.textContent = partial;
        transcript.scrollTop = transcript.scrollHeight;
        status.textContent = '';
      });
      if (!current()) return;
      if (timedOut) throw new Error('Gemini took too long to reply. Please try again.');
      if (!reply.trim()) throw new Error('Gemini returned an empty reply. Please try again.');
      replyMessage.row.hidden = false;
      replyMessage.content.textContent = reply;
      turn.history = history.concat({ role: 'assistant', content: reply });
      transcript.scrollTop = transcript.scrollHeight;
      status.textContent = '';
    } catch (error) {
      if (!current()) return;
      if (replyMessage.row.hidden) {
        userMessage.row.remove();
        replyMessage.row.remove();
        if (!turn.draft) { turn.draft = prompt; composer.value = prompt; }
        recover.hidden = false;
        recover.onclick = function () {
          if (!current()) return;
          leave();
          composer.value = prompt;
          if (typeof autoResize === 'function') autoResize(composer);
          composer.focus();
        };
      }
      status.textContent = timedOut ? 'Gemini took too long to reply. Please try again.'
        : error instanceof TypeError ? 'Could not connect to Gemini. Please try again.'
        : error.message || 'Gemini could not finish the reply. Please try again.';
    } finally {
      clearTimeout(timeout);
      if (preview === turn) turn.controller = null;
    }
  }

  toggle.addEventListener('click', () => setMenu(menu.hidden));
  gemini.addEventListener('click', chooseGemini);
  qwen.addEventListener('click', () => { leave(); toggle.focus(); });
  composer.addEventListener('input', event => {
    if (preview && event.isTrusted) preview.draft = composer.value;
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !controls.contains(event.target)) setMenu(false);
  });
  controls.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) { event.stopPropagation(); setMenu(false); toggle.focus(); }
  });
  const observer = new MutationObserver(() => {
    if (!chat.classList.contains('active')) leave();
    else refreshModels();
  });
  observer.observe(chat, { attributes: true, attributeFilter: ['class'] });
  bridge.subscribe(() => refreshModels(true));
  window.addEventListener('focus', () => refreshModels(true));
  window.addEventListener('pagehide', leave);
  // The app profile can finish hydrating after the Supabase sign-in event.
  const onProfileChange = setInterval(() => {
    if (observedAccount !== bridge.uiKey()) refreshModels();
  }, 1200);
  window.addEventListener('unload', () => clearInterval(onProfileChange), { once: true });
  window.synMainChatModels = { active: () => !!preview, leave, send };
  refreshModels();
})();
