(function () {
  'use strict';

  var TOKEN_KEY = 'cv-chat-token';
  var SEEN_KEY = 'cv-chat-seen';
  var CACHE_KEY = 'cv-chat-cache';
  var MISSES_BEFORE_LOST = 3;
  var MAX_LENGTH = 1000;
  var POLL_OPEN = 8000;
  var POLL_CLOSED = 25000;

  var state = {
    open: false,
    conversation: null,
    pending: null,
    failed: null,
    offline: false,
    sending: false,
    lastToastId: 0,
    timer: null,
    misses: 0,
    lost: false,
    archive: [],
    confirmingEnd: false
  };

  /* ---------- armazenamento local ---------- */
  function store(key, value) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, String(value));
    } catch (error) { /* navegação privada: o chat funciona só nesta aba */ }
  }
  function read(key) {
    try { return window.localStorage.getItem(key); } catch (error) { return null; }
  }

  /* Cópia local da conversa: as mensagens continuam na tela mesmo se o servidor
     de teste reiniciar e perder os dados, até o visitante ou o admin encerrar. */
  function saveCache() {
    store(CACHE_KEY, JSON.stringify({ conversation: state.conversation, archive: state.archive, lost: state.lost }));
  }
  function loadCache() {
    try {
      var cached = JSON.parse(read(CACHE_KEY) || 'null');
      if (!cached) return;
      if (cached.conversation && Array.isArray(cached.conversation.messages)) state.conversation = cached.conversation;
      if (Array.isArray(cached.archive)) state.archive = cached.archive;
      state.lost = Boolean(cached.lost);
    } catch (error) { /* cópia inválida: ignora */ }
  }
  function setConversation(conversation) {
    state.conversation = conversation;
    state.misses = 0;
    state.lost = false;
    state.offline = false;
    saveCache();
  }

  /* ---------- utilitários ---------- */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function icon(name, className) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className || 'w-5 h-5');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + name);
    svg.appendChild(use);
    return svg;
  }
  function parseDate(value) {
    if (!value) return null;
    var date = new Date(String(value).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? '' : 'Z'));
    return isNaN(date.getTime()) ? null : date;
  }
  function formatTime(value) {
    var date = parseDate(value);
    if (!date) return '';
    var now = new Date();
    var time = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    if (date.toDateString() === now.toDateString()) return time;
    return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + time;
  }
  function adminMessages(conversation) {
    return conversation ? conversation.messages.filter(function (m) { return m.sender === 'admin'; }) : [];
  }
  function unreadCount() {
    var seen = Number(read(SEEN_KEY) || 0);
    return adminMessages(state.conversation).filter(function (m) { return m.id > seen; }).length;
  }
  function markSeen() {
    var admins = adminMessages(state.conversation);
    if (admins.length) store(SEEN_KEY, admins[admins.length - 1].id);
  }

  /* ---------- API ---------- */
  function api(method, url, body) {
    var headers = { 'content-type': 'application/json' };
    var token = read(TOKEN_KEY);
    if (token) headers['x-chat-token'] = token;
    return fetch(url, {
      method: method,
      headers: headers,
      cache: 'no-store',
      body: body ? JSON.stringify(body) : undefined
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (payload) {
        if (!response.ok) {
          var error = new Error(payload.error || 'Não foi possível falar com o servidor.');
          error.status = response.status;
          throw error;
        }
        return payload;
      });
    }, function () {
      var error = new Error('Sem conexão com o servidor local.');
      error.status = 0;
      throw error;
    });
  }

  /* ---------- montagem da interface ---------- */
  var oldButton = document.querySelector('a.float-btn');
  var toggle = el('button', 'float-btn cvc-toggle fixed bottom-6 right-6 z-40 w-14 h-14 rounded-full bg-red text-white flex items-center justify-center hover:bg-red-deep transition-colors');
  toggle.type = 'button';
  toggle.id = 'cv-chat-toggle';
  toggle.setAttribute('aria-haspopup', 'dialog');
  toggle.setAttribute('aria-controls', 'cv-chat-panel');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', 'Abrir chat com a Companhia Vermelha');
  toggle.appendChild(icon('ic-message', 'w-6 h-6 cvc-icon-open'));
  toggle.appendChild(icon('ic-close', 'w-6 h-6 cvc-icon-close'));
  var badge = el('span', 'cvc-badge');
  badge.hidden = true;
  toggle.appendChild(badge);
  if (oldButton) oldButton.replaceWith(toggle);
  else document.body.appendChild(toggle);

  var toast = el('div', 'cvc-toast');
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  var toastText = el('p', 'cvc-toast-text');
  var toastOpen = el('button', 'cvc-toast-open', 'Ver resposta');
  toastOpen.type = 'button';
  var toastClose = el('button', 'cvc-toast-close');
  toastClose.type = 'button';
  toastClose.setAttribute('aria-label', 'Dispensar aviso');
  toastClose.appendChild(icon('ic-close', 'w-4 h-4'));
  toast.append(toastText, toastOpen, toastClose);
  document.body.appendChild(toast);

  var panel = el('section', 'cvc-panel');
  panel.id = 'cv-chat-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute('aria-labelledby', 'cv-chat-title');
  panel.hidden = true;

  var head = el('header', 'cvc-head');
  var headText = el('div');
  var title = el('h2', 'cvc-title', 'Fale com a Companhia Vermelha');
  title.id = 'cv-chat-title';
  headText.append(title, el('p', 'cvc-subtitle', 'Um administrador responde por aqui mesmo.'));
  var closeButton = el('button', 'cvc-close');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Minimizar chat (a conversa continua salva)');
  closeButton.title = 'Minimizar';
  closeButton.appendChild(icon('ic-close', 'w-5 h-5'));
  head.append(headText, closeButton);

  var status = el('div', 'cvc-status');
  status.setAttribute('aria-live', 'polite');
  var steps = el('ol', 'cvc-steps');
  steps.setAttribute('aria-hidden', 'true');
  ['Enviada', 'Aguardando', 'Respondida'].forEach(function (label) {
    var step = el('li', 'cvc-step');
    step.append(el('span', 'cvc-step-dot'), el('span', 'cvc-step-label', label));
    steps.appendChild(step);
  });
  var statusTitle = el('p', 'cvc-status-title');
  var statusText = el('p', 'cvc-status-text');
  var restartButton = el('button', 'cvc-restart', 'Começar nova conversa');
  restartButton.type = 'button';
  restartButton.hidden = true;
  status.append(steps, statusTitle, statusText, restartButton);

  var endBar = el('div', 'cvc-endbar');
  var endButton = el('button', 'cvc-end', 'Encerrar conversa');
  endButton.type = 'button';
  var endConfirm = el('div', 'cvc-end-confirm');
  endConfirm.setAttribute('role', 'group');
  endConfirm.setAttribute('aria-label', 'Confirmar encerramento');
  var endQuestion = el('span', 'cvc-end-question', 'Encerrar esta conversa? Ela fica fechada para você e para a equipe.');
  var endYes = el('button', 'cvc-end-yes', 'Sim, encerrar');
  endYes.type = 'button';
  var endNo = el('button', 'cvc-end-no', 'Cancelar');
  endNo.type = 'button';
  endConfirm.append(endQuestion, endYes, endNo);
  endBar.append(endButton, endConfirm);

  var list = el('ol', 'cvc-messages');
  list.setAttribute('aria-label', 'Mensagens da conversa');

  var form = el('form', 'cvc-form');
  form.noValidate = true;
  var nameLabel = el('label', 'cvc-label', 'Seu nome (opcional)');
  nameLabel.setAttribute('for', 'cv-chat-name');
  var nameInput = el('input', 'cvc-input');
  nameInput.id = 'cv-chat-name';
  nameInput.maxLength = 60;
  nameInput.autocomplete = 'name';
  nameInput.placeholder = 'Como podemos te chamar?';
  var nameWrap = el('div', 'cvc-field');
  nameWrap.append(nameLabel, nameInput);
  var messageLabel = el('label', 'sr-only', 'Sua mensagem');
  messageLabel.setAttribute('for', 'cv-chat-message');
  var messageInput = el('textarea', 'cvc-input cvc-textarea');
  messageInput.id = 'cv-chat-message';
  messageInput.rows = 2;
  messageInput.maxLength = MAX_LENGTH;
  messageInput.placeholder = 'Escreva sua dúvida…';
  var formFoot = el('div', 'cvc-form-foot');
  var counter = el('span', 'cvc-counter', '0/' + MAX_LENGTH);
  var formError = el('span', 'cvc-form-error');
  formError.setAttribute('role', 'alert');
  var sendButton = el('button', 'cvc-send btn-primary');
  sendButton.type = 'submit';
  sendButton.append(el('span', '', 'Enviar'), icon('ic-send', 'w-4 h-4'));
  formFoot.append(counter, formError, sendButton);
  var hint = el('p', 'cvc-hint', 'Enter envia · Shift+Enter quebra a linha');
  form.append(nameWrap, messageLabel, messageInput, formFoot, hint);

  panel.append(head, status, endBar, list, form);
  document.body.appendChild(panel);

  /* ---------- renderização ---------- */
  function setStep(active, done) {
    Array.prototype.forEach.call(steps.children, function (step, index) {
      step.classList.toggle('is-done', index < done);
      step.classList.toggle('is-active', index === active);
    });
  }

  function renderStatus() {
    var conversation = state.conversation;
    status.className = 'cvc-status';
    restartButton.hidden = true;
    steps.hidden = false;
    if (state.offline) {
      status.classList.add('is-error');
      steps.hidden = true;
      statusTitle.textContent = 'Sem conexão com o servidor';
      statusText.textContent = 'Sua conversa continua salva. Tentaremos de novo automaticamente.';
      return;
    }
    if (!conversation) {
      status.classList.add('is-new');
      setStep(-1, 0);
      statusTitle.textContent = 'Como funciona';
      statusText.textContent = 'Envie sua mensagem e acompanhe aqui: ela fica salva neste navegador e avisamos quando um administrador responder.';
      return;
    }
    if (conversation.status === 'encerrada') {
      status.classList.add('is-closed');
      steps.hidden = true;
      statusTitle.textContent = conversation.closedBy === 'visitor' ? 'Você encerrou esta conversa' : 'Conversa encerrada';
      statusText.textContent = conversation.closedBy === 'visitor'
        ? 'As mensagens continuam aqui para consulta. Se precisar de algo mais, comece uma nova conversa.'
        : 'Um administrador encerrou este atendimento. Se precisar de algo mais, comece uma nova conversa.';
      restartButton.hidden = false;
      return;
    }
    if (state.lost) {
      status.classList.add('is-error');
      steps.hidden = true;
      statusTitle.textContent = 'O servidor reiniciou e perdeu esta conversa';
      statusText.textContent = 'Suas mensagens continuam aqui. Ao enviar uma nova mensagem, abrimos outra conversa para a equipe com ela.';
      return;
    }
    if (conversation.status === 'respondida') {
      var admins = adminMessages(conversation);
      var last = admins[admins.length - 1];
      status.classList.add('is-answered');
      setStep(-1, 3);
      statusTitle.textContent = 'Respondida por ' + (last ? last.authorName : 'um administrador');
      statusText.textContent = 'Você pode continuar a conversa quando quiser.';
      return;
    }
    status.classList.add('is-waiting');
    setStep(1, 1);
    statusTitle.textContent = 'Mensagem enviada · aguardando um administrador';
    statusText.textContent = 'Pode fechar esta janela ou navegar pelo site. Avisaremos no balão quando chegar a resposta.';
  }

  function messageItem(message, meta) {
    var mine = message.sender === 'visitor';
    var item = el('li', 'cvc-msg ' + (mine ? 'is-mine' : 'is-admin'));
    if (!mine) item.appendChild(el('span', 'cvc-msg-author', message.authorName + ' · Administrador'));
    item.appendChild(el('p', 'cvc-msg-body', message.body));
    item.appendChild(el('span', 'cvc-msg-meta', meta));
    return item;
  }

  function renderMessages() {
    var conversation = state.conversation;
    var messages = conversation ? conversation.messages : [];
    var stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.replaceChildren();
    if (!messages.length && !state.archive.length && !state.pending && !state.failed) {
      list.hidden = true;
      return;
    }
    list.hidden = false;
    if (state.archive.length) {
      state.archive.forEach(function (message) {
        var old = messageItem(message, formatTime(message.createdAt));
        old.classList.add('is-archived');
        list.appendChild(old);
      });
      if (messages.length || state.pending) {
        list.appendChild(el('li', 'cvc-divider', 'Nova conversa com a equipe'));
      }
    }
    var lastAdminIndex = -1;
    messages.forEach(function (m, index) { if (m.sender === 'admin') lastAdminIndex = index; });
    messages.forEach(function (message, index) {
      var meta = formatTime(message.createdAt);
      if (message.sender === 'visitor') {
        meta += index < lastAdminIndex ? ' · ✓✓ Respondida' : ' · ✓ Enviada';
      }
      list.appendChild(messageItem(message, meta));
    });
    if (state.pending) {
      list.appendChild(messageItem({ sender: 'visitor', body: state.pending }, 'Enviando…'));
    }
    if (state.failed) {
      var failed = messageItem({ sender: 'visitor', body: state.failed.message }, 'Não enviada · ');
      failed.classList.add('is-failed');
      var retry = el('button', 'cvc-retry', 'Tentar de novo');
      retry.type = 'button';
      retry.addEventListener('click', function () {
        var text = state.failed.message;
        state.failed = null;
        send(text);
      });
      failed.querySelector('.cvc-msg-meta').appendChild(retry);
      list.appendChild(failed);
    }
    if (stick || state.pending) list.scrollTop = list.scrollHeight;
  }

  function renderForm() {
    var conversation = state.conversation;
    var closed = conversation && conversation.status === 'encerrada';
    endBar.hidden = !conversation || Boolean(closed);
    endButton.hidden = state.confirmingEnd;
    endConfirm.hidden = !state.confirmingEnd;
    nameWrap.hidden = Boolean(conversation);
    form.hidden = Boolean(closed);
    messageInput.placeholder = conversation ? 'Escreva uma nova mensagem…' : 'Escreva sua dúvida…';
    sendButton.disabled = state.sending;
    counter.textContent = messageInput.value.length + '/' + MAX_LENGTH;
  }

  function renderBadge() {
    var count = state.open ? 0 : unreadCount();
    badge.hidden = count === 0;
    badge.textContent = count > 9 ? '9+' : String(count);
    toggle.classList.toggle('has-unread', count > 0);
    toggle.setAttribute('aria-label', count
      ? 'Abrir chat: ' + count + (count === 1 ? ' nova resposta' : ' novas respostas') + ' de um administrador'
      : (state.open ? 'Fechar chat' : 'Abrir chat com a Companhia Vermelha'));
    var baseTitle = document.title.replace(/^\(\d+\+?\)\s/, '');
    document.title = count ? '(' + badge.textContent + ') ' + baseTitle : baseTitle;
  }

  function maybeToast() {
    if (state.open) { toast.hidden = true; return; }
    var seen = Number(read(SEEN_KEY) || 0);
    var fresh = adminMessages(state.conversation).filter(function (m) { return m.id > seen; });
    var newest = fresh[fresh.length - 1];
    if (!newest || newest.id === state.lastToastId) return;
    state.lastToastId = newest.id;
    toastText.textContent = newest.authorName + ' respondeu sua mensagem no chat.';
    toast.hidden = false;
  }

  function render() {
    if (state.open) markSeen();
    renderStatus();
    renderMessages();
    renderForm();
    renderBadge();
    maybeToast();
  }

  /* ---------- comportamento ---------- */
  function schedule() {
    clearTimeout(state.timer);
    if (!read(TOKEN_KEY)) return;
    var delay = state.open ? POLL_OPEN : POLL_CLOSED;
    if (state.offline) delay = Math.max(delay, 30000);
    state.timer = setTimeout(refresh, delay);
  }

  function refresh() {
    if (!read(TOKEN_KEY)) { render(); return Promise.resolve(); }
    if (document.visibilityState === 'hidden' && state.conversation) { schedule(); return Promise.resolve(); }
    return api('GET', '/api/chat').then(function (conversation) {
      setConversation(conversation);
    }, function (error) {
      if (error.status === 404) {
        // Não apaga nada: no Vercel a próxima tentativa pode cair em outra cópia
        // do servidor que ainda tem a conversa. Só depois de várias falhas
        // seguidas avisamos que ela se perdeu, mantendo as mensagens na tela.
        state.offline = false;
        state.misses += 1;
        if (state.misses >= MISSES_BEFORE_LOST && state.conversation && state.conversation.status !== 'encerrada') {
          state.lost = true;
          saveCache();
        }
      } else {
        state.offline = true;
      }
    }).then(function () {
      render();
      schedule();
    });
  }

  function send(text) {
    var message = text.trim();
    formError.textContent = '';
    if (!message) {
      formError.textContent = 'Escreva uma mensagem.';
      messageInput.focus();
      return;
    }
    state.sending = true;
    state.pending = message;
    messageInput.value = '';
    render();
    function startNew() {
      var name = state.conversation ? state.conversation.visitorName : nameInput.value;
      if (state.conversation) state.archive = state.archive.concat(state.conversation.messages);
      return api('POST', '/api/chat', { name: name === 'Visitante' ? '' : name, message: message });
    }
    var request = state.conversation && !state.lost
      ? api('POST', '/api/chat/messages', { message: message }).catch(function (error) {
        // A conversa não existe mais no servidor: abre outra com a mesma mensagem.
        if (error.status === 404) return startNew();
        throw error;
      })
      : startNew();
    request.then(function (payload) {
      if (payload.token) store(TOKEN_KEY, payload.token);
      setConversation(payload.conversation || payload);
    }, function (error) {
      if (error.status === 409) {
        state.conversation = state.conversation && Object.assign({}, state.conversation, { status: 'encerrada' });
        saveCache();
        formError.textContent = error.message;
      } else if (error.status === 400) {
        messageInput.value = message;
        formError.textContent = error.message;
      } else {
        state.failed = { message: message };
      }
    }).then(function () {
      state.sending = false;
      state.pending = null;
      render();
      schedule();
    });
  }

  function setOpen(open) {
    state.open = open;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.classList.toggle('is-open', open);
    if (open) {
      toast.hidden = true;
      render();
      list.scrollTop = list.scrollHeight;
      (state.conversation ? messageInput : nameInput).focus();
      refresh();
    } else {
      render();
      schedule();
    }
  }

  toggle.addEventListener('click', function () { setOpen(!state.open); });
  closeButton.addEventListener('click', function () { setOpen(false); toggle.focus(); });
  toastOpen.addEventListener('click', function () { setOpen(true); });
  toastClose.addEventListener('click', function () { toast.hidden = true; });
  restartButton.addEventListener('click', function () {
    store(TOKEN_KEY, null);
    store(CACHE_KEY, null);
    state.conversation = null;
    state.archive = [];
    state.lost = false;
    state.misses = 0;
    state.failed = null;
    formError.textContent = '';
    render();
    nameInput.focus();
  });
  endButton.addEventListener('click', function () {
    state.confirmingEnd = true;
    render();
    endNo.focus();
  });
  endNo.addEventListener('click', function () {
    state.confirmingEnd = false;
    render();
    endButton.focus();
  });
  endYes.addEventListener('click', function () {
    endYes.disabled = true;
    var closeLocally = function () {
      state.conversation = Object.assign({}, state.conversation, { status: 'encerrada', closedBy: 'visitor' });
      state.lost = false;
      saveCache();
    };
    var request = state.lost ? Promise.resolve(null) : api('POST', '/api/chat/close');
    request.then(function (conversation) {
      if (conversation) setConversation(conversation);
      else closeLocally();
    }, function (error) {
      if (error.status === 404) closeLocally();
      else formError.textContent = error.message;
    }).then(function () {
      endYes.disabled = false;
      state.confirmingEnd = false;
      render();
      restartButton.focus();
    });
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!state.sending) send(messageInput.value);
  });
  messageInput.addEventListener('input', function () {
    counter.textContent = messageInput.value.length + '/' + MAX_LENGTH;
    formError.textContent = '';
  });
  messageInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!state.sending) send(messageInput.value);
    }
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && state.open) { setOpen(false); toggle.focus(); }
  });
  document.addEventListener('click', function (event) {
    var opener = event.target.closest && event.target.closest('[data-open-chat]');
    if (!opener) return;
    event.preventDefault();
    setOpen(true);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && read(TOKEN_KEY)) refresh();
  });
  window.addEventListener('storage', function (event) {
    if (event.key === CACHE_KEY) loadCache();
    if (event.key === TOKEN_KEY || event.key === SEEN_KEY || event.key === CACHE_KEY) refresh();
  });

  window.CompanhiaChat = { open: function () { setOpen(true); } };

  if (read(TOKEN_KEY)) loadCache();
  render();
  refresh();
})();
