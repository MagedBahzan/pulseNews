const root = document.getElementById('app');
const toastsRoot = document.getElementById('toasts');
const modalRoot = document.getElementById('modal-root');

const ADMIN_NAV_ITEMS = [
  { key: 'list', label: 'Articles', icon: 'list' },
  { key: 'new', label: 'New article', icon: 'plus' },
  { key: 'users', label: 'Users', icon: 'users' },
  { key: 'database', label: 'Database', icon: 'database' },
];

const USER_NAV_ITEMS = [
  { key: 'list', label: 'My articles', icon: 'list' },
  { key: 'new', label: 'Write article', icon: 'plus' },
];

const STATUS_FILTERS = [
  ['', 'All statuses'],
  ['needs_review', 'Needing review'],
  ['published', 'Published'],
  ['pending', 'Pending approval'],
  ['rejected', 'Rejected'],
];

const SORTS = [
  ['latest', 'Newest first'],
  ['oldest', 'Oldest first'],
  ['updated', 'Recently updated'],
  ['popular', 'Most viewed'],
  ['title', 'Title A–Z'],
];

const DEFAULT_SITE_URL = 'http://localhost:5173';
const MAX_GALLERY = 12;
const SAFE_IMAGE_URL = /^https?:\/\/[^\s]+$/i;
const IDLE_LOCK_MS = 15 * 60 * 1000;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
const PASSWORD_HINT = 'At least 8 characters, including a letter and a number.';
const WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'qwerty1234',
  'admin123',
  'admin1234',
  'letmein1',
  'iloveyou1',
  'welcome1',
]);

const state = {
  view: 'list',
  username: '',
  user: null,
  siteUrl: DEFAULT_SITE_URL,
  status: null,
  settings: null,
  serverStatus: null,
  overview: null,
  dbResult: null,
  booting: true,
  categories: [],
  filters: { q: '', category: '', sort: 'latest', status: '', page: 1 },
  list: null,
  listLoading: false,
  listError: '',
  editor: null,
  saving: false,
  users: null,
  usersLoading: false,
  usersError: '',
  currentUserId: '',
};

const els = {};

const isAdmin = () => state.user?.role === 'admin';

// Returns false (and reloads to the sign-in screen) when the main process rejected the session.
function ensureSession(res) {
  if (res && res.code === 'AUTH_REQUIRED') {
    location.reload();
    return false;
  }
  return true;
}

// ---------- tiny DOM helpers ----------

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === true) continue;
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') {
      el[key] = value;
    } else {
      el.setAttribute(key, value === true ? '' : value);
    }
  }
  append(el, children);
  return el;
}

function svgIcon(name, size = 18) {
  const paths = {
    list: ['M4 6h16', 'M4 12h16', 'M4 18h10'],
    plus: ['M12 5v14', 'M5 12h14'],
    search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-3.5-3.5'],
    external: ['M14 4h6v6', 'M20 4l-9 9', 'M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4'],
    doc: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h6'],
    users: ['M16 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20', 'M9 10.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M22 20v-1.5a4 4 0 0 0-3-3.9', 'M16 3.6a3.5 3.5 0 0 1 0 6.9'],
    alert: ['M12 8v5', 'M12 17h.01', 'M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z'],
    database: [
      'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z',
      'M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6',
      'M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
    ],
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths[name] || []) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

// ---------- formatting ----------

const pad2 = (n) => String(n).padStart(2, '0');

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

const numberFmt = new Intl.NumberFormat('en-US');
const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function toLocalInput(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) d.setTime(Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function readStats(content) {
  const text = String(content || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[#>*_`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = text ? text.split(' ').length : 0;
  const paragraphs = String(content || '')
    .split(/\n\s*\n/)
    .filter((p) => p.trim()).length;
  return { words, paragraphs, minutes: words ? Math.max(1, Math.ceil(words / 200)) : 0 };
}

// ---------- markdown-ish article parser (mirrors client/src/articleBody.jsx) ----------

const IMAGE_BLOCK = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

function parseBody(content = '') {
  const blocks = [];
  const chunks = String(content).replace(/\r\n/g, '\n').split(/\n\s*\n/);
  for (const chunk of chunks) {
    const text = chunk.trim();
    if (!text) continue;
    const image = text.match(IMAGE_BLOCK);
    if (image) {
      if (/^(https?:\/\/|\/)/i.test(image[2])) {
        blocks.push({ type: 'image', caption: image[1].trim(), url: image[2] });
      } else {
        blocks.push({ type: 'paragraph', text });
      }
      continue;
    }
    if (/^##\s+/.test(text)) {
      blocks.push({ type: 'heading', text: text.replace(/^##\s+/, '').trim() });
      continue;
    }
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length && lines.every((line) => line.startsWith('>'))) {
      blocks.push({ type: 'quote', text: lines.map((line) => line.replace(/^>\s?/, '')).join(' ').trim() });
      continue;
    }
    blocks.push({ type: 'paragraph', text: lines.join(' ') });
  }
  return blocks;
}

function inlineNodes(text) {
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  const nodes = [];
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[1] != null) nodes.push(h('strong', {}, match[1]));
    else nodes.push(h('em', {}, match[2]));
    last = pattern.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

// ---------- toasts & modals ----------

function toast(message, type = 'info') {
  const el = h('div', { class: `toast toast-${type}`, role: 'status' }, message);
  toastsRoot.appendChild(el);
  setTimeout(() => {
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

function confirmModal({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
    };
    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        onClick: (e) => {
          if (e.target === overlay) close(false);
        },
      },
      h(
        'div',
        { class: 'modal' },
        h('h3', { class: 'modal-title' }, title),
        h('p', { class: 'modal-text' }, message),
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', id: 'modal-cancel', onClick: () => close(false) }, 'Cancel'),
          h(
            'button',
            {
              class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
              type: 'button',
              id: 'modal-confirm',
              onClick: () => close(true),
            },
            confirmLabel
          )
        )
      )
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    overlay.querySelector('#modal-confirm').focus();
  });
}

function imageModal({ title = 'Add image', confirmLabel = 'Use image', initialUrl = '', initialCaption = '' } = {}) {
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };

    const urlInput = h('input', {
      class: 'input',
      id: 'img-url',
      type: 'url',
      placeholder: 'https://example.com/photo.jpg',
      value: initialUrl,
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const capInput = h('input', {
      class: 'input',
      id: 'img-caption',
      type: 'text',
      maxlength: '160',
      placeholder: 'Describe the image (optional)',
      value: initialCaption,
      autocomplete: 'off',
    });
    const errEl = h('div', { class: 'modal-error', id: 'img-error', role: 'alert' });
    const imgEl = h('img', { class: 'image-modal-preview', alt: 'Image preview' });
    const emptyEl = h('div', { class: 'image-modal-empty' }, 'Image preview appears here');
    const preview = h('div', { class: 'image-modal-box' }, imgEl, emptyEl);

    const refresh = () => {
      const url = urlInput.value.trim();
      if (SAFE_IMAGE_URL.test(url)) {
        imgEl.style.display = 'none';
        emptyEl.style.display = 'block';
        emptyEl.textContent = 'Loading preview…';
        imgEl.src = url;
      } else {
        imgEl.removeAttribute('src');
        imgEl.style.display = 'none';
        emptyEl.style.display = 'block';
        emptyEl.textContent = 'Image preview appears here';
      }
    };
    imgEl.addEventListener('load', () => {
      imgEl.style.display = 'block';
      emptyEl.style.display = 'none';
    });
    imgEl.addEventListener('error', () => {
      imgEl.style.display = 'none';
      emptyEl.style.display = 'block';
      emptyEl.textContent = 'Could not load this image — check the URL';
    });
    urlInput.addEventListener('input', () => {
      errEl.textContent = '';
      refresh();
    });

    const submit = () => {
      const url = urlInput.value.trim();
      const caption = capInput.value.replace(/\s+/g, ' ').trim();
      if (!SAFE_IMAGE_URL.test(url)) {
        errEl.textContent = 'Enter a full image URL starting with http:// or https://';
        urlInput.focus();
        return;
      }
      close({ url, caption });
    };

    const form = h(
      'form',
      { class: 'modal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'img-url' }, 'Image URL'), urlInput),
      preview,
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'img-caption' }, 'Caption (optional)'), capInput),
      errEl
    );

    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        onClick: (e) => {
          if (e.target === overlay) close(null);
        },
      },
      h(
        'div',
        { class: 'modal modal-lg' },
        h('h3', { class: 'modal-title' }, title),
        form,
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', id: 'img-cancel', onClick: () => close(null) }, 'Cancel'),
          h('button', { class: 'btn btn-primary', type: 'button', id: 'img-ok', onClick: submit }, confirmLabel)
        )
      )
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    refresh();
    urlInput.focus();
  });
}

// ---------- authentication ----------

function usernameRuleError(username) {
  if (!username) return 'Username is required.';
  if (!USERNAME_PATTERN.test(username)) {
    return 'Username must be 3–32 characters using letters, numbers, dots, dashes or underscores.';
  }
  return '';
}

function passwordRuleError(password, username = '') {
  if (!password) return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one letter and one number.';
  }
  if (username && password.toLowerCase() === username.toLowerCase()) {
    return 'Password must not be the same as the username.';
  }
  if (WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'That password is too common. Choose something less predictable.';
  }
  return '';
}

function passwordStrength(password) {
  if (!password) return 0;
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 1;
  let score = 1;
  if (password.length >= 12) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  return Math.min(score, 3);
}

function renderDbErrorScreen(info) {
  stopIdleTimer();
  root.textContent = '';
  const connection = info.connection || {};
  const errEl = h(
    'div',
    { class: 'auth-error', id: 'auth-error', role: 'alert' },
    info.dbError || 'Could not connect to the database.'
  );

  const uriInput = h('input', {
    class: 'input mono-input',
    id: 'auth-db-uri',
    type: 'text',
    placeholder: 'mongodb://127.0.0.1:27018',
    value: connection.uri || '',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const dbInput = h('input', {
    class: 'input mono-input',
    id: 'auth-db-name',
    type: 'text',
    maxlength: '60',
    placeholder: 'newswepsite',
    value: connection.database || '',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const syncInput = h('input', { type: 'checkbox', id: 'auth-db-sync', checked: true });

  const resultBox = h('div', { class: 'result-box', id: 'auth-db-result', role: 'status', hidden: true });
  const showResult = (kind, title, text) => {
    resultBox.hidden = false;
    resultBox.className = `result-box ${kind}`;
    resultBox.textContent = '';
    resultBox.appendChild(h('b', {}, title));
    resultBox.appendChild(h('span', {}, text));
  };

  const retryBtn = h('button', { class: 'btn btn-ghost', type: 'button', id: 'auth-retry' }, 'Retry current');
  const testBtn = h('button', { class: 'btn btn-ghost', type: 'button', id: 'auth-db-test' }, 'Test');
  const connectBtn = h('button', { class: 'btn btn-primary', type: 'button', id: 'auth-db-connect' }, 'Connect');

  let busy = false;
  const setBusy = (next, label) => {
    busy = next;
    retryBtn.disabled = next;
    testBtn.disabled = next;
    connectBtn.disabled = next;
    connectBtn.textContent = label || 'Connect';
  };

  retryBtn.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    retryBtn.textContent = 'Retrying…';
    let res;
    try {
      res = await window.admin.authReconnect();
    } catch {
      res = { ok: false, error: 'Could not reach the application service.' };
    }
    retryBtn.textContent = 'Retry current';
    setBusy(false);
    if (res.ok && res.data.dbConnected) {
      renderAuth(res.data);
      return;
    }
    showResult('error', 'Database is still unavailable', (res.ok ? res.data.dbError : res.error) || 'Could not connect to the database.');
  });

  testBtn.addEventListener('click', async () => {
    if (busy) return;
    resultBox.hidden = true;
    setBusy(true);
    testBtn.textContent = 'Testing…';
    let res;
    try {
      res = await window.admin.authTestConnection({ uri: uriInput.value, database: dbInput.value });
    } catch {
      res = { ok: false, error: 'Could not reach the application service.' };
    }
    testBtn.textContent = 'Test';
    setBusy(false);
    if (!res.ok) {
      showResult('error', 'Connection failed', res.error || 'Could not connect to that database.');
      return;
    }
    const d = res.data;
    showResult(
      'success',
      'Connection successful',
      `Reached MongoDB ${d.version ? `v${d.version}` : ''} · database “${d.database}” contains ${numberFmt.format(d.articles)} article${d.articles === 1 ? '' : 's'} in ${d.collections} collection${d.collections === 1 ? '' : 's'}. Press Connect to use it.`
    );
  });

  const runConnect = async (event) => {
    if (event) event.preventDefault();
    if (busy) return;
    resultBox.hidden = true;
    setBusy(true, 'Connecting…');
    let res;
    try {
      res = await window.admin.authConnect({ uri: uriInput.value, database: dbInput.value, syncServerEnv: syncInput.checked });
    } catch {
      res = { ok: false, error: 'Could not reach the application service.' };
    }
    setBusy(false);
    if (!res?.ok) {
      showResult('error', 'Could not connect', res?.error || 'Could not connect to that database.');
      return;
    }
    if (!res.data.dbConnected) {
      showResult('error', 'Could not connect', res.data.dbError || 'Could not connect to that database.');
      return;
    }
    if (res.data.envUpdated) {
      toast('server/.env was updated. Sign in as administrator to update the running website server automatically.', 'info');
    }
    renderAuth(res.data);
  };
  connectBtn.addEventListener('click', () => runConnect());

  const form = h(
    'form',
    { class: 'auth-form', id: 'auth-db-form', novalidate: true, onSubmit: runConnect },
    h(
      'div',
      { class: 'auth-field' },
      h('label', { for: 'auth-db-uri' }, 'New database link (Connection URI)'),
      uriInput,
      h(
        'p',
        { class: 'auth-hint' },
        'e.g. mongodb://127.0.0.1:27018 for local MongoDB, or mongodb+srv://user:pass@host/db for Atlas.'
      )
    ),
    h('div', { class: 'auth-field' }, h('label', { for: 'auth-db-name' }, 'Database name'), dbInput),
    h(
      'label',
      { class: 'check-row', for: 'auth-db-sync' },
      syncInput,
      h(
        'span',
        {},
        h('b', {}, "Also update the website's server/.env"),
        h('small', {}, 'Rewrites only the MONGODB_URI line so the API server connects to the same database. The running website server is updated automatically when you sign in as administrator on the new database.')
      )
    ),
    h('div', { class: 'auth-db-actions' }, retryBtn, testBtn, connectBtn),
    resultBox
  );

  root.appendChild(
    h(
      'div',
      { class: 'auth-screen' },
      h(
        'div',
        { class: 'auth-panel auth-panel-single auth-panel-db' },
        h(
          'div',
          { class: 'auth-card' },
          h('h2', { class: 'auth-title' }, 'Database unavailable'),
          h(
            'p',
            { class: 'auth-sub' },
            'Could not connect to the current database. Make sure MongoDB is running (check it in MongoDB Compass) and retry, or enter a different connection link below.'
          ),
          errEl,
          form,
          h(
            'p',
            { class: 'auth-foot' },
            h('span', { class: 'auth-foot-dot', 'aria-hidden': 'true' }),
            'Local MongoDB is managed with MongoDB Compass · connection is set in server/.env or from this screen'
          )
        )
      )
    )
  );
  retryBtn.focus();
}

function renderAuth(info = {}) {
  stopIdleTimer();
  root.textContent = '';
  if (info.dbConnected === false) {
    renderDbErrorScreen(info);
    return;
  }
  const needsSetup = Boolean(info.needsSetup);
  const levelLabels = ['', 'Weak', 'Good', 'Strong'];

  const usernameInput = h('input', {
    class: 'input',
    id: 'auth-username',
    type: 'text',
    name: 'username',
    maxlength: '32',
    autocomplete: 'username',
    autocapitalize: 'none',
    spellcheck: 'false',
    placeholder: needsSetup ? 'Choose a username' : 'Username',
    value: info.username || '',
  });
  const passwordInput = h('input', {
    class: 'input',
    id: 'auth-password',
    type: 'password',
    name: 'password',
    maxlength: '128',
    autocomplete: needsSetup ? 'new-password' : 'current-password',
    placeholder: needsSetup ? 'Create a strong password' : 'Password',
  });
  let confirmInput = null;
  let strengthEl = null;
  let strengthBars = [];
  let strengthLabel = null;

  if (needsSetup) {
    confirmInput = h('input', {
      class: 'input',
      id: 'auth-confirm',
      type: 'password',
      name: 'confirm',
      maxlength: '128',
      autocomplete: 'new-password',
      placeholder: 'Repeat the password',
    });
    strengthBars = [0, 1, 2].map(() => h('span', {}));
    strengthLabel = h('span', { class: 'strength-label' }, '');
    strengthEl = h('div', { class: 'strength', id: 'auth-strength', dataset: { level: '0' } }, h('div', { class: 'strength-bars' }, strengthBars), strengthLabel);
    passwordInput.addEventListener('input', () => {
      const level = passwordStrength(passwordInput.value);
      strengthEl.dataset.level = String(level);
      strengthLabel.textContent = levelLabels[level];
    });
  }

  const errorEl = h('div', { class: 'auth-error', id: 'auth-error', role: 'alert' }, info.bootError || (info.locked ? `Too many failed attempts. Try again in ${info.lockedRemaining || 60}s.` : ''));
  const submitBtn = h('button', { class: 'btn btn-primary auth-submit', type: 'submit', id: 'auth-submit' }, needsSetup ? 'Create account' : 'Sign in');

  const fields = [
    h('div', { class: 'auth-field' }, h('label', { for: 'auth-username' }, 'Username'), usernameInput),
    h(
      'div',
      { class: 'auth-field' },
      h('label', { for: 'auth-password' }, 'Password'),
      passwordInput,
      needsSetup ? strengthEl : null
    ),
  ];
  if (needsSetup) {
    fields.push(
      h('div', { class: 'auth-field' }, h('label', { for: 'auth-confirm' }, 'Confirm password'), confirmInput),
      h('p', { class: 'auth-hint' }, PASSWORD_HINT)
    );
  }

  let busy = false;
  const setBusy = (value) => {
    busy = value;
    submitBtn.disabled = value;
    submitBtn.textContent = value ? (needsSetup ? 'Creating account…' : 'Signing in…') : needsSetup ? 'Create account' : 'Sign in';
  };

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    errorEl.textContent = '';
    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    if (needsSetup) {
      const ruleError = usernameRuleError(username) || passwordRuleError(password, username);
      if (ruleError) {
        errorEl.textContent = ruleError;
        passwordInput.focus();
        return;
      }
      if (password !== confirmInput.value) {
        errorEl.textContent = 'Passwords do not match.';
        confirmInput.focus();
        return;
      }
    } else if (!username || !password) {
      errorEl.textContent = 'Enter your username and password.';
      (username ? passwordInput : usernameInput).focus();
      return;
    }

    setBusy(true);
    let res;
    try {
      res = needsSetup
        ? await window.admin.setupAccount({ username, password })
        : await window.admin.login({ username, password });
    } catch {
      res = { ok: false, error: 'Could not reach the application service.' };
    }
    setBusy(false);

    if (!res || !res.ok) {
      errorEl.textContent = res?.error || 'Something went wrong. Try again.';
      passwordInput.value = '';
      if (confirmInput) confirmInput.value = '';
      passwordInput.focus();
      return;
    }

    state.user = res.data?.user || null;
    state.username = res.data?.user?.username || username;
    root.textContent = '';
    bootApp();
  };

  const form = h(
    'form',
    { class: 'auth-form', id: 'auth-form', novalidate: true, onSubmit: submit },
    fields,
    errorEl,
    submitBtn
  );

  const points = [
    'Passwords stored in the database as salted scrypt hashes',
    'Administrators manage users, roles and article approvals',
    'Auto-locks after 15 minutes of inactivity',
  ];

  const panel = h(
    'div',
    { class: 'auth-panel' },
    h(
      'div',
      { class: 'auth-side' },
      h(
        'div',
        { class: 'auth-brand' },
        h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'N'),
        h('div', {}, h('div', { class: 'auth-brand-name' }, 'NewsPulse'), h('div', { class: 'auth-brand-sub' }, 'Studio · Local Admin'))
      ),
      h(
        'div',
        {},
        h('h1', { class: 'auth-side-title' }, needsSetup ? 'Protect your newsroom.' : 'Welcome back.'),
        h(
          'p',
          { class: 'auth-side-text' },
          needsSetup
            ? 'Create the first administrator account for this newsroom. It is saved in the database with a hashed password.'
            : 'Sign in with your account. Administrators manage articles, users and the database; writers submit articles for approval.'
        )
      ),
      h('ul', { class: 'auth-points' }, points.map((text) => h('li', {}, h('span', { class: 'auth-point-dot', 'aria-hidden': 'true' }), text)))
    ),
    h(
      'div',
      { class: 'auth-card' },
      h('h2', { class: 'auth-title' }, needsSetup ? 'Create admin account' : 'Sign in'),
      h(
        'p',
        { class: 'auth-sub' },
        needsSetup
          ? 'Choose a username and a strong password for the administrator. You can add writers and other administrators later from the Users page.'
          : info.username
            ? `Account: ${info.username}`
            : 'Enter your credentials to unlock the studio.'
      ),
      form,
      h(
        'p',
        { class: 'auth-foot' },
        h('span', { class: 'auth-foot-dot', 'aria-hidden': 'true' }),
        needsSetup ? 'Stored in your database · hashed with scrypt' : 'Protected workspace · NewsPulse Studio'
      )
    )
  );

  const screen = h('div', { class: 'auth-screen' }, panel);
  root.appendChild(screen);
  (needsSetup ? usernameInput : info.username ? passwordInput : usernameInput).focus();
}

function renderBootError(message) {
  stopIdleTimer();
  root.textContent = '';
  root.appendChild(
    h(
      'div',
      { class: 'auth-screen' },
      h(
        'div',
        { class: 'auth-panel auth-panel-single' },
        h(
          'div',
          { class: 'auth-card' },
          h('h2', { class: 'auth-title' }, 'Unable to start'),
          h('p', { class: 'auth-sub' }, 'The app could not read its security state.'),
          h('div', { class: 'auth-error', role: 'alert' }, message),
          h('button', { class: 'btn btn-primary auth-submit', type: 'button', id: 'auth-retry', onClick: () => init() }, 'Try again')
        )
      )
    )
  );
}

let idleTimer = null;
let idleBound = false;

function stopIdleTimer() {
  clearTimeout(idleTimer);
  idleTimer = null;
}

function resetIdleTimer() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    lockApp();
  }, IDLE_LOCK_MS);
}

async function lockApp() {
  stopIdleTimer();
  try {
    await window.admin.lock();
  } catch {
    // reload still clears the UI and main keeps its own locked state
  }
  location.reload();
}

function changePasswordModal() {
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
    };

    const currentInput = h('input', { class: 'input', id: 'cp-current', type: 'password', maxlength: '128', autocomplete: 'current-password' });
    const newInput = h('input', { class: 'input', id: 'cp-new', type: 'password', maxlength: '128', autocomplete: 'new-password' });
    const confirmInput = h('input', { class: 'input', id: 'cp-confirm', type: 'password', maxlength: '128', autocomplete: 'new-password' });
    const errEl = h('div', { class: 'modal-error', id: 'cp-error', role: 'alert' });
    const okBtn = h('button', { class: 'btn btn-primary', type: 'button', id: 'cp-ok' }, 'Update password');
    let busy = false;

    const submit = async () => {
      if (busy) return;
      errEl.textContent = '';
      const current = currentInput.value;
      const next = newInput.value;
      if (!current) {
        errEl.textContent = 'Enter your current password.';
        currentInput.focus();
        return;
      }
      const ruleError = passwordRuleError(next, state.username);
      if (ruleError) {
        errEl.textContent = ruleError;
        newInput.focus();
        return;
      }
      if (next !== confirmInput.value) {
        errEl.textContent = 'New passwords do not match.';
        confirmInput.focus();
        return;
      }
      if (next === current) {
        errEl.textContent = 'New password must be different from the current one.';
        newInput.focus();
        return;
      }
      busy = true;
      okBtn.disabled = true;
      okBtn.textContent = 'Updating…';
      const res = await window.admin.changePassword({ currentPassword: current, newPassword: next });
      busy = false;
      okBtn.disabled = false;
      okBtn.textContent = 'Update password';
      if (!res.ok) {
        errEl.textContent = res.error || 'Could not update the password.';
        currentInput.value = '';
        currentInput.focus();
        return;
      }
      toast('Password updated', 'success');
      close(true);
    };
    okBtn.addEventListener('click', () => submit());

    const form = h(
      'form',
      { class: 'modal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'cp-current' }, 'Current password'), currentInput),
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'cp-new' }, 'New password'), newInput, h('p', { class: 'auth-hint' }, PASSWORD_HINT)),
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'cp-confirm' }, 'Confirm new password'), confirmInput),
      errEl
    );

    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Change password',
        onClick: (e) => {
          if (e.target === overlay) close(false);
        },
      },
      h('div', { class: 'modal modal-lg' }, h('h3', { class: 'modal-title' }, 'Change password'), form, h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', id: 'cp-cancel', onClick: () => close(false) }, 'Cancel'),
        okBtn
      ))
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    currentInput.focus();
  });
}

function serverVerifyModal() {
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
    };

    const passwordInput = h('input', { class: 'input', id: 'sv-password', type: 'password', maxlength: '128', autocomplete: 'current-password' });
    const errEl = h('div', { class: 'modal-error', id: 'sv-error', role: 'alert' });
    const okBtn = h('button', { class: 'btn btn-primary', type: 'button', id: 'sv-ok' }, 'Verify & continue');
    let busy = false;

    const submit = async () => {
      if (busy) return;
      errEl.textContent = '';
      const password = passwordInput.value;
      if (!password) {
        errEl.textContent = 'Enter your administrator password.';
        passwordInput.focus();
        return;
      }
      busy = true;
      okBtn.disabled = true;
      okBtn.textContent = 'Verifying…';
      let res;
      try {
        res = await window.admin.serverVerify({ password });
      } catch {
        res = { ok: false, error: 'Could not reach the application service.' };
      }
      busy = false;
      okBtn.disabled = false;
      okBtn.textContent = 'Verify & continue';
      if (!res.ok) {
        errEl.textContent = res.error || 'Could not verify administrator on the website server.';
        passwordInput.value = '';
        passwordInput.focus();
        return;
      }
      state.serverStatus = res.data;
      close(true);
    };
    okBtn.addEventListener('click', () => submit());

    const form = h(
      'form',
      { class: 'modal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
      h('p', { class: 'auth-hint' }, 'Enter your administrator password to authorize this change on the running website server. The server only accepts an active administrator account from its current database.'),
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'sv-password' }, 'Administrator password'), passwordInput),
      errEl
    );

    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Verify administrator',
        onClick: (e) => {
          if (e.target === overlay) close(false);
        },
      },
      h('div', { class: 'modal modal-lg' }, h('h3', { class: 'modal-title' }, 'Verify administrator'), form, h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', id: 'sv-cancel', onClick: () => close(false) }, 'Cancel'),
        okBtn
      ))
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    passwordInput.focus();
  });
}

function renderAccount() {
  const card = els.accountCard;
  if (!card) return;
  card.textContent = '';
  const username = state.username || 'admin';
  card.appendChild(
    h(
      'div',
      { class: 'account-id' },
      h('span', { class: 'account-avatar', 'aria-hidden': 'true' }, username.slice(0, 1).toUpperCase()),
      h(
        'div',
        { class: 'account-meta' },
        h('div', { class: 'account-name', id: 'account-name', title: username }, username),
        h('div', { class: 'account-role' }, isAdmin() ? 'Administrator' : 'User · Writer')
      )
    )
  );
  card.appendChild(
    h(
      'div',
      { class: 'account-actions' },
      h('button', { class: 'btn-side account-btn', type: 'button', id: 'change-password', onClick: () => changePasswordModal() }, 'Change password'),
      h('button', { class: 'btn-side account-btn account-lock', type: 'button', id: 'lock-app', title: 'Lock the app', onClick: () => lockApp() }, 'Lock')
    )
  );
}

// ---------- shell ----------

function buildShell() {
  root.textContent = '';
  const navItems = isAdmin() ? ADMIN_NAV_ITEMS : USER_NAV_ITEMS;
  const navButtons = navItems.map((item) =>
    h(
      'button',
      { class: 'nav-item', type: 'button', dataset: { nav: item.key }, onClick: () => onNav(item.key) },
      svgIcon(item.icon),
      h('span', {}, item.label),
      item.key === 'list' ? h('span', { class: 'nav-count', id: 'nav-count' }, '–') : null
    )
  );

  els.navButtons = navButtons;
  els.dbCard = isAdmin() ? h('div', { class: 'db-card', id: 'db-card' }) : null;
  els.accountCard = h('div', { class: 'account-card', id: 'account-card' });
  els.viewRoot = h('div', { class: 'view-root' });
  els.main = h('main', { class: 'main' }, els.viewRoot);

  const sidebar = h(
    'aside',
    { class: 'sidebar' },
    h(
      'div',
      { class: 'brand' },
      h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'N'),
      h(
        'div',
        {},
        h('div', { class: 'brand-name' }, 'NewsPulse'),
        h('div', { class: 'brand-sub' }, 'Studio · Local Admin')
      )
    ),
    h('nav', { class: 'nav', 'aria-label': 'Main' }, h('div', { class: 'nav-label' }, 'Workspace'), navButtons),
    h('div', { class: 'sidebar-spacer' }),
    els.dbCard,
    h(
      'button',
      { class: 'btn-side', type: 'button', id: 'open-site', onClick: () => openSite(state.siteUrl) },
      svgIcon('external', 15),
      'Open website'
    ),
    els.accountCard
  );

  root.appendChild(h('div', { class: 'app' }, sidebar, els.main));
  renderSidebarActive();
  renderStatus();
  renderAccount();
}

function renderSidebarActive() {
  for (const btn of els.navButtons || []) {
    const key = btn.dataset.nav;
    let active = false;
    if (key === 'list') active = state.view === 'list';
    else if (key === 'new') active = state.view === 'editor' && !state.editor?.id;
    else if (key === 'users') active = state.view === 'users';
    else if (key === 'database') active = state.view === 'database';
    btn.classList.toggle('active', active);
  }
}

async function openSite(url) {
  const res = await window.admin.openExternal(url);
  if (!res.ok) toast(res.error, 'error');
}

// ---------- status ----------

function renderStatus() {
  const st = state.status;
  if (st?.connected) {
    const count = document.getElementById('nav-count');
    if (count) count.textContent = String(st.articles);
  }
  const card = els.dbCard;
  if (!card) return;
  card.textContent = '';
  const manageBtn = () =>
    h('button', { class: 'db-manage', type: 'button', id: 'db-manage', onClick: () => openDatabaseView() }, 'Manage connection →');

  if (!st) {
    card.appendChild(
      h('div', { class: 'db-head' }, h('span', { class: 'db-dot' }), state.booting ? 'Connecting to database…' : 'Database offline')
    );
    card.appendChild(manageBtn());
    return;
  }

  if (!st.connected) {
    card.appendChild(h('div', { class: 'db-head' }, h('span', { class: 'db-dot offline' }), 'Database offline'));
    card.appendChild(h('p', { class: 'db-error' }, st.error || 'Could not reach MongoDB.'));
    card.appendChild(manageBtn());
    return;
  }

  card.appendChild(h('div', { class: 'db-head' }, h('span', { class: 'db-dot online' }), 'Database connected'));
  card.appendChild(
    h(
      'div',
      { class: 'db-row' },
      h('b', {}, `MongoDB ${st.version ? `v${st.version}` : 'local'}`),
      ` · ${st.uri}`
    )
  );
  card.appendChild(
    h(
      'div',
      { class: 'db-row' },
      h('b', {}, st.database),
      ` · ${st.articles} article${st.articles === 1 ? '' : 's'} · ${st.categories} categories · ${st.featured} featured`
    )
  );
  card.appendChild(manageBtn());

  const count = document.getElementById('nav-count');
  if (count) count.textContent = String(st.articles);
}

function applyBootstrap(res) {
  state.booting = false;
  if (!ensureSession(res)) return;
  if (res.ok) {
    state.status = res.data.status;
    state.categories = res.data.categories;
    if (res.data.settings) state.settings = res.data.settings;
    if (res.data.user) {
      state.user = res.data.user;
      state.username = res.data.user.username;
      renderAccount();
    }
  } else {
    state.status = { connected: false, error: res.error };
  }
  renderStatus();
}

async function loadBootstrap() {
  const res = await window.admin.bootstrap();
  applyBootstrap(res);
}

// ---------- navigation ----------

function onNav(key) {
  if (key === 'list') {
    state.view = 'list';
    renderSidebarActive();
    renderListView();
    loadList();
  } else if (key === 'new') {
    openEditor(null);
  } else if (key === 'users') {
    if (isAdmin()) openUsersView();
  } else if (key === 'database') {
    if (isAdmin()) openDatabaseView();
  }
}

// ---------- list view ----------

function renderListView() {
  const viewRoot = els.viewRoot;
  viewRoot.textContent = '';

  const subtitle = h('p', { class: 'view-sub', id: 'list-subtitle' }, state.list ? '' : 'Loading…');
  els.listSubtitle = subtitle;

  const header = h(
    'header',
    { class: 'view-header' },
    h('div', {}, h('h1', { class: 'view-title' }, isAdmin() ? 'Articles' : 'My articles'), subtitle),
    h(
      'button',
      { class: 'btn btn-primary', type: 'button', id: 'new-article-btn', onClick: () => openEditor(null) },
      svgIcon('plus', 16),
      isAdmin() ? 'New article' : 'Write article'
    )
  );

  const searchInput = h('input', {
    class: 'input search-input',
    id: 'list-search',
    type: 'search',
    placeholder: 'Search by title, author, tag…',
    value: state.filters.q,
    'aria-label': 'Search articles',
  });
  let debounce;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      state.filters.q = searchInput.value;
      state.filters.page = 1;
      loadList();
    }, 200);
  });

  const categorySelect = h(
    'select',
    { class: 'input', id: 'list-category', 'aria-label': 'Filter by category' },
    h('option', { value: '' }, 'All categories'),
    state.categories.map((c) =>
      h('option', { value: c.name, selected: c.name === state.filters.category }, `${c.name} (${c.count})`)
    )
  );
  categorySelect.addEventListener('change', () => {
    state.filters.category = categorySelect.value;
    state.filters.page = 1;
    loadList();
  });

  const sortSelect = h(
    'select',
    { class: 'input', id: 'list-sort', 'aria-label': 'Sort articles' },
    SORTS.map(([value, label]) => h('option', { value, selected: value === state.filters.sort }, label))
  );
  sortSelect.addEventListener('change', () => {
    state.filters.sort = sortSelect.value;
    state.filters.page = 1;
    loadList();
  });

  const statusSelect = h(
    'select',
    { class: 'input', id: 'list-status', 'aria-label': 'Filter by status' },
    STATUS_FILTERS.map(([value, label]) => h('option', { value, selected: value === state.filters.status }, label))
  );
  statusSelect.addEventListener('change', () => {
    state.filters.status = statusSelect.value;
    state.filters.page = 1;
    loadList();
  });

  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('div', { class: 'search-wrap' }, svgIcon('search', 17), searchInput),
    categorySelect,
    statusSelect,
    sortSelect
  );

  els.listBody = h('div', { class: 'list-body', id: 'list-body' });
  viewRoot.appendChild(header);
  viewRoot.appendChild(h('section', { class: 'panel' }, toolbar, els.listBody));
  renderListBody();
  updateListSubtitle();
}

function updateListSubtitle() {
  if (!els.listSubtitle) return;
  const list = state.list;
  if (!list) {
    els.listSubtitle.textContent = state.listLoading ? 'Loading…' : '';
    return;
  }
  const total = list.total;
  const parts = [`${numberFmt.format(total)} article${total === 1 ? '' : 's'}`];
  if (state.filters.q) parts.push(`matching “${state.filters.q}”`);
  if (state.filters.category) parts.push(`in ${state.filters.category}`);
  const statusLabel = STATUS_FILTERS.find(([value]) => value === state.filters.status)?.[1];
  if (state.filters.status && statusLabel) parts.push(`· ${statusLabel.toLowerCase()}`);
  els.listSubtitle.textContent = parts.join(' ');
}

async function loadList() {
  state.listLoading = true;
  state.listError = '';
  renderListBody();
  updateListSubtitle();

  const res = await window.admin.list({ ...state.filters });
  state.listLoading = false;
  if (!ensureSession(res)) return;
  if (!res.ok) {
    state.listError = res.error;
    state.list = null;
  } else {
    state.list = res.data;
    state.filters.page = res.data.page;
  }
  if (els.listBody) {
    renderListBody();
    updateListSubtitle();
  }
  if (!res.ok && state.status?.connected) {
    loadBootstrap();
  }
}

function buildSkeletonRows(count = 6) {
  return Array.from({ length: count }, () =>
    h(
      'div',
      { class: 'skeleton-row', 'aria-hidden': 'true' },
      h('div', { class: 'sk sk-thumb' }),
      h(
        'div',
        {},
        h('div', { class: 'sk sk-line w-70' }),
        h('div', { class: 'sk sk-line w-90' }),
        h('div', { class: 'sk sk-line w-45' })
      )
    )
  );
}

function stateBox({ icon = 'alert', title, text, actions = [] }) {
  return h(
    'div',
    { class: 'state-box' },
    h('div', { class: 'state-icon' }, svgIcon(icon, 22)),
    h('h3', {}, title),
    h('p', {}, text),
    actions.length ? h('div', { class: 'state-actions' }, actions) : null
  );
}

function renderListBody() {
  const body = els.listBody;
  if (!body) return;
  body.textContent = '';

  if (state.listLoading) {
    append(body, buildSkeletonRows());
    return;
  }

  if (state.listError) {
    const offline = !state.status?.connected;
    body.appendChild(
      stateBox({
        title: offline ? 'Database is offline' : 'Could not load articles',
        text: offline ? state.status?.error || state.listError : state.listError,
        actions: [
          h(
            'button',
            { class: 'btn btn-primary', type: 'button', onClick: () => (offline ? openDatabaseView() : loadList()) },
            offline ? 'Open database settings' : 'Try again'
          ),
        ],
      })
    );
    return;
  }

  const list = state.list;
  if (!list || !list.items.length) {
    const hasFilters = Boolean(state.filters.q || state.filters.category || state.filters.status);
    body.appendChild(
      stateBox({
        icon: 'doc',
        title: 'No articles found',
        text: hasFilters
          ? 'Nothing matches your current search and filters. Try clearing them.'
          : isAdmin()
            ? 'The database is empty. Write your first article to get started.'
            : 'You have not written any articles yet. Start your first one and submit it for approval.',
        actions: hasFilters
          ? [
              h(
                'button',
                {
                  class: 'btn btn-ghost',
                  type: 'button',
                  onClick: () => {
                    state.filters = { q: '', category: '', sort: state.filters.sort, status: '', page: 1 };
                    renderListView();
                    loadList();
                  },
                },
                'Clear filters'
              ),
              h('button', { class: 'btn btn-primary', type: 'button', onClick: () => openEditor(null) }, isAdmin() ? 'New article' : 'Write article'),
            ]
          : [
              h(
                'button',
                { class: 'btn btn-primary', type: 'button', onClick: () => openEditor(null) },
                isAdmin() ? 'New article' : 'Write article'
              ),
            ],
      })
    );
    return;
  }

  for (const item of list.items) body.appendChild(articleRow(item));

  if (list.pages > 1) {
    body.appendChild(
      h(
        'div',
        { class: 'pager' },
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            type: 'button',
            id: 'pager-prev',
            disabled: list.page <= 1,
            onClick: () => {
              state.filters.page = list.page - 1;
              loadList();
            },
          },
          '← Previous'
        ),
        h('span', { class: 'pager-info' }, `Page ${list.page} of ${list.pages}`),
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            type: 'button',
            id: 'pager-next',
            disabled: list.page >= list.pages,
            onClick: () => {
              state.filters.page = list.page + 1;
              loadList();
            },
          },
          'Next →'
        )
      )
    );
  }
}

function buildThumb(item) {
  const box = h('div', { class: 'row-thumb' });
  const fallback = () => {
    box.classList.add('placeholder');
    box.textContent = (item.title || '?').trim().charAt(0).toUpperCase() || '?';
  };
  if (item.image) {
    const img = h('img', { src: item.image, alt: '', loading: 'lazy' });
    img.addEventListener('error', () => {
      img.remove();
      fallback();
    });
    box.appendChild(img);
  } else {
    fallback();
  }
  return box;
}

function statusBadges(item) {
  const badges = [];
  if (item.status === 'pending') badges.push(h('span', { class: 'badge badge-pending' }, 'Pending approval'));
  else if (item.status === 'rejected') badges.push(h('span', { class: 'badge badge-rejected' }, 'Rejected'));
  if (item.pendingRevision) badges.push(h('span', { class: 'badge badge-pending' }, 'Changes pending'));
  else if (item.rejectionReason && (item.status === 'published' || !item.status)) {
    badges.push(h('span', { class: 'badge badge-rejected' }, 'Changes rejected'));
  }
  return badges;
}

function articleRow(item) {
  const admin = isAdmin();
  const live = item.status !== 'pending' && item.status !== 'rejected';
  const needsReview = item.status === 'pending' || Boolean(item.pendingRevision);
  const actions = [
    h('button', { class: 'btn btn-sm btn-ghost', type: 'button', dataset: { action: 'edit' }, onClick: () => openEditor(item.id) }, 'Edit'),
  ];
  if (admin && needsReview) {
    actions.push(h('button', { class: 'btn btn-sm btn-primary', type: 'button', dataset: { action: 'approve' }, onClick: () => approveArticle(item) }, 'Approve'));
    actions.push(h('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', dataset: { action: 'reject' }, onClick: () => rejectArticle(item) }, 'Reject'));
  }
  if (live) {
    actions.push(
      h(
        'button',
        {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          title: `Open on website (${state.siteUrl})`,
          dataset: { action: 'view' },
          onClick: () => openSite(`${state.siteUrl}/article/${encodeURIComponent(item.slug)}`),
        },
        'View ↗'
      )
    );
  }
  if (admin) {
    actions.push(
      h('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', dataset: { action: 'delete' }, onClick: () => deleteArticle(item) }, 'Delete')
    );
  }
  return h(
    'article',
    { class: 'row', dataset: { id: item.id, slug: item.slug, status: item.status || 'published' } },
    buildThumb(item),
    h(
      'div',
      { class: 'row-main' },
      h(
        'button',
        { class: 'row-title', type: 'button', title: 'Edit article', dataset: { action: 'edit' }, onClick: () => openEditor(item.id) },
        item.title
      ),
      h('p', { class: 'row-summary' }, item.summary),
      h(
        'div',
        { class: 'row-meta' },
        h('span', { class: 'badge' }, item.category),
        statusBadges(item),
        item.featured ? h('span', { class: 'badge badge-featured' }, '★ Featured') : null,
        h('span', {}, item.author),
        h('span', { class: 'dot' }),
        h('span', {}, formatDate(item.publishedAt)),
        h('span', { class: 'dot' }),
        h('span', {}, `${compactFmt.format(item.views)} views`),
        admin && item.submittedBy && item.status !== 'published'
          ? h('span', { class: 'dot' })
          : null,
        admin && item.submittedBy && item.status !== 'published'
          ? h('span', {}, `submitted by ${item.submittedBy}`)
          : null
      )
    ),
    h('div', { class: 'row-actions' }, actions)
  );
}

function rejectReasonModal({ title, hint }) {
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };
    const reasonInput = h('textarea', {
      class: 'input summary-input',
      id: 'reject-reason',
      maxlength: '300',
      placeholder: 'Explain what needs to change (optional)',
    });
    const submit = () => close({ reason: reasonInput.value.replace(/\s+/g, ' ').trim() });
    const form = h(
      'form',
      { class: 'modal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'reject-reason' }, 'Reason (optional)'), reasonInput),
      h('p', { class: 'field-hint' }, hint || 'The writer sees this message when they open the article.'),
      h('div', { class: 'modal-error', id: 'reject-error', role: 'alert' })
    );
    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        onClick: (e) => {
          if (e.target === overlay) close(null);
        },
      },
      h(
        'div',
        { class: 'modal modal-lg' },
        h('h3', { class: 'modal-title' }, title),
        form,
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', id: 'reject-cancel', onClick: () => close(null) }, 'Cancel'),
          h('button', { class: 'btn btn-danger', type: 'button', id: 'reject-confirm', onClick: submit }, 'Reject')
        )
      )
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    reasonInput.focus();
  });
}

async function approveArticle(item, refresh = true) {
  if (!isAdmin()) return false;
  const isRevision = Boolean(item.pendingRevision);
  const restores = item.status === 'rejected';
  const ok = await confirmModal({
    title: isRevision ? 'Approve submitted changes?' : restores ? 'Approve and publish again?' : 'Approve and publish?',
    message: isRevision
      ? `The submitted changes to “${item.title}” will replace the live article on the website.`
      : `“${item.title}” will be published on the website.`,
    confirmLabel: 'Approve',
  });
  if (!ok) return false;
  const res = await window.admin.approve(item.id);
  if (!ensureSession(res)) return false;
  if (!res.ok) {
    toast(res.error, 'error');
    return false;
  }
  toast(isRevision ? 'Changes approved and published' : 'Article approved and published', 'success');
  await loadBootstrap();
  if (refresh && state.view === 'list') loadList();
  return true;
}

async function rejectArticle(item, refresh = true) {
  if (!isAdmin()) return false;
  const isRevision = Boolean(item.pendingRevision);
  const result = await rejectReasonModal({
    title: isRevision ? 'Reject submitted changes' : 'Reject article',
    hint: isRevision
      ? 'The pending changes are discarded and the live article stays exactly as it is. The writer sees this reason.'
      : 'The article stays hidden from the website. The writer can edit it and resubmit. The writer sees this reason.',
  });
  if (!result) return false;
  const res = await window.admin.reject({ id: item.id, reason: result.reason });
  if (!ensureSession(res)) return false;
  if (!res.ok) {
    toast(res.error, 'error');
    return false;
  }
  toast(isRevision ? 'Changes rejected — live article kept' : 'Article rejected', 'success');
  await loadBootstrap();
  if (refresh && state.view === 'list') loadList();
  return true;
}

async function deleteArticle(item) {
  if (!isAdmin()) return;
  const ok = await confirmModal({
    title: 'Delete this article?',
    message: `“${item.title}” will be permanently removed from the database. This cannot be undone.`,
    confirmLabel: 'Delete article',
    danger: true,
  });
  if (!ok) return;
  const res = await window.admin.remove(item.id);
  if (!ensureSession(res)) return;
  if (!res.ok) {
    toast(res.error, 'error');
    return;
  }
  toast('Article deleted', 'success');
  await loadBootstrap();
  if (state.view === 'list') loadList();
}

// ---------- users view (administrators only) ----------

async function openUsersView() {
  if (!isAdmin()) return;
  state.view = 'users';
  renderSidebarActive();
  renderUsersView();
  els.main.scrollTop = 0;
  await loadUsers();
}

function renderUsersView() {
  const viewRoot = els.viewRoot;
  viewRoot.textContent = '';
  const header = h(
    'header',
    { class: 'view-header' },
    h(
      'div',
      {},
      h('h1', { class: 'view-title' }, 'Users'),
      h('p', { class: 'view-sub' }, 'Create accounts, change roles and control who can review and publish articles.')
    ),
    h(
      'button',
      { class: 'btn btn-primary', type: 'button', id: 'add-user-btn', onClick: () => openAddUserModal() },
      svgIcon('plus', 16),
      'Add user'
    )
  );
  els.usersBody = h('div', { class: 'users-body', id: 'users-body' });
  viewRoot.appendChild(header);
  viewRoot.appendChild(
    h(
      'section',
      { class: 'panel' },
      h(
        'div',
        { class: 'callout' },
        h('b', {}, 'Roles & permissions'),
        h(
          'p',
          {},
          'Administrators review and publish submitted articles, edit or delete any article, manage users and change database settings. Users can write new articles and edit only their own articles — every submission, and every change to a published article, needs administrator approval before it appears on the website.'
        )
      ),
      els.usersBody
    )
  );
  renderUsersBody();
}

function renderUsersBody() {
  const body = els.usersBody;
  if (!body) return;
  body.textContent = '';
  if (state.usersLoading) {
    body.appendChild(h('p', { class: 'overview-loading' }, 'Loading users…'));
    return;
  }
  if (state.usersError) {
    body.appendChild(
      stateBox({
        title: 'Could not load users',
        text: state.usersError,
        actions: [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => loadUsers() }, 'Try again')],
      })
    );
    return;
  }
  const users = state.users || [];
  if (!users.length) {
    body.appendChild(h('p', { class: 'overview-loading' }, 'No users yet.'));
    return;
  }
  body.appendChild(
    h(
      'div',
      { class: 'users-table-wrap' },
      h(
        'table',
        { class: 'users-table', id: 'users-table' },
        h(
          'thead',
          {},
          h('tr', {}, ['User', 'Role', 'Status', 'Last sign-in', 'Actions'].map((label) => h('th', {}, label)))
        ),
        h('tbody', { id: 'users-tbody' }, users.map(userRow))
      )
    )
  );
}

function userRow(user) {
  const self = user.id === state.currentUserId;
  const roleSelect = h(
    'select',
    {
      class: 'input input-sm user-role',
      dataset: { userId: user.id },
      disabled: self,
      title: self ? 'You cannot change your own role' : 'Change role',
      'aria-label': `Role for ${user.username}`,
    },
    h('option', { value: 'user', selected: user.role === 'user' }, 'User'),
    h('option', { value: 'admin', selected: user.role === 'admin' }, 'Administrator')
  );
  roleSelect.addEventListener('change', () => changeUserRole(user, roleSelect.value));

  const actions = [
    h('button', { class: 'btn btn-sm btn-ghost', type: 'button', dataset: { action: 'reset' }, onClick: () => openResetPasswordModal(user) }, 'Reset password'),
    h(
      'button',
      {
        class: `btn btn-sm ${user.active ? 'btn-ghost' : 'btn-primary'}`,
        type: 'button',
        dataset: { action: 'toggle' },
        disabled: self,
        title: self ? 'You cannot disable your own account' : '',
        onClick: () => toggleUserActive(user),
      },
      user.active ? 'Disable' : 'Enable'
    ),
  ];
  if (!self) {
    actions.push(
      h('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', dataset: { action: 'delete' }, onClick: () => deleteUser(user) }, 'Delete')
    );
  }

  return h(
    'tr',
    { dataset: { userId: user.id, username: user.username } },
    h(
      'td',
      {},
      h(
        'div',
        { class: 'user-cell' },
        h('span', { class: 'account-avatar', 'aria-hidden': 'true' }, user.username.slice(0, 1).toUpperCase()),
        h(
          'div',
          {},
          h('div', { class: 'user-name' }, h('b', {}, user.username), self ? h('span', { class: 'badge badge-you' }, 'You') : null),
          h(
            'div',
            { class: 'user-created' },
            `Added ${formatDate(user.createdAt)}${user.createdBy ? ` by ${user.createdBy}` : ''}`
          )
        )
      )
    ),
    h('td', {}, roleSelect),
    h('td', {}, h('span', { class: `badge ${user.active ? 'badge-active' : 'badge-rejected'}` }, user.active ? 'Active' : 'Disabled')),
    h('td', {}, user.lastLoginAt ? formatDate(user.lastLoginAt) : 'Never'),
    h('td', {}, h('div', { class: 'user-actions' }, actions))
  );
}

async function loadUsers() {
  state.usersLoading = true;
  state.usersError = '';
  renderUsersBody();
  const res = await window.admin.listUsers();
  state.usersLoading = false;
  if (!ensureSession(res)) return;
  if (!res.ok) {
    state.usersError = res.error;
    state.users = null;
  } else {
    state.users = res.data.items;
    state.currentUserId = res.data.currentId;
  }
  if (state.view === 'users') renderUsersBody();
}

async function changeUserRole(user, role) {
  if (role === user.role || !isAdmin()) return;
  const res = await window.admin.updateUser({ id: user.id, role });
  if (!ensureSession(res)) return;
  if (!res.ok) {
    toast(res.error, 'error');
    renderUsersBody();
    return;
  }
  toast(`${user.username} is now ${role === 'admin' ? 'an administrator' : 'a user'}`, 'success');
  await loadUsers();
}

async function toggleUserActive(user) {
  if (!isAdmin()) return;
  const res = await window.admin.updateUser({ id: user.id, active: !user.active });
  if (!ensureSession(res)) return;
  if (!res.ok) {
    toast(res.error, 'error');
    return;
  }
  toast(user.active ? `${user.username} disabled` : `${user.username} enabled`, 'success');
  await loadUsers();
}

async function deleteUser(user) {
  if (!isAdmin()) return;
  const ok = await confirmModal({
    title: 'Delete this user?',
    message: `“${user.username}” will be removed from the database and can no longer sign in. Articles they wrote stay in the database.`,
    confirmLabel: 'Delete user',
    danger: true,
  });
  if (!ok) return;
  const res = await window.admin.deleteUser(user.id);
  if (!ensureSession(res)) return;
  if (!res.ok) {
    toast(res.error, 'error');
    return;
  }
  toast('User deleted', 'success');
  await loadUsers();
}

function openAddUserModal() {
  if (!isAdmin()) return Promise.resolve(null);
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };

    const usernameInput = h('input', {
      class: 'input',
      id: 'nu-username',
      type: 'text',
      maxlength: '32',
      autocomplete: 'off',
      autocapitalize: 'none',
      spellcheck: 'false',
      placeholder: 'Username',
    });
    const passwordInput = h('input', {
      class: 'input',
      id: 'nu-password',
      type: 'password',
      maxlength: '128',
      autocomplete: 'new-password',
      placeholder: 'Temporary password',
    });
    const confirmInput = h('input', {
      class: 'input',
      id: 'nu-confirm',
      type: 'password',
      maxlength: '128',
      autocomplete: 'new-password',
      placeholder: 'Repeat the password',
    });
    const roleSelect = h(
      'select',
      { class: 'input', id: 'nu-role' },
      h('option', { value: 'user', selected: true }, 'User — writes articles, submissions need approval'),
      h('option', { value: 'admin' }, 'Administrator — full access, reviews and publishes')
    );
    const errEl = h('div', { class: 'modal-error', id: 'nu-error', role: 'alert' });
    const okBtn = h('button', { class: 'btn btn-primary', type: 'button', id: 'nu-ok' }, 'Create user');
    let busy = false;

    const submit = async () => {
      if (busy) return;
      errEl.textContent = '';
      const username = usernameInput.value.trim();
      const password = passwordInput.value;
      const nameError = usernameRuleError(username);
      if (nameError) {
        errEl.textContent = nameError;
        usernameInput.focus();
        return;
      }
      const passError = passwordRuleError(password, username);
      if (passError) {
        errEl.textContent = passError;
        passwordInput.focus();
        return;
      }
      if (password !== confirmInput.value) {
        errEl.textContent = 'Passwords do not match.';
        confirmInput.focus();
        return;
      }
      busy = true;
      okBtn.disabled = true;
      okBtn.textContent = 'Creating…';
      const res = await window.admin.createUser({ username, password, role: roleSelect.value });
      busy = false;
      if (!okBtn.isConnected) return;
      okBtn.disabled = false;
      okBtn.textContent = 'Create user';
      if (!ensureSession(res)) return;
      if (!res.ok) {
        errEl.textContent = res.error || 'Could not create the user.';
        return;
      }
      toast(`User “${res.data.username}” created`, 'success');
      close(res.data);
    };
    okBtn.addEventListener('click', submit);

    const form = h(
      'form',
      { class: 'modal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'nu-username' }, 'Username'), usernameInput),
      h(
        'div',
        { class: 'modal-field' },
        h('label', { class: 'field-label', for: 'nu-password' }, 'Password'),
        passwordInput,
        h('p', { class: 'auth-hint' }, PASSWORD_HINT)
      ),
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'nu-confirm' }, 'Confirm password'), confirmInput),
      h(
        'div',
        { class: 'modal-field' },
        h('label', { class: 'field-label', for: 'nu-role' }, 'Role'),
        roleSelect,
        h('p', { class: 'field-hint' }, 'New users get the User role unless you choose Administrator.')
      ),
      errEl
    );

    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Add user',
        onClick: (e) => {
          if (e.target === overlay) close(null);
        },
      },
      h(
        'div',
        { class: 'modal modal-lg' },
        h('h3', { class: 'modal-title' }, 'Add user'),
        form,
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', id: 'nu-cancel', onClick: () => close(null) }, 'Cancel'),
          okBtn
        )
      )
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    usernameInput.focus();
  }).then(async (created) => {
    if (created && state.view === 'users') await loadUsers();
    return created;
  });
}

function openResetPasswordModal(user) {
  if (!isAdmin()) return;
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };

    const passwordInput = h('input', {
      class: 'input',
      id: 'rp-password',
      type: 'password',
      maxlength: '128',
      autocomplete: 'new-password',
      placeholder: 'New password',
    });
    const confirmInput = h('input', {
      class: 'input',
      id: 'rp-confirm',
      type: 'password',
      maxlength: '128',
      autocomplete: 'new-password',
      placeholder: 'Repeat the new password',
    });
    const errEl = h('div', { class: 'modal-error', id: 'rp-error', role: 'alert' });
    const okBtn = h('button', { class: 'btn btn-primary', type: 'button', id: 'rp-ok' }, 'Set new password');
    let busy = false;

    const submit = async () => {
      if (busy) return;
      errEl.textContent = '';
      const next = passwordInput.value;
      const ruleError = passwordRuleError(next, user.username);
      if (ruleError) {
        errEl.textContent = ruleError;
        passwordInput.focus();
        return;
      }
      if (next !== confirmInput.value) {
        errEl.textContent = 'Passwords do not match.';
        confirmInput.focus();
        return;
      }
      busy = true;
      okBtn.disabled = true;
      okBtn.textContent = 'Updating…';
      const res = await window.admin.resetUserPassword({ id: user.id, newPassword: next });
      busy = false;
      if (!okBtn.isConnected) return;
      okBtn.disabled = false;
      okBtn.textContent = 'Set new password';
      if (!ensureSession(res)) return;
      if (!res.ok) {
        errEl.textContent = res.error || 'Could not reset the password.';
        return;
      }
      toast(`Password reset for ${user.username}`, 'success');
      close(true);
    };
    okBtn.addEventListener('click', submit);

    const form = h(
      'form',
      { class: 'modal-form', novalidate: true, onSubmit: (e) => { e.preventDefault(); submit(); } },
      h(
        'p',
        { class: 'modal-text' },
        `Choose a new password for “${user.username}”. Their current sessions become invalid and any temporary lock is cleared.`
      ),
      h(
        'div',
        { class: 'modal-field' },
        h('label', { class: 'field-label', for: 'rp-password' }, 'New password'),
        passwordInput,
        h('p', { class: 'auth-hint' }, PASSWORD_HINT)
      ),
      h('div', { class: 'modal-field' }, h('label', { class: 'field-label', for: 'rp-confirm' }, 'Confirm new password'), confirmInput),
      errEl
    );

    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Reset password',
        onClick: (e) => {
          if (e.target === overlay) close(null);
        },
      },
      h(
        'div',
        { class: 'modal modal-lg' },
        h('h3', { class: 'modal-title' }, 'Reset password'),
        form,
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', id: 'rp-cancel', onClick: () => close(null) }, 'Cancel'),
          okBtn
        )
      )
    );
    document.addEventListener('keydown', onKey);
    modalRoot.appendChild(overlay);
    passwordInput.focus();
  });
}

// ---------- database view ----------

async function openDatabaseView() {
  state.view = 'database';
  state.dbResult = null;
  state.overview = null;
  state.serverStatus = null;
  renderSidebarActive();
  renderDatabaseView();
  els.main.scrollTop = 0;
  loadOverview();
  loadServerStatus();
}

async function loadServerStatus() {
  let res;
  try {
    res = await window.admin.serverStatus();
  } catch {
    res = { ok: false, error: 'Could not reach the application service.' };
  }
  state.serverStatus = res.ok
    ? res.data
    : {
        configured: false,
        url: state.settings?.serverUrl || '',
        reachable: false,
        authenticated: false,
        serverDatabase: '',
        serverUri: '',
        adminUser: '',
        pendingSync: false,
        error: res.error || 'Could not check the website server.',
      };
  if (state.view !== 'database') return state.serverStatus;
  renderServerPanel();
  return state.serverStatus;
}

function renderServerPanel() {
  const box = els.serverBox;
  if (!box) return;
  box.textContent = '';
  const ss = state.serverStatus;
  const url = ss?.url || state.settings?.serverUrl || '';
  let badgeClass = 'offline';
  let badgeText = 'Checking…';
  if (ss) {
    if (!ss.configured) {
      badgeText = 'Not configured';
    } else if (ss.reachable && ss.authenticated) {
      badgeClass = 'online';
      badgeText = 'Connected · admin verified';
    } else if (ss.reachable) {
      badgeText = 'Admin verification needed';
    } else {
      badgeText = 'Not reachable';
    }
  }

  const refreshBtn = h('button', { class: 'btn btn-ghost', type: 'button', id: 'server-refresh', onClick: () => loadServerStatus() }, '↻ Check server');
  const verifyBtn =
    ss?.configured && ss?.reachable && !ss?.authenticated
      ? h(
          'button',
          {
            class: 'btn btn-primary',
            type: 'button',
            id: 'server-verify',
            onClick: async () => {
              const ok = await serverVerifyModal();
              if (ok) {
                renderServerPanel();
                toast('Website server administrator verified', 'success');
              }
            },
          },
          'Verify admin'
        )
      : null;

  const body = [];
  if (!ss) {
    body.push(h('p', { class: 'overview-loading' }, 'Checking the website server…'));
  } else {
    if (ss.configured) {
      const rows = [h('div', {}, h('dt', {}, 'Server address'), h('dd', { id: 'server-url' }, url))];
      if (ss.reachable && ss.authenticated) {
        rows.push(
          h('div', {}, h('dt', {}, 'Server database'), h('dd', { id: 'server-db' }, `${ss.serverDatabase || '—'}${ss.serverUri ? ` · ${ss.serverUri}` : ''}`)),
          h('div', {}, h('dt', {}, 'Authorized admin'), h('dd', { id: 'server-admin' }, ss.adminUser || '—'))
        );
      }
      body.push(h('dl', { class: 'db-meta-list' }, ...rows));
    }
    if (ss.error) body.push(h('p', { class: 'server-error', id: 'server-error' }, ss.error));
    if (ss.configured && !ss.authenticated && ss.reachable) {
      body.push(h('p', { class: 'server-hint' }, 'Verify your administrator password to let the desktop app update the website server database.'));
    }
  }

  box.appendChild(
    h(
      'div',
      { class: 'panel-head' },
      h(
        'div',
        { class: 'db-panel-title' },
        h('h2', { class: 'panel-title' }, 'Website server'),
        h('span', { class: `conn-badge ${badgeClass}`, id: 'server-badge' }, h('span', { class: `db-dot ${badgeClass}` }), badgeText)
      ),
      h('div', { class: 'server-actions' }, refreshBtn, verifyBtn)
    )
  );
  for (const node of body) box.appendChild(node);
}

async function refreshDatabaseView() {
  state.overview = null;
  state.serverStatus = null;
  renderDatabaseView();
  const res = await window.admin.reconnect();
  applyBootstrap(res);
  if (state.view !== 'database') return;
  renderDatabaseView();
  if (state.status?.connected) loadOverview();
  loadServerStatus();
  toast(state.status?.connected ? 'Database connection refreshed' : state.status?.error || 'Still offline', state.status?.connected ? 'success' : 'error');
}

async function loadOverview() {
  if (!state.status?.connected) {
    renderOverview();
    return;
  }
  const res = await window.admin.dbOverview();
  if (state.view !== 'database') return;
  state.overview = res.ok ? res.data : null;
  renderOverview();
}

function renderDatabaseView() {
  const viewRoot = els.viewRoot;
  viewRoot.textContent = '';
  const st = state.status;
  const settings = state.settings || {
    uri: 'mongodb://127.0.0.1:27018',
    database: 'newswepsite',
    syncServerEnv: true,
    serverUrl: '',
    defaults: { uri: 'mongodb://127.0.0.1:27018', database: 'newswepsite' },
    envPath: '',
    envUri: null,
    settingsFile: '',
    source: 'default',
  };
  const connected = Boolean(st?.connected);

  const header = h(
    'header',
    { class: 'view-header' },
    h(
      'div',
      {},
      h('h1', { class: 'view-title' }, 'Database'),
      h('p', { class: 'view-sub' }, 'Administrators only · Connection settings, storage usage and databases on this server.')
    ),
    h('button', { class: 'btn btn-ghost', type: 'button', id: 'db-refresh', onClick: refreshDatabaseView }, '↻ Refresh status')
  );
  viewRoot.appendChild(header);

  // --- connection panel ---
  const uriInput = h('input', {
    class: 'input mono-input',
    id: 's-uri',
    type: 'text',
    placeholder: settings.defaults?.uri || 'mongodb://127.0.0.1:27018',
    value: settings.uri,
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const dbInput = h('input', {
    class: 'input mono-input',
    id: 's-database',
    type: 'text',
    maxlength: '60',
    placeholder: settings.defaults?.database || 'newswepsite',
    value: settings.database,
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const testBtn = h('button', { class: 'btn btn-ghost', type: 'button', id: 's-test', onClick: () => runTest() }, 'Test connection');
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', id: 's-save', onClick: () => runSave() }, 'Save & connect');
  const resetBtn = h('button', { class: 'btn btn-ghost', type: 'button', id: 's-reset', onClick: () => runReset() }, 'Restore defaults');
  const resultBox = h('div', { class: 'result-box', id: 's-result', role: 'status', hidden: true });

  const showResult = () => {
    const r = state.dbResult;
    if (!r) {
      resultBox.hidden = true;
      resultBox.className = 'result-box';
      resultBox.textContent = '';
      return;
    }
    resultBox.hidden = false;
    resultBox.className = `result-box ${r.kind}`;
    resultBox.textContent = '';
    resultBox.appendChild(h('b', {}, r.title));
    resultBox.appendChild(h('span', {}, r.text));
  };

  let busy = false;
  const setBusy = (next, label) => {
    busy = next;
    for (const btn of [testBtn, saveBtn, resetBtn]) btn.disabled = next;
    if (label) saveBtn.textContent = label;
  };
  const guard = (fn) => async () => {
    if (busy) return;
    await fn();
  };

  const runTest = guard(async () => {
    state.dbResult = null;
    showResult();
    setBusy(true, 'Save & connect');
    testBtn.textContent = 'Testing…';
    const res = await window.admin.testSettings({ uri: uriInput.value, database: dbInput.value });
    testBtn.textContent = 'Test connection';
    setBusy(false);
    if (!res.ok) {
      state.dbResult = { kind: 'error', title: 'Connection failed', text: res.error };
      showResult();
      return;
    }
    const d = res.data;
    state.dbResult = {
      kind: 'success',
      title: 'Connection successful',
      text: `Reached MongoDB ${d.version ? `v${d.version}` : ''} · database “${d.database}” contains ${numberFmt.format(d.articles)} article${d.articles === 1 ? '' : 's'} in ${d.collections} collection${d.collections === 1 ? '' : 's'} · ${d.databases} user database${d.databases === 1 ? '' : 's'} on this server${d.isCurrent ? ' · this is the active connection' : ''}. Nothing was changed yet.`,
    };
    showResult();
  });

  const serverSummaryText = (s) => {
    const dbName = s?.database || '';
    let text = ` The running website server was switched to “${dbName}”${s && s.articles != null ? ` (${numberFmt.format(s.articles)} article${s.articles === 1 ? '' : 's'})` : ''}.`;
    if (s && s.envUpdated === false) {
      text += ` Warning: MONGODB_URI could not be saved in server/.env${s.warning ? ` (${s.warning})` : ''}.`;
    } else {
      text += ' MONGODB_URI is saved in server/.env so the server keeps using this database after a restart — no restart is needed now.';
    }
    return text;
  };

  const runSave = guard(async () => {
    state.dbResult = null;
    showResult();
    setBusy(true, 'Connecting…');
    let res = await window.admin.saveSettings({ uri: uriInput.value, database: dbInput.value });
    if (!res.ok && res.code === 'SERVER_AUTH_REQUIRED') {
      setBusy(false);
      const verified = await serverVerifyModal();
      if (!verified) {
        state.dbResult = {
          kind: 'error',
          title: 'Website server not updated',
          text: 'Administrator verification on the website server is required before the database can be changed. Nothing was changed.',
        };
        showResult();
        return;
      }
      setBusy(true, 'Connecting…');
      res = await window.admin.saveSettings({ uri: uriInput.value, database: dbInput.value });
    }
    saveBtn.textContent = 'Save & connect';
    setBusy(false);
    if (!res.ok) {
      state.dbResult = { kind: 'error', title: 'Could not save connection', text: res.error };
      showResult();
      await loadServerStatus();
      return;
    }
    if (res.data.reloginRequired) {
      toast(`Connected to “${res.data.database}”. The website server is now using it. Sign in again with an account from that database.`, 'info');
      setTimeout(() => location.reload(), 1600);
      return;
    }
    applyBootstrap(res);
    state.overview = null;
    const d = res.data.status;
    const text =
      `Connected to MongoDB ${d.version ? `v${d.version}` : ''} at ${d.uri} · database “${d.database}” (${numberFmt.format(d.articles)} article${d.articles === 1 ? '' : 's'}).` +
      serverSummaryText(res.data.server || { database: d.database });
    state.dbResult = { kind: 'success', title: 'Connection saved and website server updated', text };
    renderDatabaseView();
    loadOverview();
    loadServerStatus();
    toast('Website server updated to the new database', 'success');
  });

  const runReset = guard(async () => {
    const ok = await confirmModal({
      title: 'Restore default connection?',
      message: `The app will reconnect to the local database (${settings.defaults?.uri} / ${settings.defaults?.database}), the running website server will switch to it, and the saved settings file will be removed.`,
      confirmLabel: 'Restore defaults',
    });
    if (!ok) return;
    state.dbResult = null;
    showResult();
    setBusy(true, 'Save & connect');
    resetBtn.textContent = 'Restoring…';
    let res = await window.admin.resetSettings();
    if (!res.ok && res.code === 'SERVER_AUTH_REQUIRED') {
      resetBtn.textContent = 'Restore defaults';
      setBusy(false);
      const verified = await serverVerifyModal();
      if (!verified) {
        state.dbResult = {
          kind: 'error',
          title: 'Website server not updated',
          text: 'Administrator verification on the website server is required before the database can be changed. Nothing was changed.',
        };
        showResult();
        return;
      }
      setBusy(true, 'Save & connect');
      resetBtn.textContent = 'Restoring…';
      res = await window.admin.resetSettings();
    }
    resetBtn.textContent = 'Restore defaults';
    setBusy(false);
    if (!res.ok) {
      state.dbResult = { kind: 'error', title: 'Could not restore defaults', text: res.error };
      showResult();
      await loadServerStatus();
      return;
    }
    if (res.data.reloginRequired) {
      toast(`Connected to “${res.data.database}”. The website server is now using it. Sign in again with an account from that database.`, 'info');
      setTimeout(() => location.reload(), 1600);
      return;
    }
    applyBootstrap(res);
    state.overview = null;
    const d = res.data.status;
    state.dbResult = {
      kind: 'success',
      title: 'Default connection restored and website server updated',
      text: `Connected to local database “${d.database}” at ${d.uri}.` + serverSummaryText(res.data.server || { database: d.database }),
    };
    renderDatabaseView();
    loadOverview();
    loadServerStatus();
    toast('Default connection restored on the website server', 'success');
  });

  const formPanel = h(
    'section',
    { class: 'panel db-panel' },
    h(
      'div',
      { class: 'panel-head' },
      h(
        'div',
        { class: 'db-panel-title' },
        h('h2', { class: 'panel-title' }, 'Connection'),
        h(
          'span',
          { class: `conn-badge ${connected ? 'online' : 'offline'}`, id: 'conn-badge' },
          h('span', { class: 'db-dot ' + (connected ? 'online' : 'offline') }),
          connected ? `Connected · ${st.database}` : 'Not connected'
        )
      ),
      connected
        ? h('span', { class: 'db-current' }, `Active: ${st.uri} / ${st.database}${st.version ? ` · MongoDB v${st.version}` : ''}`)
        : h('span', { class: 'db-current' }, st?.error || '')
    ),
    h(
      'div',
      { class: 'settings-grid' },
      h(
        'div',
        { class: 'field' },
        h('label', { class: 'field-label', for: 's-uri' }, 'Connection URI'),
        uriInput,
        h(
          'div',
          { class: 'field-hint' },
          'MongoDB server address, e.g. mongodb://127.0.0.1:27018 (local MongoDB on this computer), mongodb://user:pass@host:27017 (remote), or mongodb+srv://… (Atlas). The local database runs as a separate service on this machine and is managed with MongoDB Compass; the app only connects to it.'
        )
      ),
      h(
        'div',
        { class: 'field' },
        h('label', { class: 'field-label', for: 's-database' }, 'Database name'),
        dbInput,
        h('div', { class: 'field-hint' }, 'The database the admin app and website use. If the database does not exist yet it is created on the first saved article.')
      )
    ),
    h('div', { class: 'settings-actions' }, testBtn, h('span', { class: 'actions-spacer' }), resetBtn, saveBtn),
    resultBox,
    h(
      'div',
      { class: 'callout' },
      h('b', {}, 'How switching works'),
      h(
        'p',
        {},
        'Save & connect checks that the address is reachable, then asks the running website server to switch to the new database before the desktop app commits the change. Only an active administrator account can authorize this: the desktop app signs in to the server with your administrator password, and the server re-checks the account on every request. The server switches its live connection immediately and rewrites only the MONGODB_URI line in server/.env (other settings such as PORT are left untouched), so no restart is needed. The choice is stored on this computer in settings.json, so the admin app reconnects to it every time it starts.'
      )
    ),
    h(
      'dl',
      { class: 'db-meta-list' },
      h('div', {}, h('dt', {}, 'Website server'), h('dd', { id: 'meta-server-url' }, settings.serverUrl || '—')),
      h('div', {}, h('dt', {}, 'Admin settings file'), h('dd', {}, settings.settingsFile || '—')),
      h('div', {}, h('dt', {}, 'Website env file'), h('dd', {}, settings.envPath || '—')),
      h(
        'div',
        {},
        h('dt', {}, 'MONGODB_URI in server/.env'),
        h('dd', {}, settings.envUri || 'not set')
      ),
      h(
        'div',
        {},
        h('dt', {}, 'Connection source'),
        h('dd', {}, settings.source === 'file' ? 'Saved connection settings' : 'Defaults / environment')
      )
    )
  );

  // --- website server panel ---
  els.serverBox = h('section', { class: 'panel db-panel', id: 'server-panel' });

  // --- overview panel ---
  els.overviewBox = h('div', { class: 'overview-box', id: 'db-overview' });
  const overviewPanel = h(
    'section',
    { class: 'panel db-panel' },
    h('div', { class: 'panel-head' }, h('h2', { class: 'panel-title' }, 'Storage & databases')),
    els.overviewBox
  );

  viewRoot.appendChild(formPanel);
  viewRoot.appendChild(els.serverBox);
  viewRoot.appendChild(overviewPanel);
  showResult();
  renderServerPanel();
  renderOverview();
}

function renderOverview() {
  const box = els.overviewBox;
  if (!box) return;
  box.textContent = '';
  if (!state.status?.connected) {
    box.appendChild(
      stateBox({
        icon: 'database',
        title: 'Not connected',
        text: 'Fix the connection above to inspect databases and storage usage.',
      })
    );
    return;
  }
  const ov = state.overview;
  if (!ov) {
    box.appendChild(h('p', { class: 'overview-loading' }, 'Loading storage details…'));
    return;
  }

  const s = ov.stats || {};
  const cards = [
    ['Articles', numberFmt.format(state.status.articles)],
    ['Collections', numberFmt.format(s.collections ?? 0)],
    ['Documents', numberFmt.format(s.objects ?? 0)],
    ['Data size', formatBytes(s.dataSize)],
    ['Storage size', formatBytes(s.storageSize)],
    ['Indexes', numberFmt.format(s.indexes ?? 0)],
    ['Index size', formatBytes(s.indexSize)],
    ['Featured', numberFmt.format(ov.featured ?? 0)],
  ];
  box.appendChild(
    h(
      'div',
      { class: 'stat-grid' },
      cards.map(([label, value]) => h('div', { class: 'stat-card' }, h('b', {}, value), h('span', {}, label)))
    )
  );

  const maxCount = Math.max(1, ...ov.categories.map((c) => c.count));
  box.appendChild(h('h3', { class: 'section-label' }, 'Articles by category'));
  box.appendChild(
    h(
      'div',
      { class: 'cat-grid' },
      ov.categories.map((c) =>
        h(
          'div',
          { class: 'cat-row' },
          h('span', { class: 'cat-name' }, c.name),
          h('span', { class: 'cat-count' }, numberFmt.format(c.count)),
          h('span', { class: 'cat-bar' }, h('i', { style: `width:${Math.round((c.count / maxCount) * 100)}%` }))
        )
      )
    )
  );

  box.appendChild(h('h3', { class: 'section-label' }, `Databases on ${ov.serverHost}`));
  box.appendChild(
    h(
      'div',
      { class: 'db-list' },
      ov.databases.map((d) => {
        const active = d.name === ov.currentDatabase;
        return h(
          'div',
          { class: `db-list-row${active ? ' current' : ''}`, dataset: { database: d.name } },
          h('div', { class: 'db-list-main' }, h('b', {}, d.name), active ? h('span', { class: 'badge badge-featured' }, 'Active') : null),
          h('span', { class: 'db-list-size' }, d.empty || !d.sizeOnDisk ? 'empty' : formatBytes(d.sizeOnDisk)),
          h(
            'button',
            {
              class: 'btn btn-sm btn-ghost',
              type: 'button',
              dataset: { useDb: d.name },
              disabled: active,
              onClick: () => useDatabase(d.name),
            },
            active ? 'In use' : 'Use this database'
          )
        );
      })
    )
  );
  if (!ov.databases.length) box.appendChild(h('p', { class: 'overview-loading' }, 'No user databases on this server.'));
}

function useDatabase(name) {
  const dbInput = document.getElementById('s-database');
  if (!dbInput) return;
  dbInput.value = name;
  state.dbResult = {
    kind: 'info',
    title: `“${name}” selected`,
    text: 'Review the connection fields above, then click Save & connect to switch to this database.',
  };
  const resultBox = document.getElementById('s-result');
  if (resultBox) {
    resultBox.hidden = false;
    resultBox.className = 'result-box info';
    resultBox.textContent = '';
    resultBox.appendChild(h('b', {}, state.dbResult.title));
    resultBox.appendChild(h('span', {}, state.dbResult.text));
  }
  dbInput.focus();
  dbInput.select();
  toast(`Database “${name}” filled in — press Save & connect`, 'info');
}

// ---------- editor ----------

async function openEditor(id) {
  if (id) {
    const res = await window.admin.get(id);
    if (!res.ok) {
      toast(res.error, 'error');
      return;
    }
    state.editor = {
      id,
      article: res.data,
      gallery: (res.data.gallery || []).map((g) => ({ url: g.url, caption: g.caption || '' })),
      slugTouched: true,
      showingRevision: false,
    };
  } else {
    state.editor = {
      id: null,
      slugTouched: false,
      showingRevision: false,
      gallery: [],
      article: {
        title: '',
        slug: '',
        summary: '',
        content: '',
        category: '',
        author: state.username || '',
        image: '',
        tags: [],
        featured: false,
        publishedAt: new Date().toISOString(),
        views: 0,
      },
    };
  }
  state.view = 'editor';
  renderSidebarActive();
  renderEditorView();
  els.main.scrollTop = 0;
}

function field({ name, label, control, hint, meta }) {
  return h(
    'div',
    { class: 'field', dataset: { field: name } },
    h('label', { class: 'field-label', for: control.id }, label),
    control,
    meta ? h('div', { class: 'field-meta' }, meta) : null,
    hint ? h('div', { class: 'field-hint' }, hint) : null,
    h('div', { class: 'field-error', dataset: { errorFor: name } })
  );
}

function renderEditorView() {
  const editor = state.editor;
  const a = editor.article;
  const gallery = editor.gallery;
  const isEdit = Boolean(editor.id);
  const adminMode = isAdmin();
  const viewRoot = els.viewRoot;
  viewRoot.textContent = '';

  const saveLabel = adminMode
    ? isEdit
      ? 'Save changes'
      : 'Publish article'
    : isEdit && a.status === 'published'
      ? 'Submit changes for approval'
      : isEdit
        ? 'Resubmit for approval'
        : 'Submit for approval';
  const savingLabel = adminMode ? 'Saving…' : 'Submitting…';

  // --- header ---
  const back = () => {
    state.view = 'list';
    renderSidebarActive();
    renderListView();
    loadList();
  };

  const saveBtn = h('button', { class: 'btn btn-primary btn-save', type: 'submit', form: 'editor-form', id: 'save-btn' }, saveLabel);

  els.saveHint = h(
    'span',
    { class: 'save-hint', id: 'save-hint' },
    isEdit ? `Editing · ${numberFmt.format(a.views || 0)} ${a.views === 1 ? 'view' : 'views'}` : 'New article · not saved yet'
  );

  const header = h(
    'header',
    { class: 'view-header' },
    h(
      'div',
      { class: 'header-left' },
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', id: 'back-btn', onClick: back }, '← Back to articles')
    ),
    h(
      'div',
      { class: 'header-actions' },
      els.saveHint,
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: back }, 'Cancel'),
      saveBtn
    )
  );

  const loadRevision = (rev) => {
    state.editor = {
      ...editor,
      showingRevision: true,
      slugTouched: true,
      gallery: (rev.gallery || []).map((g) => ({ url: g.url, caption: g.caption || '' })),
      article: {
        ...a,
        title: rev.title || '',
        slug: rev.slug || '',
        summary: rev.summary || '',
        content: rev.content || '',
        category: rev.category || '',
        author: rev.author || '',
        image: rev.image || '',
        tags: rev.tags || [],
      },
    };
    renderEditorView();
    els.main.scrollTop = 0;
  };

  const buildReviewBanner = () => {
    const actions = [];
    let kind = '';
    let title = '';
    let text = '';

    if (a.status === 'pending') {
      kind = 'pending';
      title = adminMode ? 'Waiting for review' : 'Pending approval';
      text = adminMode
        ? `Submitted by ${a.submittedBy || 'a writer'}${a.submittedAt ? ` on ${formatDate(a.submittedAt)}` : ''}. Approve to publish it on the website, or reject it with a reason.`
        : `Submitted${a.submittedAt ? ` on ${formatDate(a.submittedAt)}` : ''} and waiting for an administrator to review it. It stays hidden from the website until approved.`;
      if (adminMode) {
        actions.push(
          h('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'banner-approve', onClick: async () => { if (await approveArticle(a, false)) openEditor(a.id); } }, 'Approve & publish'),
          h('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', id: 'banner-reject', onClick: async () => { if (await rejectArticle(a, false)) openEditor(a.id); } }, 'Reject')
        );
      }
    } else if (a.status === 'rejected') {
      kind = 'rejected';
      title = adminMode ? `Rejected${a.reviewedBy ? ` by ${a.reviewedBy}` : ''}` : 'Changes requested';
      text = `${a.rejectionReason ? `Reason: ${a.rejectionReason}. ` : ''}${
        adminMode ? 'Approve to publish it as it is, or edit and save it first.' : 'Edit the article and resubmit it for approval.'
      }`;
      if (adminMode) {
        actions.push(
          h('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'banner-approve', onClick: async () => { if (await approveArticle(a, false)) openEditor(a.id); } }, 'Approve & publish')
        );
      }
    } else if (a.rejectionReason) {
      kind = 'rejected';
      title = 'Submitted changes were rejected';
      text = `Reason: ${a.rejectionReason}. The live article stays exactly as it was. ${
        adminMode ? 'Edit the article and save to publish directly.' : 'You can edit it and submit new changes for approval.'
      }`;
    }

    if (a.pendingRevision) {
      const rev = a.pendingRevision;
      if (editor.showingRevision) {
        kind = 'info';
        title = 'Viewing submitted version';
        text = adminMode
          ? 'These are the changes waiting for approval. Approve them to update the live article, or reject them to keep the live article as it is.'
          : 'These are the changes waiting for administrator approval. They are not on the website yet. Saving replaces this pending request with your current edits.';
        actions.push(
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', id: 'banner-live', onClick: () => openEditor(a.id) }, 'Back to live version')
        );
        if (adminMode) {
          actions.push(
            h('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', id: 'banner-reject', onClick: async () => { if (await rejectArticle(a, false)) openEditor(a.id); } }, 'Reject'),
            h('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'banner-approve', onClick: async () => { if (await approveArticle(a, false)) openEditor(a.id); } }, 'Approve changes')
          );
        }
      } else {
        kind = 'pending';
        title = adminMode ? 'Changes awaiting review' : 'Changes pending approval';
        text = adminMode
          ? `Submitted by ${rev.submittedBy || 'a writer'}${rev.submittedAt ? ` on ${formatDate(rev.submittedAt)}` : ''}. The live article is unchanged until you approve.`
          : `Your edits${rev.submittedAt ? ` from ${formatDate(rev.submittedAt)}` : ''} are waiting for administrator approval. The live article stays as it was until then.`;
        actions.push(
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', id: 'banner-load-rev', onClick: () => loadRevision(rev) }, 'Load submitted version')
        );
        if (adminMode) {
          actions.push(
            h('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', id: 'banner-reject', onClick: async () => { if (await rejectArticle(a, false)) openEditor(a.id); } }, 'Reject'),
            h('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'banner-approve', onClick: async () => { if (await approveArticle(a, false)) openEditor(a.id); } }, 'Approve changes')
          );
        }
      }
    }

    if (!title) return null;
    return h(
      'div',
      { class: `review-banner review-banner-${kind}`, id: 'review-banner', role: 'status' },
      h('div', { class: 'review-body' }, h('b', {}, title), h('p', {}, text)),
      actions.length ? h('div', { class: 'review-actions' }, actions) : null
    );
  };

  // --- title / slug / summary ---
  const titleInput = h('input', {
    class: 'input title-input',
    id: 'f-title',
    type: 'text',
    maxlength: '160',
    placeholder: 'Headline…',
    value: a.title,
    autocomplete: 'off',
  });
  const titleCount = h('span', { class: 'char-count', id: 'title-count' });

  const slugInput = h('input', {
    class: 'input',
    id: 'f-slug',
    type: 'text',
    maxlength: '160',
    placeholder: 'auto-generated-from-title',
    value: a.slug,
    autocomplete: 'off',
    spellcheck: 'false',
  });

  const summaryInput = h('textarea', {
    class: 'input summary-input',
    id: 'f-summary',
    maxlength: '400',
    placeholder: 'A short lead paragraph that appears under the headline…',
    value: a.summary,
  });
  const summaryCount = h('span', { class: 'char-count', id: 'summary-count' });

  const updateCount = (input, el, max) => {
    const len = input.value.length;
    el.textContent = `${len} / ${max}`;
    el.classList.toggle('near', len > max * 0.9);
  };
  titleInput.addEventListener('input', () => updateCount(titleInput, titleCount, 160));
  summaryInput.addEventListener('input', () => updateCount(summaryInput, summaryCount, 400));
  updateCount(titleInput, titleCount, 160);
  updateCount(summaryInput, summaryCount, 400);

  // --- content area: toolbar + write + preview ---
  const contentInput = h('textarea', {
    class: 'input content-input',
    id: 'f-content',
    placeholder: 'Write the article body here…\n\nSeparate paragraphs with a blank line. Use the toolbar for bold, italic, subheadings, quotes and images.',
    value: a.content,
    spellcheck: 'true',
  });

  const contentHint = h('div', { class: 'field-meta', id: 'content-meta' });
  const previewPane = h('div', { class: 'content-preview', id: 'content-preview', hidden: true });
  const contentWrap = h('div', { class: 'content-wrap' }, contentInput, previewPane);

  const modeWriteBtn = h('button', { class: 'mode-btn active', type: 'button', id: 'mode-write', 'aria-pressed': 'true' }, 'Write');
  const modePreviewBtn = h('button', { class: 'mode-btn', type: 'button', id: 'mode-preview', 'aria-pressed': 'false' }, 'Preview');
  const modeToggle = h('div', { class: 'mode-toggle', role: 'group', 'aria-label': 'Editor mode' }, modeWriteBtn, modePreviewBtn);

  let previewMode = false;

  const renderPreview = () => {
    previewPane.textContent = '';
    const blocks = parseBody(contentInput.value);
    if (!blocks.length) {
      previewPane.appendChild(h('p', { class: 'preview-empty' }, 'Nothing to preview yet — start writing in the Write tab.'));
      return;
    }
    for (const block of blocks) {
      if (block.type === 'heading') {
        previewPane.appendChild(h('h2', { class: 'ap-h2' }, ...inlineNodes(block.text)));
      } else if (block.type === 'quote') {
        previewPane.appendChild(h('blockquote', { class: 'ap-quote' }, h('p', {}, ...inlineNodes(block.text))));
      } else if (block.type === 'image') {
        const img = h('img', { src: block.url, alt: block.caption || '', loading: 'lazy' });
        img.addEventListener('error', () => img.classList.add('ap-img-broken'));
        previewPane.appendChild(h('figure', { class: 'ap-figure' }, img, block.caption ? h('figcaption', {}, block.caption) : null));
      } else {
        previewPane.appendChild(h('p', { class: 'ap-p' }, ...inlineNodes(block.text)));
      }
    }
  };

  const setPreviewMode = (on) => {
    previewMode = Boolean(on);
    contentInput.style.display = previewMode ? 'none' : '';
    previewPane.hidden = !previewMode;
    contentWrap.classList.toggle('previewing', previewMode);
    modeWriteBtn.classList.toggle('active', !previewMode);
    modePreviewBtn.classList.toggle('active', previewMode);
    modeWriteBtn.setAttribute('aria-pressed', String(!previewMode));
    modePreviewBtn.setAttribute('aria-pressed', String(previewMode));
    if (previewMode) renderPreview();
    else contentInput.focus();
  };
  modeWriteBtn.addEventListener('click', () => setPreviewMode(false));
  modePreviewBtn.addEventListener('click', () => setPreviewMode(true));

  const updateContentMeta = () => {
    const s = readStats(contentInput.value);
    contentHint.textContent = `${numberFmt.format(s.words)} words · ${s.minutes} min read · ${s.paragraphs} block${s.paragraphs === 1 ? '' : 's'}`;
  };
  contentInput.addEventListener('input', () => {
    updateContentMeta();
    if (previewMode) renderPreview();
  });
  updateContentMeta();

  const setContentValue = (value, selStart, selEnd) => {
    contentInput.value = value;
    contentInput.focus();
    contentInput.setSelectionRange(selStart, selEnd);
    contentInput.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const wrapInline = (marker, placeholder) => {
    if (previewMode) setPreviewMode(false);
    const start = contentInput.selectionStart;
    const end = contentInput.selectionEnd;
    const selected = contentInput.value.slice(start, end);
    const inner = selected || placeholder;
    const replacement = `${marker}${inner}${marker}`;
    setContentValue(
      contentInput.value.slice(0, start) + replacement + contentInput.value.slice(end),
      start + marker.length,
      start + marker.length + inner.length
    );
  };

  const toggleLinePrefix = (prefix) => {
    if (previewMode) setPreviewMode(false);
    const value = contentInput.value;
    const selStart = contentInput.selectionStart;
    const selEnd = contentInput.selectionEnd;
    const start = value.lastIndexOf('\n', selStart - 1) + 1;
    const searchFrom = selEnd > selStart && value[selEnd - 1] === '\n' ? selEnd - 1 : selEnd;
    let end = value.indexOf('\n', searchFrom);
    if (end === -1) end = value.length;
    const lines = value.slice(start, end).split('\n');
    const allPrefixed = lines.every((line) => line.startsWith(prefix));
    const next = lines.map((line) => (allPrefixed ? line.slice(prefix.length) : prefix + line)).join('\n');
    setContentValue(value.slice(0, start) + next + value.slice(end), start, start + next.length);
  };

  const insertBlockAfterParagraph = (blockText) => {
    if (previewMode) setPreviewMode(false);
    const value = contentInput.value;
    const cursor = contentInput.selectionEnd;
    const rest = value.slice(cursor);
    const blank = rest.search(/\n\s*\n/);
    const at = blank === -1 ? value.length : cursor + blank;
    const before = value.slice(0, at).replace(/[ \t]+$/, '');
    const after = value.slice(at).replace(/^[\s]+/, '');
    const insert = `${before ? '\n\n' : ''}${blockText}${after ? '\n\n' : ''}`;
    const pos = before.length + insert.length;
    setContentValue(before + insert + after, pos, pos);
  };

  const insertArticleImage = async () => {
    if (previewMode) setPreviewMode(false);
    const result = await imageModal({ title: 'Insert image into article', confirmLabel: 'Insert image' });
    if (!result) return;
    const safeCaption = result.caption.replace(/[\[\]]/g, '').trim();
    insertBlockAfterParagraph(`![${safeCaption}](${result.url})`);
    toast('Image inserted into the article', 'success');
  };

  const contentToolbar = h(
    'div',
    { class: 'content-toolbar', id: 'content-toolbar', role: 'toolbar', 'aria-label': 'Formatting' },
    h(
      'button',
      { class: 'md-btn', type: 'button', title: 'Bold — wraps the selected text in **…**', dataset: { md: 'bold' }, onClick: () => wrapInline('**', 'bold text') },
      h('b', {}, 'B')
    ),
    h(
      'button',
      { class: 'md-btn', type: 'button', title: 'Italic — wraps the selected text in *…*', dataset: { md: 'italic' }, onClick: () => wrapInline('*', 'italic text') },
      h('i', {}, 'I')
    ),
    h('span', { class: 'md-sep', 'aria-hidden': 'true' }),
    h(
      'button',
      { class: 'md-btn md-btn-wide', type: 'button', title: 'Subheading — prefixes the current line with ##', dataset: { md: 'h2' }, onClick: () => toggleLinePrefix('## ') },
      'H2'
    ),
    h(
      'button',
      { class: 'md-btn md-btn-wide', type: 'button', title: 'Quote — prefixes the current line(s) with >', dataset: { md: 'quote' }, onClick: () => toggleLinePrefix('> ') },
      '❝ Quote'
    ),
    h('span', { class: 'md-sep', 'aria-hidden': 'true' }),
    h(
      'button',
      { class: 'md-btn md-btn-wide', type: 'button', title: 'Insert an image inside the article body', dataset: { md: 'image' }, onClick: insertArticleImage },
      '+ Image'
    ),
    h('span', { class: 'toolbar-spacer' }),
    modeToggle
  );

  const contentFieldEl = h(
    'div',
    { class: 'field', dataset: { field: 'content' } },
    h('div', { class: 'content-head' }, h('label', { class: 'field-label', for: 'f-content' }, 'Content'), contentHint),
    contentToolbar,
    contentWrap,
    h(
      'div',
      { class: 'field-hint' },
      'Formatting: **bold**, *italic*, ## subheading, > quote, ![caption](url) for an image on its own line. Separate blocks with a blank line. Switch to Preview to see exactly what the website will show.'
    ),
    h('div', { class: 'field-error', dataset: { errorFor: 'content' } })
  );

  // --- gallery manager ---
  const galleryList = h('div', { class: 'gallery-list', id: 'gallery-list' });
  const galleryCount = h('span', { class: 'gallery-count', id: 'gallery-count' });
  const galleryError = h('div', { class: 'field-error', dataset: { errorFor: 'gallery' } });

  const clearGalleryError = () => {
    const fieldEl = galleryList.closest('.field');
    if (fieldEl) fieldEl.classList.remove('has-error');
    galleryError.textContent = '';
  };

  const moveGallery = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= gallery.length) return;
    const [item] = gallery.splice(index, 1);
    gallery.splice(target, 0, item);
    renderGallery();
  };
  const removeGallery = (index) => {
    gallery.splice(index, 1);
    renderGallery();
  };

  function renderGallery() {
    galleryList.textContent = '';
    galleryCount.textContent = `${gallery.length} / ${MAX_GALLERY}`;
    if (!gallery.length) {
      galleryList.appendChild(
        h('div', { class: 'gallery-empty' }, 'No gallery images yet. Add photos to show a gallery below the article body on the website.')
      );
      return;
    }
    gallery.forEach((item, index) => {
      const thumb = h('div', { class: 'gallery-thumb' });
      const img = h('img', { src: item.url, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => {
        img.remove();
        thumb.classList.add('placeholder');
        thumb.textContent = '!';
      });
      thumb.appendChild(img);

      const capInput = h('input', {
        class: 'input gallery-cap',
        type: 'text',
        maxlength: '160',
        placeholder: 'Caption (optional)',
        value: item.caption || '',
        'aria-label': `Caption for gallery image ${index + 1}`,
      });
      capInput.addEventListener('input', () => {
        gallery[index].caption = capInput.value;
      });

      galleryList.appendChild(
        h(
          'div',
          { class: 'gallery-row', dataset: { index: String(index) } },
          thumb,
          h('div', { class: 'gallery-fields' }, capInput, h('div', { class: 'gallery-url', title: item.url }, item.url)),
          h(
            'div',
            { class: 'gallery-actions' },
            h(
              'button',
              { class: 'icon-btn', type: 'button', title: 'Move up', 'aria-label': `Move image ${index + 1} up`, disabled: index === 0, dataset: { gAction: 'up' }, onClick: () => moveGallery(index, -1) },
              '↑'
            ),
            h(
              'button',
              { class: 'icon-btn', type: 'button', title: 'Move down', 'aria-label': `Move image ${index + 1} down`, disabled: index === gallery.length - 1, dataset: { gAction: 'down' }, onClick: () => moveGallery(index, 1) },
              '↓'
            ),
            h(
              'button',
              { class: 'icon-btn icon-btn-danger', type: 'button', title: 'Remove image', 'aria-label': `Remove image ${index + 1}`, dataset: { gAction: 'remove' }, onClick: () => removeGallery(index) },
              '✕'
            )
          )
        )
      );
    });
  }

  const addGalleryBtn = h(
    'button',
    {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      id: 'gallery-add',
      onClick: async () => {
        if (gallery.length >= MAX_GALLERY) {
          toast(`A gallery can hold up to ${MAX_GALLERY} images`, 'error');
          return;
        }
        const result = await imageModal({ title: 'Add gallery image', confirmLabel: 'Add to gallery' });
        if (!result) return;
        gallery.push({ url: result.url, caption: result.caption });
        clearGalleryError();
        renderGallery();
      },
    },
    '+ Add image'
  );

  const galleryFieldEl = h(
    'div',
    { class: 'field gallery-field', dataset: { field: 'gallery' } },
    h('div', { class: 'gallery-head' }, h('label', { class: 'field-label' }, 'Photo gallery'), galleryCount, h('span', { class: 'toolbar-spacer' }), addGalleryBtn),
    h('div', { class: 'field-hint' }, 'Extra photos displayed as a gallery below the article body on the website · up to 12 images · reorder with ↑ ↓'),
    galleryList,
    galleryError
  );
  renderGallery();

  // --- side column controls ---
  const categoryNames = state.categories.map((c) => c.name);
  if (a.category && !categoryNames.includes(a.category)) categoryNames.push(a.category);
  const categorySelect = h(
    'select',
    { class: 'input', id: 'f-category' },
    h('option', { value: '' }, 'Select a category…'),
    categoryNames.map((name) => h('option', { value: name, selected: name === a.category }, name))
  );

  const authorInput = h('input', {
    class: 'input',
    id: 'f-author',
    type: 'text',
    maxlength: '80',
    placeholder: 'Author name',
    value: a.author,
    autocomplete: 'off',
  });

  const publishedInput = h('input', {
    class: 'input',
    id: 'f-published',
    type: 'datetime-local',
    value: toLocalInput(a.publishedAt || new Date()),
  });

  const featuredInput = h('input', { type: 'checkbox', id: 'f-featured', checked: Boolean(a.featured) });

  const imageInput = h('input', {
    class: 'input',
    id: 'f-image',
    type: 'url',
    placeholder: 'https://…',
    value: a.image,
    autocomplete: 'off',
    spellcheck: 'false',
  });

  const previewImg = h('img', { alt: 'Cover preview', id: 'image-preview-img' });
  const previewText = h('span', {}, 'Paste an image URL to preview it here');
  const previewBox = h('div', { class: 'image-preview', id: 'image-preview' }, previewImg, previewText);

  const updatePreview = () => {
    const url = imageInput.value.trim();
    if (SAFE_IMAGE_URL.test(url)) {
      previewText.textContent = 'Loading preview…';
      previewText.style.display = 'block';
      previewImg.style.display = 'none';
      previewImg.src = url;
    } else {
      previewImg.removeAttribute('src');
      previewImg.style.display = 'none';
      previewText.style.display = 'block';
      previewText.textContent = url ? 'Image URL must start with http:// or https://' : 'Paste an image URL to preview it here';
    }
  };
  previewImg.addEventListener('load', () => {
    previewImg.style.display = 'block';
    previewText.style.display = 'none';
  });
  previewImg.addEventListener('error', () => {
    previewImg.style.display = 'none';
    previewText.style.display = 'block';
    previewText.textContent = 'Could not load preview — check the URL';
  });
  imageInput.addEventListener('input', updatePreview);
  updatePreview();

  const tagsInput = h('input', {
    class: 'input',
    id: 'f-tags',
    type: 'text',
    placeholder: 'markets, rates, economy',
    value: (a.tags || []).join(', '),
    autocomplete: 'off',
  });

  const updateSlugFromTitle = () => {
    if (editor.slugTouched) return;
    slugInput.value = slugify(titleInput.value);
  };

  titleInput.addEventListener('input', () => {
    updateSlugFromTitle();
    if (!isEdit && !editor.slugTouched && els.saveHint) {
      els.saveHint.textContent = `New article · slug: ${slugInput.value || 'auto'}`;
    }
  });

  slugInput.addEventListener('input', () => {
    editor.slugTouched = slugInput.value.trim().length > 0;
    const cleaned = slugInput.value
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-{2,}/g, '-');
    if (cleaned !== slugInput.value) {
      const pos = slugInput.selectionStart;
      slugInput.value = cleaned;
      slugInput.setSelectionRange(pos, pos);
    }
  });

  // --- layout ---
  const form = h(
    'form',
    { class: 'editor-form', id: 'editor-form', novalidate: true },
    h(
      'div',
      { class: 'editor-grid' },
      h(
        'section',
        { class: 'panel editor-main' },
        field({
          name: 'title',
          label: 'Title',
          control: titleInput,
          meta: titleCount,
          hint: 'Headline shown on cards and the article page',
        }),
        field({
          name: 'slug',
          label: 'Slug',
          control: h('div', { class: 'slug-wrap' }, h('span', { class: 'slug-prefix' }, '/article/'), slugInput),
          hint: 'URL identifier — generated from the title until you edit it yourself',
        }),
        field({
          name: 'summary',
          label: 'Summary',
          control: summaryInput,
          meta: summaryCount,
          hint: 'Lead paragraph shown under the headline and on cards',
        }),
        contentFieldEl,
        galleryFieldEl
      ),
      h(
        'aside',
        { class: 'editor-side' },
        h(
          'section',
          { class: 'panel' },
          field({ name: 'category', label: 'Category', control: categorySelect }),
          field({ name: 'author', label: 'Author', control: authorInput }),
          adminMode ? field({ name: 'publishedAt', label: 'Published at', control: publishedInput }) : null,
          adminMode
            ? h(
                'label',
                { class: 'check-row', for: 'f-featured' },
                featuredInput,
                h('span', {}, h('b', {}, 'Featured story'), h('small', {}, 'Highlight this article in the homepage hero area'))
              )
            : h(
                'p',
                { class: 'field-hint writer-note', id: 'writer-note' },
                'Articles you submit are reviewed by an administrator before they appear on the website. Featured placement and publication date are managed by administrators.'
              )
        ),
        isEdit
          ? h(
              'section',
              { class: 'panel editor-stats' },
              h('div', {}, h('b', {}, numberFmt.format(a.views || 0)), a.views === 1 ? 'view' : 'views'),
              h('div', {}, h('b', {}, formatDate(a.publishedAt)), 'published'),
              h('div', {}, h('b', {}, a.updatedAt ? formatDate(a.updatedAt) : '—'), 'last saved')
            )
          : null,
        h(
          'section',
          { class: 'panel' },
          field({ name: 'image', label: 'Cover image URL', control: imageInput, hint: 'Main image at the top of the article and on cards' }),
          previewBox
        ),
        h(
          'section',
          { class: 'panel' },
          field({ name: 'tags', label: 'Tags', control: tagsInput, hint: 'Comma-separated · up to 12 tags · shown as #chips on the article page' })
        )
      )
    )
  );

  // clear field errors while typing
  const clearFieldError = (target) => {
    const wrap = target.closest?.('.field');
    if (wrap && wrap.classList.contains('has-error')) {
      wrap.classList.remove('has-error');
      const err = wrap.querySelector('.field-error');
      if (err) err.textContent = '';
    }
  };
  form.addEventListener('input', (e) => clearFieldError(e.target));
  form.addEventListener('change', (e) => clearFieldError(e.target));

  const collect = () => ({
    title: titleInput.value,
    slug: slugInput.value,
    summary: summaryInput.value,
    content: contentInput.value,
    category: categorySelect.value,
    author: authorInput.value,
    image: imageInput.value,
    gallery: gallery
      .map((g) => ({ url: String(g.url || '').trim(), caption: String(g.caption || '').trim() }))
      .filter((g) => g.url),
    tags: tagsInput.value
      .split(/[,،]/)
      .map((t) => t.trim())
      .filter(Boolean),
    featured: adminMode ? featuredInput.checked : false,
    publishedAt: adminMode ? (publishedInput.value ? new Date(publishedInput.value).toISOString() : '') : '',
  });

  const validateLocal = (values) => {
    const errors = {};
    if (!values.title.trim()) errors.title = 'Title is required.';
    else if (values.title.trim().length > 160) errors.title = 'Title must be 160 characters or fewer.';
    if (!values.category) errors.category = 'Please choose a category.';
    if (!values.author.trim()) errors.author = 'Author is required.';
    if (!values.summary.trim()) errors.summary = 'Summary is required.';
    else if (values.summary.trim().length > 400) errors.summary = 'Summary must be 400 characters or fewer.';
    if (values.content.trim().length < 40) errors.content = 'Content must be at least 40 characters.';
    if (values.image.trim() && !SAFE_IMAGE_URL.test(values.image.trim())) {
      errors.image = 'Image URL must start with http:// or https://.';
    }
    if (values.gallery.some((g) => !SAFE_IMAGE_URL.test(g.url))) {
      errors.gallery = 'Every gallery image needs a valid http(s) URL.';
    }
    if (values.gallery.length > MAX_GALLERY) {
      errors.gallery = `A gallery can hold up to ${MAX_GALLERY} images.`;
    }
    if (adminMode && (!values.publishedAt || Number.isNaN(new Date(values.publishedAt).getTime()))) {
      errors.publishedAt = 'Published date is invalid.';
    }
    return errors;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.saving) return;

    const values = collect();
    const errors = validateLocal(values);
    for (const wrap of form.querySelectorAll('.field')) {
      const name = wrap.dataset.field;
      const errEl = wrap.querySelector('.field-error');
      const message = errors[name] || '';
      wrap.classList.toggle('has-error', Boolean(message));
      if (errEl) errEl.textContent = message;
    }
    const firstError = Object.keys(errors)[0];
    if (firstError) {
      const control = form.querySelector(`#f-${firstError === 'publishedAt' ? 'published' : firstError}`);
      control?.focus();
      if (firstError === 'gallery') galleryFieldEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      toast(errors[firstError], 'error');
      return;
    }

    const setSaving = (saving) => {
      state.saving = saving;
      saveBtn.disabled = saving;
      saveBtn.textContent = saving ? savingLabel : saveLabel;
    };

    setSaving(true);
    const res = await window.admin.save({ id: editor.id, article: values });
    setSaving(false);
    if (!ensureSession(res)) return;

    if (!res.ok) {
      toast(res.error, 'error');
      return;
    }

    const notice = adminMode
      ? isEdit
        ? 'Changes saved'
        : 'Article published'
      : isEdit && a.status === 'published'
        ? 'Changes submitted for approval'
        : 'Article submitted for approval';
    toast(notice, 'success');
    await loadBootstrap();
    state.view = 'list';
    state.filters.page = 1;
    renderSidebarActive();
    renderListView();
    loadList();
  });

  viewRoot.appendChild(header);
  const banner = buildReviewBanner();
  if (banner) viewRoot.appendChild(banner);
  viewRoot.appendChild(form);

  if (!isEdit) {
    titleInput.focus();
  }
}

// ---------- global keys ----------

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    if (state.view === 'editor') {
      e.preventDefault();
      document.getElementById('editor-form')?.requestSubmit();
    }
  }
});

// ---------- boot ----------

function bindIdleWatcher() {
  if (idleBound) return;
  idleBound = true;
  const bump = () => {
    if (idleTimer) resetIdleTimer();
  };
  for (const eventName of ['pointerdown', 'keydown', 'wheel']) {
    document.addEventListener(eventName, bump, { capture: true, passive: true });
  }
}

async function bootApp() {
  buildShell();
  renderListView();
  bindIdleWatcher();
  resetIdleTimer();
  await loadBootstrap();
  if (state.view === 'list') {
    renderListView();
    loadList();
  }
}

async function init() {
  let res;
  try {
    res = await window.admin.authStatus();
  } catch {
    res = { ok: false, error: 'Could not reach the application service.' };
  }
  if (!res || !res.ok) {
    renderBootError(res?.error || 'Could not read the account state.');
    return;
  }
  state.siteUrl = res.data.siteUrl || DEFAULT_SITE_URL;
  if (!res.data.authed) {
    renderAuth(res.data);
    return;
  }
  state.user = res.data.user || null;
  state.username = res.data.user?.username || '';
  await bootApp();
}

init();
