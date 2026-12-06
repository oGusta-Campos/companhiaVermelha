(function () {
  'use strict';

  var section = document.getElementById('chat-admin');
  if (!section) return;

  var list = document.getElementById('chat-list');
  var filter = document.getElementById('chat-filter');
  var waitingBadge = document.getElementById('chat-waiting-badge');
  var empty = document.getElementById('chat-thread-empty');
  var body = document.getElementById('chat-thread-body');
  var nameEl = document.getElementById('chat-thread-name');
  var metaEl = document.getElementById('chat-thread-meta');
  var messagesEl = document.getElementById('chat-messages');
  var form = document.getElementById('chat-reply-form');
  var reply = document.getElementById('chat-reply');
  var sendButton = document.getElementById('chat-reply-send');
  var closeButton = document.getElementById('chat-close');
  var closedNote = document.getElementById('chat-closed-note');
  var message = document.getElementById('admin-message');
  var feedback = document.getElementById('chat-feedback');
  var feedbackTimer = null;

  var STATUS = {
    aguardando: { label: 'Aguardando resposta', className: 'bg-gold-mist text-gold-deep' },
    respondida: { label: 'Respondida', className: 'bg-green-50 text-green-800' },
    encerrada: { label: 'Encerrada', className: 'bg-mist text-inksoft' }
  };

  var conversations = [];
  var selectedId = null;
  var baseTitle = document.title;

  function showMessage(text, isError) {
    if (!message) return;
    message.textContent = text;
    message.classList.remove('hidden', 'bg-red-mist', 'text-red-deep', 'bg-green-50', 'text-green-800');
    message.classList.add(isError ? 'bg-red-mist' : 'bg-green-50', isError ? 'text-red-deep' : 'text-green-800');
  }

  // Aviso dentro da conversa aberta, perto do campo de resposta.
  function showFeedback(textValue, isError) {
    if (!feedback) return showMessage(textValue, isError);
    clearTimeout(feedbackTimer);
    feedback.textContent = textValue;
    feedback.setAttribute('role', isError ? 'alert' : 'status');
    feedback.classList.remove('hidden', 'is-error', 'is-success');
    feedback.classList.add(isError ? 'is-error' : 'is-success');
    if (!isError) feedbackTimer = setTimeout(function () { feedback.classList.add('hidden'); }, 7000);
  }

  function clearFeedback() {
    if (!feedback) return;
    clearTimeout(feedbackTimer);
    feedback.classList.add('hidden');
  }

  function request(url, options) {
    return fetch(url, Object.assign({ cache: 'no-store' }, options)).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (payload) {
        if (response.status === 401) {
          window.location.assign('/login.html?next=%2Fadmin');
          throw new Error('Sua sessão expirou. Entre novamente.');
        }
        if (!response.ok) throw new Error(payload.error || 'Não foi possível concluir a operação.');
        return payload;
      });
    }, function () {
      throw new Error('Não foi possível conectar ao servidor.');
    });
  }

  function text(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    return node;
  }

  function formatDate(value) {
    var date = new Date(String(value).replace(' ', 'T') + 'Z');
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function statusPill(status) {
    var info = STATUS[status] || STATUS.encerrada;
    return text('span', 'shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ' + info.className, info.label);
  }

  function renderList() {
    var waiting = conversations.filter(function (c) { return c.status === 'aguardando'; }).length;
    waitingBadge.textContent = waiting === 1 ? '1 aguardando' : waiting + ' aguardando';
    waitingBadge.classList.toggle('hidden', waiting === 0);
    document.title = waiting ? '(' + waiting + ') ' + baseTitle : baseTitle;

    var visible = conversations.filter(function (c) {
      if (filter.value === 'aguardando') return c.status === 'aguardando';
      if (filter.value === 'abertas') return c.status !== 'encerrada';
      return true;
    });
    list.replaceChildren();
    if (!visible.length) {
      list.appendChild(text('li', 'text-sm text-inksoft rounded-xl bg-mist p-4',
        conversations.length ? 'Nenhuma conversa neste filtro.' : 'Nenhuma mensagem recebida ainda.'));
      return;
    }
    visible.forEach(function (conversation) {
      var item = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.dataset.chatId = String(conversation.id);
      button.className = 'w-full text-left rounded-xl border px-4 py-3 grid gap-1 transition-colors ' +
        (conversation.id === selectedId ? 'border-red bg-red-mist' : 'border-line bg-white hover:bg-mist');
      var top = document.createElement('span');
      top.className = 'flex items-center justify-between gap-3';
      top.append(text('span', 'font-semibold text-sm truncate', conversation.visitorName), statusPill(conversation.status));
      var preview = (conversation.lastSender === 'admin' ? 'Você: ' : '') + (conversation.lastMessage || '');
      button.append(
        top,
        text('span', 'text-sm text-inksoft truncate', preview),
        text('span', 'text-[11px] text-inksoft', formatDate(conversation.updatedAt) + ' · ' + conversation.messageCount +
          (conversation.messageCount === 1 ? ' mensagem' : ' mensagens'))
      );
      item.appendChild(button);
      list.appendChild(item);
    });
  }

  function renderThread(conversation) {
    if (!conversation) {
      selectedId = null;
      body.classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    selectedId = conversation.id;
    empty.classList.add('hidden');
    body.classList.remove('hidden');
    nameEl.textContent = conversation.visitorName;
    metaEl.replaceChildren(statusPill(conversation.status),
      text('span', 'ml-2', 'Iniciada em ' + formatDate(conversation.createdAt) +
        (conversation.closedBy === 'visitor' ? ' · encerrada pelo visitante' : '')));
    messagesEl.replaceChildren();
    conversation.messages.forEach(function (msg) {
      var mine = msg.sender === 'admin';
      var item = document.createElement('li');
      item.className = 'max-w-[85%] rounded-2xl px-4 py-3 text-sm ' +
        (mine ? 'justify-self-end bg-red text-white' : 'justify-self-start bg-white border border-line');
      item.append(
        text('span', 'block text-[11px] font-bold mb-1 ' + (mine ? 'text-white/80' : 'text-red'),
          (mine ? msg.authorName + ' (administrador)' : msg.authorName)),
        text('p', 'whitespace-pre-wrap break-words', msg.body),
        text('span', 'block text-[11px] mt-1 ' + (mine ? 'text-white/70' : 'text-inksoft'), formatDate(msg.createdAt))
      );
      messagesEl.appendChild(item);
    });
    messagesEl.scrollTop = messagesEl.scrollHeight;
    var closed = conversation.status === 'encerrada';
    form.classList.toggle('hidden', closed);
    closedNote.classList.toggle('hidden', !closed);
    closedNote.textContent = conversation.closedBy === 'visitor'
      ? 'O visitante encerrou esta conversa. Se precisar, ele pode começar uma nova pelo chat.'
      : 'Conversa encerrada. O visitante pode começar uma nova pelo chat.';
    closeButton.classList.toggle('hidden', closed);
  }

  function refreshList() {
    return request('/api/admin/chats').then(function (data) {
      conversations = Array.isArray(data) ? data : [];
      renderList();
    });
  }

  function openConversation(id) {
    return request('/api/admin/chats/' + encodeURIComponent(id)).then(function (conversation) {
      renderThread(conversation);
      renderList();
    });
  }

  list.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-chat-id]');
    if (!button) return;
    clearFeedback();
    openConversation(button.dataset.chatId).then(function () { reply.focus(); })
      .catch(function (error) { showFeedback(error.message, true); });
  });

  filter.addEventListener('change', renderList);

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!selectedId || !reply.value.trim()) { reply.focus(); return; }
    sendButton.disabled = true;
    request('/api/admin/chats/' + encodeURIComponent(selectedId) + '/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: reply.value })
    }).then(function (conversation) {
      reply.value = '';
      renderThread(conversation);
      showFeedback('Resposta enviada. O visitante verá um aviso no chat.', false);
      return refreshList();
    }).catch(function (error) {
      showFeedback(error.message, true);
    }).then(function () {
      sendButton.disabled = false;
    });
  });

  reply.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  closeButton.addEventListener('click', function () {
    if (!selectedId || !window.confirm('Encerrar esta conversa? O visitante não poderá mais responder nela.')) return;
    request('/api/admin/chats/' + encodeURIComponent(selectedId) + '/close', { method: 'POST' })
      .then(function (conversation) {
        renderThread(conversation);
        showFeedback('Conversa encerrada.', false);
        return refreshList();
      })
      .catch(function (error) { showFeedback(error.message, true); });
  });

  function poll() {
    if (document.visibilityState === 'hidden') return;
    refreshList().then(function () {
      if (selectedId && !reply.value) return openConversation(selectedId);
      return null;
    }).catch(function () { /* nova tentativa no próximo ciclo */ });
  }

  refreshList().catch(function (error) { showMessage(error.message, true); });
  setInterval(poll, 15000);
  document.addEventListener('visibilitychange', poll);
})();
