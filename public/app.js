(() => {
  'use strict';

  const STORAGE_KEY = 'shelfguard_app_v3';
  const CATALOG_KEY = 'shelfguard_barcode_catalog_v1';

  const DEFAULT_CATALOG = {
    '8901058851595': { name: 'Instant Noodles Pack', category: 'Groceries', days: 180, price: 14 },
    '8901725121112': { name: 'Iodized Salt 1kg', category: 'Groceries', days: 365, price: 28 },
    '8901262010023': { name: 'Salted Butter 100g', category: 'Dairy', days: 90, price: 58 },
    '8901491101837': { name: 'Classic Biscuit Pack', category: 'Bakery', days: 120, price: 10 },
    '8901396317203': { name: 'Antiseptic Liquid 250ml', category: 'Medicines', days: 540, price: 145 },
  };

  const CATEGORY_TIPS = {
    Dairy: 'Tip: Store refrigerated below 4°C; check seal before use.',
    Medicines: 'Tip: Keep in a cool, dry place away from direct sunlight.',
    Bakery: 'Tip: Keep airtight; prioritize consumption before staleness.',
    'Fruits & Veg': 'Tip: Separate ripe items to avoid faster spoilage.',
    Groceries: 'Tip: Store in dry airtight containers (FIFO rotation).',
    Cosmetics: 'Tip: Check Period-After-Opening (PAO) symbol on pack.',
    Beverages: 'Tip: Refrigerate once opened and consume within 48 hours.',
    Other: 'Tip: Label container with a ShelfGuard QR sticker.',
  };

  const CATEGORY_ICONS = {
    Dairy: '🥛',
    Medicines: '💊',
    Bakery: '🍞',
    'Fruits & Veg': '🥬',
    Groceries: '🛒',
    Cosmetics: '🧴',
    Beverages: '🥤',
    Other: '📦',
  };

  let store = loadLocalStore();
  let barcodeCatalog = loadCatalog();
  let serverHealth = { whatsappCloudConfigured: false, webhookConfigured: false, razorpayConfigured: false, online: false };
  let activeFilter = 'all';
  let activeCategoryFilter = 'all';
  let viewMode = localStorage.getItem('sg_view_mode') === 'compact' ? 'compact' : 'cards';
  let pageSize = 12;
  let currentPage = 1;
  let searchQuery = '';
  let sortBy = 'expiry';
  let signupType = 'home';
  let loginType = 'home';
  let selectedLoginUserId = null;
  let pendingDeleteUserId = null;
  let lastUndoAction = null;
  let toastTimer = null;
  let cameraStream = null;
  let scanFrameId = null;
  let html5Scanner = null;
  let pendingImportedItems = [];
  let selectedAppRating = 5;
  let returnUserIdBeforeSwitch = null;
  let currentTheme = localStorage.getItem('shelfguard_theme_v1') === 'dark' ? 'dark' : 'light';
  let currentLang = localStorage.getItem('shelfguard_lang_v1') === 'hi' ? 'hi' : 'en';
  let selectedCalendarDate = '';
  let clearanceDiscountPct = 20;
  let clearanceSelectedIds = new Set();

  const $ = (id) => document.getElementById(id);

  function createDefaultStore() {
    return { activeUserId: null, users: [], metrics: { installs: 0 } };
  }

  function normalizeUser(u) {
    const type = u?.type === 'shop' ? 'shop' : 'home';
    const rawWa = String(u?.whatsappNumber || '');
    const cleanWa = normalizeWhatsapp(rawWa) || rawWa.replace(/\D/g, '');
    return {
      id: String(u?.id || `usr_${Date.now()}`),
      type,
      accountName: String(u?.accountName || (type === 'shop' ? 'My Shop' : 'My Home')),
      whatsappNumber: cleanWa,
      pin: String(u?.pin || ''),
      defaultReminderDays: Number(u?.defaultReminderDays || (type === 'shop' ? 15 : 3)),
      alertTime: /^\d{2}:\d{2}$/.test(String(u?.alertTime || '')) ? u.alertTime : '09:00',
      notificationsEnabled: u?.notificationsEnabled !== false,
      lastAlertDate: String(u?.lastAlertDate || ''),
      lastAlertSignature: String(u?.lastAlertSignature || ''),
      alertLogs: Array.isArray(u?.alertLogs) ? u.alertLogs.slice(0, 30) : [],
      isPro: Boolean(u?.isPro),
      proPlan: String(u?.proPlan || ''),
      createdAt: String(u?.createdAt || new Date().toISOString()),
      items: Array.isArray(u?.items) ? u.items : [],
      history: Array.isArray(u?.history) ? u.history : [],
    };
  }

  function deduplicateUsers(rawUsers) {
    const map = new Map();
    for (const raw of rawUsers) {
      const u = normalizeUser(raw);
      const key = `${u.whatsappNumber}|${u.type}`;
      const existing = map.get(key);
      if (!existing || u.items.length > existing.items.length) {
        map.set(key, u);
      }
    }
    return Array.from(map.values());
  }

  function normalizeStore(raw) {
    if (!raw || typeof raw !== 'object') return createDefaultStore();
    const users = Array.isArray(raw.users) ? deduplicateUsers(raw.users) : [];
    const activeExists = users.some((u) => u.id === raw.activeUserId);
    return {
      activeUserId: activeExists ? raw.activeUserId : null,
      users,
      metrics: { installs: Number(raw.metrics?.installs || 0) },
    };
  }

  function getActiveAccount() {
    if (!store.activeUserId) return null;
    return store.users.find((u) => u.id === store.activeUserId) || null;
  }

  function isShopAccount() {
    const acct = getActiveAccount();
    return Boolean(acct && acct.type === 'shop');
  }

  // ---------- Phone Normalization & Validation ----------
  function normalizeWhatsapp(raw) {
    const digits = String(raw || '').replace(/\D/g, '').replace(/^0+/, '');
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      return `91${digits}`;
    }
    if (digits.length >= 10 && digits.length <= 15) {
      return digits;
    }
    return '';
  }

  function formatDisplayWhatsapp(digits) {
    return digits ? `+${digits}` : 'Not linked';
  }

  // ---------- Date Helpers (Local Midnight) ----------
  function todayLocal() {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }

  function parseLocalDate(str) {
    if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return todayLocal();
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function formatDateInput(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addDays(baseDate, days) {
    const d = new Date(baseDate.getTime());
    d.setDate(d.getDate() + Number(days || 0));
    return d;
  }

  function daysUntil(expiryStr) {
    const diffMs = parseLocalDate(expiryStr).getTime() - todayLocal().getTime();
    return Math.round(diffMs / 86400000);
  }

  function formatReadableDate(str) {
    return parseLocalDate(str).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  // ---------- Persistence ----------
  function loadLocalStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? normalizeStore(JSON.parse(raw)) : createDefaultStore();
    } catch {
      return createDefaultStore();
    }
  }

  function loadCatalog() {
    try {
      const raw = localStorage.getItem(CATALOG_KEY);
      return raw ? { ...DEFAULT_CATALOG, ...JSON.parse(raw) } : { ...DEFAULT_CATALOG };
    } catch {
      return { ...DEFAULT_CATALOG };
    }
  }

  function cloudEnabled() {
    return Boolean(window.ShelfGuardCloud && window.ShelfGuardCloud.isConfigured());
  }

  function apiBase() {
    return window.ShelfGuardCloud ? window.ShelfGuardCloud.getConfig().backendUrl : '';
  }

  async function saveStore(syncRemote = true) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    if (syncRemote) {
      const acct = getActiveAccount();
      if (cloudEnabled() && acct && acct.pin && !String(acct.id).startsWith('demo_')) {
        try {
          await window.ShelfGuardCloud.syncAccount(acct, acct.pin);
        } catch {
          // Offline fallback continues via localStorage
        }
      }
      try {
        await fetch(`${apiBase()}/api/store`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(store),
        });
      } catch {
        // Static hosting or offline mode uses localStorage seamlessly
      }
    }
  }

  async function fetchServerStatusAndHydrate() {
    try {
      const healthRes = await fetch(`${apiBase()}/api/health`);
      if (healthRes.ok) {
        const h = await healthRes.json();
        serverHealth = {
          online: true,
          whatsappCloudConfigured: Boolean(h.whatsappCloudConfigured),
          webhookConfigured: Boolean(h.webhookConfigured),
          razorpayConfigured: Boolean(h.razorpayConfigured),
        };
      }
    } catch {
      serverHealth = { online: false, whatsappCloudConfigured: false, webhookConfigured: false, razorpayConfigured: false };
    }

    try {
      const res = await fetch(`${apiBase()}/api/store`);
      if (!res.ok) return;
      const remote = normalizeStore(await res.json());
      if (remote.users.length > 0 && store.users.length === 0) {
        store = remote;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
        render();
      }
    } catch {
      // Ignore when served without Node backend
    }

    const active = getActiveAccount();
    if (active && cloudEnabled() && window.ShelfGuardCloud?.checkProStatus) {
      try {
        const proRes = await window.ShelfGuardCloud.checkProStatus(active.id);
        if (proRes && proRes.ok && Boolean(proRes.isPro) !== Boolean(active.isPro)) {
          active.isPro = Boolean(proRes.isPro);
          active.proPlan = proRes.proPlan || active.proPlan || '';
          saveStore(false);
          render();
        }
      } catch {
        // Ignore if sg_check_pro SQL is not created yet
      }
    }
  }

  // ---------- Auth View (Sign Up & Log In) ----------
  function showAuthTab(tab) {
    const isSignup = tab === 'signup';
    $('tabSignup').classList.toggle('active', isSignup);
    $('tabLogin').classList.toggle('active', !isSignup);
    $('signupForm').classList.toggle('hidden', !isSignup);
    $('loginForm').classList.toggle('hidden', isSignup);
    $('signupError').classList.add('hidden');
    $('loginError').classList.add('hidden');
    if (!isSignup) renderSavedLoginChips();
  }

  function setSignupType(type) {
    signupType = type === 'shop' ? 'shop' : 'home';
    $('signupTypeHome').classList.toggle('active', signupType === 'home');
    $('signupTypeShop').classList.toggle('active', signupType === 'shop');
    $('signupNameLabel').textContent =
      signupType === 'shop' ? 'Shop / Business Name *' : 'Full Name / Home Name *';
    $('signupName').placeholder =
      signupType === 'shop' ? 'e.g. Green Mart Kirana' : 'e.g. Rahul Home Kitchen';
    $('signupRemindDays').value = signupType === 'shop' ? '15' : '3';
  }

  function setLoginType(type) {
    loginType = type === 'shop' ? 'shop' : 'home';
    $('loginTypeHome').classList.toggle('active', loginType === 'home');
    $('loginTypeShop').classList.toggle('active', loginType === 'shop');
  }

  function showDeleteForgotMode(showForgot) {
    $('deletePinGroup').classList.toggle('hidden', showForgot);
    $('deletePinActions').classList.toggle('hidden', showForgot);
    $('deleteForgotPanel').classList.toggle('hidden', !showForgot);
    $('deleteAccountPin').required = !showForgot;
    $('deleteAccountError').classList.add('hidden');
    $('deleteRecoveryError').classList.add('hidden');
  }

  async function executeDeleteAccount(target, auth = {}) {
    if (cloudEnabled() && !String(target.id).startsWith('demo_')) {
      const res = await window.ShelfGuardCloud.deleteAccount(target.id, auth);
      if (!res.ok && res.error !== 'NOT_FOUND') {
        showToast('Cloud delete verification failed.');
        return;
      }
    }
    store.users = store.users.filter((u) => u.id !== target.id);
    if (store.activeUserId === target.id) {
      store.activeUserId = null;
    }
    if (selectedLoginUserId === target.id) {
      selectedLoginUserId = null;
    }
    pendingDeleteUserId = null;
    saveStore();
    closeModal('deleteAccountModal');
    closeModal('settingsModal');
    closeModal('accountModal');
    render();
    showToast(`Deleted account "${target.accountName}".`);
  }

  function deleteAccountById(userId) {
    const target = store.users.find((u) => u.id === userId);
    if (!target) return false;
    pendingDeleteUserId = userId;
    const typeLabel = target.type === 'shop' ? 'Shop Account' : 'Home Account';
    const last4 = String(target.whatsappNumber || '').slice(-4);
    $('deleteAccountSummary').textContent =
      `You are about to permanently delete "${target.accountName}" (${typeLabel}, +${target.whatsappNumber}) and all ${target.items.length} item(s).`;
    $('deleteMaskedHint').textContent =
      `Enter your full registered WhatsApp number ending in ••••${last4} to delete without PIN (OTP verification will replace this in Phase 2).`;
    $('deleteAccountPin').value = '';
    $('deleteRecoveryWhatsapp').value = '';
    showDeleteForgotMode(false);
    openModal('deleteAccountModal');
    setTimeout(() => $('deleteAccountPin').focus(), 50);
    return true;
  }

  function renderSavedLoginChips() {
    const box = $('savedAccountsBox');
    const list = $('savedAccountsList');
    list.innerHTML = '';
    if (store.users.length === 0) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    for (const user of store.users) {
      const wrap = document.createElement('div');
      wrap.className = 'saved-account-pill';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'saved-account-chip';
      const icon = user.type === 'shop' ? '🏪' : '🏠';
      btn.textContent = `${icon} ${user.accountName} (+${user.whatsappNumber})`;
      btn.addEventListener('click', () => {
        selectedLoginUserId = user.id;
        setLoginType(user.type);
        $('loginWhatsapp').value = user.whatsappNumber;
        $('loginPin').value = '';
        $('loginPin').focus();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-delete-btn';
      delBtn.title = `Delete ${user.accountName}`;
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => deleteAccountById(user.id));

      wrap.appendChild(btn);
      wrap.appendChild(delBtn);
      list.appendChild(wrap);
    }
  }

  function openAccountSwitcherModal() {
    const list = $('modalAccountsList');
    list.innerHTML = '';
    for (const user of store.users) {
      const row = document.createElement('div');
      row.className = 'account-row-wrap';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `account-option-card${user.id === store.activeUserId ? ' selected' : ''}`;
      const icon = user.type === 'shop' ? '🏪' : '🏠';
      const label = user.type === 'shop' ? 'Shop Account' : 'Home Account';
      card.innerHTML = `
        <div class="account-option-head">
          <span class="account-emoji">${icon}</span>
          <div>
            <strong>${escapeHtml(user.accountName)} (${label})</strong>
            <span class="account-meta">${user.items.length} active items • +${escapeHtml(user.whatsappNumber)}</span>
          </div>
        </div>
        <p>${user.id === store.activeUserId ? 'Currently active account' : 'Click to switch to this account'}</p>
      `;
      card.addEventListener('click', () => {
        store.activeUserId = user.id;
        activeFilter = 'all';
        searchQuery = '';
        $('searchInput').value = '';
        saveStore();
        closeModal('accountModal');
        render();
        runAutoExpiryEngine();
        showToast(`Switched to ${user.accountName}`);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'account-delete-btn';
      delBtn.title = `Delete ${user.accountName}`;
      delBtn.textContent = '🗑️';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteAccountById(user.id);
      });

      row.appendChild(card);
      row.appendChild(delBtn);
      list.appendChild(row);
    }
    openModal('accountModal');
  }

  // ---------- Item Classification ----------
  function getItemStatus(item) {
    const acct = getActiveAccount();
    const left = daysUntil(item.expiryDate);
    const threshold = Number(item.remindDays ?? acct?.defaultReminderDays ?? 3);
    if (left < 0) return { key: 'expired', left, label: `Expired ${Math.abs(left)}d ago` };
    if (left === 0) return { key: 'soon', left, label: 'Expires Today!' };
    if (left <= threshold) return { key: 'soon', left, label: `${left}d left` };
    return { key: 'safe', left, label: `${left}d left` };
  }

  // ---------- Rendering ----------
  function render() {
    const acct = getActiveAccount();
    const isLoggedIn = Boolean(acct);

    $('authView').classList.toggle('hidden', isLoggedIn);
    $('appShell').classList.toggle('hidden', !isLoggedIn);

    if (!isLoggedIn) {
      const backBtn = $('btnBackToAppFromAuth');
      const prevUser = returnUserIdBeforeSwitch
        ? store.users.find((u) => u.id === returnUserIdBeforeSwitch)
        : null;
      if (backBtn) {
        if (prevUser) {
          backBtn.textContent = `← Back to ${prevUser.accountName}`;
          backBtn.classList.remove('hidden');
        } else {
          backBtn.classList.add('hidden');
        }
      }
      renderSavedLoginChips();
      return;
    }

    const shop = acct.type === 'shop';
    const defaultDays = Number(acct.defaultReminderDays || (shop ? 15 : 3));

    $('appShell').classList.toggle('theme-shop', shop);
    $('accountSubtitle').textContent = shop
      ? `${acct.accountName} • Shop Account`
      : `${acct.accountName} • Home Account`;

    const strip = $('accountStrip');
    strip.classList.toggle('is-shop', shop);
    $('activeAccountBadge').textContent = shop ? 'SHOP ACCOUNT' : 'HOME ACCOUNT';
    $('activeAccountDesc').textContent = shop
      ? `${acct.accountName}: Batches, racks & clearance tracking.`
      : `${acct.accountName}: Household groceries, dairy & medicines.`;
    $('activeWaPill').textContent = `💬 WhatsApp Alerts: ${formatDisplayWhatsapp(acct.whatsappNumber)}`;

    $('statSoonHint').textContent = `Within ${defaultDays} days`;
    $('statSafeHint').textContent = `> ${defaultDays} days left`;
    document.querySelectorAll('.shop-only').forEach((el) => el.classList.toggle('hidden', !shop));

    let soonCount = 0;
    let expiredCount = 0;
    let safeCount = 0;
    let soonValue = 0;
    let expiredValue = 0;
    const urgentItems = [];

    for (const item of acct.items) {
      const st = getItemStatus(item);
      const val = Number(item.price || 0) * Number(item.qty || 1);
      if (st.key === 'expired') {
        expiredCount++;
        expiredValue += val;
        urgentItems.push({ item, st });
      } else if (st.key === 'soon') {
        soonCount++;
        soonValue += val;
        urgentItems.push({ item, st });
      } else {
        safeCount++;
      }
    }

    const savedValue = acct.history
      .filter((h) => h.outcome === 'used')
      .reduce((acc, h) => acc + Number(h.price || 0) * Number(h.qty || 1), 0);

    $('statSoon').textContent = String(soonCount);
    $('statExpired').textContent = String(expiredCount);
    $('statSafe').textContent = String(safeCount);
    $('statSaved').textContent = `₹${savedValue}`;
    $('statSoonHint').textContent = soonValue > 0 ? `Within ${defaultDays}d • ₹${soonValue} risk` : `Within ${defaultDays} days`;
    $('statExpiredHint').textContent = expiredValue > 0 ? `₹${expiredValue} loss risk` : 'Needs attention';
    $('statSavedCount').textContent = `${acct.history.length} items completed`;
    $('alertCountBadge').textContent = String(soonCount + expiredCount);

    $('btnBulkClearExpired').classList.toggle('hidden', expiredCount === 0 || activeFilter === 'history');

    const banner = $('reminderBanner');
    const permGranted = 'Notification' in window && Notification.permission === 'granted';
    $('btnEnableBrowserPush').classList.toggle('hidden', permGranted || !('Notification' in window));

    if (urgentItems.length > 0) {
      banner.classList.remove('hidden');
      $('reminderHeadline').textContent = shop
        ? expiredCount > 0
          ? `🏪 Shop Stock Alert: ${expiredCount} expired, ${soonCount} near expiry`
          : `🏪 Shop Stock Alert: ${soonCount} batch(es) near expiry`
        : expiredCount > 0
          ? `🏠 Home Reminder: ${expiredCount} expired, ${soonCount} expiring soon`
          : `🏠 Home Reminder: ${soonCount} item(s) expiring soon`;
      $('autoAlertStatusLine').textContent = permGranted
        ? `🟢 Auto-notifications active • Daily check at ${acct.alertTime || '09:00'}`
        : `🟡 Allow browser notifications once so alerts pop up automatically at ${acct.alertTime || '09:00'}`;
    } else {
      banner.classList.add('hidden');
    }

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === activeFilter);
    });

    document.querySelectorAll('.stat-card').forEach((card) => {
      card.classList.toggle('active-filter', card.dataset.filter === activeFilter);
    });

    const urgentTotal = soonCount + expiredCount;
    const mnavBadge = $('mnavExpiringBadge');
    mnavBadge.textContent = String(urgentTotal);
    mnavBadge.classList.toggle('hidden', urgentTotal === 0);

    syncMobileNavActive();
    syncProUi(acct);
    renderWeeklyCalendarAndSummary(acct);
    renderList();
  }

  function syncMobileNavActive(forcedId = null) {
    const stickerOpen = !$('stickerModal').classList.contains('hidden');
    const settingsOpen = !$('settingsModal').classList.contains('hidden');
    const activeId =
      forcedId ||
      (stickerOpen
        ? 'mnavSticker'
        : settingsOpen
          ? 'mnavSettings'
          : activeFilter === 'soon'
            ? 'mnavSoon'
            : activeFilter === 'all'
              ? 'mnavAll'
              : null);

    document.querySelectorAll('#mobileNav .mnav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.id === activeId);
    });
  }

  function sortActiveEntries(entries) {
    const copy = [...entries];
    if (sortBy === 'newest') {
      copy.sort((a, b) => Number(b.item.createdAt || 0) - Number(a.item.createdAt || 0));
    } else if (sortBy === 'value') {
      copy.sort(
        (a, b) =>
          Number(b.item.price || 0) * Number(b.item.qty || 1) -
          Number(a.item.price || 0) * Number(a.item.qty || 1)
      );
    } else if (sortBy === 'name') {
      copy.sort((a, b) => a.item.name.localeCompare(b.item.name));
    } else {
      copy.sort((a, b) => a.st.left - b.st.left);
    }
    return copy;
  }

  function renderList() {
    const acct = getActiveAccount();
    if (!acct) return;
    const shop = acct.type === 'shop';
    const container = $('itemsList');
    const empty = $('emptyState');
    const q = searchQuery.trim().toLowerCase();

    let rows = [];
    if (activeFilter === 'history') {
      rows = [...acct.history].sort((a, b) => new Date(b.closedAt) - new Date(a.closedAt));
    } else {
      const filtered = acct.items
        .map((item) => ({ item, st: getItemStatus(item) }))
        .filter(({ st }) => activeFilter === 'all' || st.key === activeFilter);
      rows = sortActiveEntries(filtered);
    }

    if (q) {
      rows = rows.filter((entry) => {
        const obj = activeFilter === 'history' ? entry : entry.item;
        const hay = `${obj.name} ${obj.category} ${obj.code || ''} ${obj.batch || ''} ${obj.rack || ''}`.toLowerCase();
        return hay.includes(q);
      });
    }

    // Build dynamic category filter counts for the current list
    const catSelect = $('categoryFilterSelect');
    if (catSelect) {
      const catCounts = new Map();
      for (const entry of rows) {
        const obj = activeFilter === 'history' ? entry : entry.item;
        const cat = String(obj.category || 'Other').trim() || 'Other';
        catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
      }
      catSelect.innerHTML = '';
      const allOpt = document.createElement('option');
      allOpt.value = 'all';
      allOpt.textContent = `All Categories (${rows.length})`;
      catSelect.appendChild(allOpt);

      for (const [cat, cnt] of Array.from(catCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = `${cat} (${cnt})`;
        catSelect.appendChild(opt);
      }
      if (activeCategoryFilter !== 'all' && !catCounts.has(activeCategoryFilter)) {
        activeCategoryFilter = 'all';
      }
      catSelect.value = activeCategoryFilter;
    }

    if (activeCategoryFilter !== 'all') {
      rows = rows.filter((entry) => {
        const obj = activeFilter === 'history' ? entry : entry.item;
        return (String(obj.category || 'Other').trim() || 'Other') === activeCategoryFilter;
      });
    }

    if (activeFilter !== 'history' && selectedCalendarDate) {
      rows = rows.filter((entry) => entry.item.expiryDate === selectedCalendarDate);
    }

    const SECTION_TITLES = currentLang === 'hi'
      ? {
          all: 'सभी सक्रिय आइटम',
          soon: 'जल्द एक्सपायर होने वाले',
          expired: 'एक्सपायर हो चुके',
          safe: 'ताज़ा / सुरक्षित आइटम',
          history: 'इतिहास (पूरे हुए)',
        }
      : {
          all: 'All Active Items',
          soon: 'Expiring Soon',
          expired: 'Expired Items',
          safe: 'Fresh / Safe Items',
          history: 'Completed History',
        };
    const baseTitle = SECTION_TITLES[activeFilter] || 'Items';
    $('listSectionTitle').textContent =
      activeFilter !== 'history' && selectedCalendarDate
        ? `${baseTitle} (${formatReadableDate(selectedCalendarDate)})`
        : baseTitle;
    $('listCountPill').textContent = `${rows.length} ${currentLang === 'hi' ? 'आइटम' : `item${rows.length === 1 ? '' : 's'}`}`;

    const isCompact = viewMode === 'compact';
    container.classList.toggle('is-compact', isCompact);
    $('btnViewCards').classList.toggle('active', !isCompact);
    $('btnViewCompact').classList.toggle('active', isCompact);

    const pagBar = $('paginationBar');
    container.innerHTML = '';
    if (rows.length === 0) {
      if (pagBar) pagBar.classList.add('hidden');
      empty.classList.remove('hidden');
      $('emptyTitle').textContent =
        activeFilter === 'history'
          ? `No completed items in ${acct.accountName}`
          : `No items in ${acct.accountName}`;
      $('emptyDesc').textContent =
        activeFilter === 'history'
          ? 'Items you mark as Finished or Sold will appear here.'
          : 'Scan a QR/barcode or click "Add Item Manually" to create your first entry.';
      return;
    }

    empty.classList.add('hidden');

    const limit = pageSize === 'all' ? rows.length : Math.max(1, Number(pageSize || 12));
    const totalPages = Math.max(1, Math.ceil(rows.length / limit));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;

    const startIdx = (currentPage - 1) * limit;
    const endIdx = Math.min(rows.length, startIdx + limit);
    const pageRows = rows.slice(startIdx, endIdx);

    const frag = document.createDocumentFragment();
    for (const entry of pageRows) {
      if (activeFilter === 'history') {
        frag.appendChild(buildHistoryCard(entry));
      } else {
        frag.appendChild(buildActiveCard(entry.item, entry.st, shop));
      }
    }
    container.appendChild(frag);

    if (pagBar) {
      pagBar.classList.remove('hidden');
      $('paginationInfo').textContent = `Showing ${startIdx + 1}–${endIdx} of ${rows.length}`;
      $('pageIndicator').textContent = `${currentPage} / ${totalPages}`;
      $('btnPagePrev').disabled = currentPage <= 1;
      $('btnPageNext').disabled = currentPage >= totalPages;
      $('pageSizeSelect').value = String(pageSize);
    }
  }

  function buildActiveCard(item, st, shop) {
    const card = document.createElement('article');
    card.className = `item-card status-${st.key}`;

    const pillClass =
      st.key === 'expired' ? 'pill-expired' : st.key === 'soon' ? 'pill-soon' : 'pill-safe';
    const finishLabel = currentLang === 'hi'
      ? (shop ? 'बिक गया' : 'इस्तेमाल हुआ')
      : (shop ? 'Mark Sold' : 'Mark Finished');
    const waLabel = currentLang === 'hi'
      ? (shop && st.key === 'soon' ? '🏷️ ऑफ़र' : 'शेयर')
      : (shop && st.key === 'soon' ? '🏷️ Offer' : 'Share');
    const editLabel = currentLang === 'hi' ? 'बदलें' : 'Edit';
    const stickerLabel = currentLang === 'hi' ? 'स्टिकर' : 'Sticker';
    const deleteLabel = currentLang === 'hi' ? 'हटाएं' : 'Delete';
    const tip = CATEGORY_TIPS[item.category] || CATEGORY_TIPS.Other;
    const catIcon = CATEGORY_ICONS[item.category] || '📦';
    const barColor = st.key === 'expired' ? 'var(--danger)' : st.key === 'soon' ? 'var(--warn)' : 'var(--ok)';
    const barPct = st.left <= 0 ? 100 : Math.max(10, Math.min(100, Math.round((st.left / 30) * 100)));

    card.innerHTML = `
      <div class="item-top">
        <div class="item-identity">
          <span class="cat-avatar" aria-hidden="true">${catIcon}</span>
          <div>
            <h3 class="item-title">${escapeHtml(item.name)}</h3>
            <span class="item-cat">${escapeHtml(item.category)}${item.code ? ` • #${escapeHtml(item.code.slice(0, 18))}` : ''}</span>
          </div>
        </div>
        <span class="status-pill ${pillClass}">${escapeHtml(st.label)}</span>
      </div>
      <div class="freshness-bar" aria-hidden="true">
        <div class="freshness-fill" style="width:${barPct}%;background:${barColor}"></div>
      </div>
      <div class="item-meta">
        <span class="meta-chip">Exp: ${formatReadableDate(item.expiryDate)}</span>
        ${item.price ? `<span class="meta-chip">₹${Number(item.price) * Number(item.qty || 1)}</span>` : ''}
        ${shop && item.batch ? `<span class="meta-chip">Batch: ${escapeHtml(item.batch)}</span>` : ''}
        ${shop && item.rack ? `<span class="meta-chip">Rack: ${escapeHtml(item.rack)}</span>` : ''}
        <span class="qty-stepper" title="Adjust quantity">
          <button type="button" class="qty-btn" data-action="dec">−</button>
          <strong>${item.qty || 1}</strong>
          <button type="button" class="qty-btn" data-action="inc">+</button>
        </span>
      </div>
      ${item.notes ? `<div class="muted-note" style="margin:0">${escapeHtml(item.notes)}</div>` : ''}
      ${st.key !== 'safe' ? `<div class="tip-pill">${escapeHtml(tip)}</div>` : ''}
      <div class="item-actions">
        <button type="button" class="btn btn-sm btn-finish" data-action="finish">${finishLabel}</button>
        <button type="button" class="btn btn-sm btn-outline" data-action="edit">${editLabel}</button>
        <button type="button" class="btn btn-sm btn-outline" data-action="sticker">${stickerLabel}</button>
        <button type="button" class="btn btn-sm btn-outline" data-action="whatsapp">${waLabel}</button>
        <button type="button" class="btn btn-sm btn-danger-outline" data-action="delete">${deleteLabel}</button>
      </div>
    `;

    card.querySelector('[data-action="dec"]').addEventListener('click', () => adjustQty(item.id, -1));
    card.querySelector('[data-action="inc"]').addEventListener('click', () => adjustQty(item.id, 1));
    card.querySelector('[data-action="finish"]').addEventListener('click', () => markFinished(item.id, 'used'));
    card.querySelector('[data-action="whatsapp"]').addEventListener('click', () => shareSingleWhatsApp(item, st));
    card.querySelector('[data-action="sticker"]').addEventListener('click', () => openStickerForItem(item));
    card.querySelector('[data-action="edit"]').addEventListener('click', () => openItemModal(item));
    card.querySelector('[data-action="delete"]').addEventListener('click', () => removeItem(item.id));
    return card;
  }

  function buildHistoryCard(entry) {
    const card = document.createElement('article');
    card.className = 'item-card status-history';
    const outcomeText = entry.outcome === 'used' ? 'Completed / Sold' : 'Removed';
    card.innerHTML = `
      <div class="item-top">
        <div>
          <h3 class="item-title">${escapeHtml(entry.name)}</h3>
          <span class="item-cat">${escapeHtml(entry.category)} • Closed ${new Date(entry.closedAt).toLocaleDateString('en-IN')}</span>
        </div>
        <span class="status-pill pill-history">${outcomeText}</span>
      </div>
      <div class="item-meta">
        <span>Qty: ${entry.qty || 1}</span>
        ${entry.price ? `<span>Value: ₹${Number(entry.price) * Number(entry.qty || 1)}</span>` : ''}
      </div>
      <div class="item-actions">
        <button type="button" class="btn btn-sm btn-outline" data-action="readd">🔄 Add Again</button>
        <button type="button" class="btn btn-sm btn-danger-outline" data-action="purge">🗑️ Delete</button>
      </div>
    `;
    card.querySelector('[data-action="readd"]').addEventListener('click', () => {
      openItemModal({
        name: entry.name,
        category: entry.category,
        code: entry.code || '',
        qty: entry.qty || 1,
        price: entry.price || '',
        expiryDate: '',
        needsManualExpiry: true,
        manualExpiryText: 'Re-adding from history — enter the expiry date printed on this pack.',
      });
    });
    card.querySelector('[data-action="purge"]').addEventListener('click', () => {
      const acct = getActiveAccount();
      acct.history = acct.history.filter((h) => h.id !== entry.id);
      saveStore();
      render();
    });
    return card;
  }

  // ---------- Item Actions ----------
  function adjustQty(id, delta) {
    const acct = getActiveAccount();
    const item = acct.items.find((i) => i.id === id);
    if (!item) return;
    const nextQty = Number(item.qty || 1) + delta;
    if (nextQty <= 0) {
      markFinished(id, 'used');
      return;
    }
    item.qty = nextQty;
    saveStore();
    render();
  }

  function markFinished(id, outcome) {
    const acct = getActiveAccount();
    const idx = acct.items.findIndex((i) => i.id === id);
    if (idx === -1) return;
    const [removed] = acct.items.splice(idx, 1);
    const histEntry = {
      ...removed,
      outcome,
      closedAt: new Date().toISOString(),
    };
    acct.history.unshift(histEntry);
    saveStore();
    render();

    showToast(`"${removed.name}" marked finished and removed from active alerts.`, () => {
      acct.history = acct.history.filter((h) => h.id !== histEntry.id || h.closedAt !== histEntry.closedAt);
      acct.items.push(removed);
      saveStore();
      render();
    });
  }

  function removeItem(id) {
    const acct = getActiveAccount();
    const idx = acct.items.findIndex((i) => i.id === id);
    if (idx === -1) return;
    const [removed] = acct.items.splice(idx, 1);
    const wasExpired = getItemStatus(removed).key === 'expired';
    const histEntry = wasExpired
      ? { ...removed, outcome: 'removed', closedAt: new Date().toISOString() }
      : null;
    if (histEntry) acct.history.unshift(histEntry);
    saveStore();
    render();

    showToast(`"${removed.name}" removed.`, () => {
      if (histEntry) {
        acct.history = acct.history.filter((h) => h.id !== histEntry.id || h.closedAt !== histEntry.closedAt);
      }
      acct.items.push(removed);
      saveStore();
      render();
    });
  }

  function clearAllExpired() {
    const acct = getActiveAccount();
    const expired = acct.items.filter((i) => getItemStatus(i).key === 'expired');
    if (expired.length === 0) return;
    if (!confirm(`Remove all ${expired.length} expired item(s) from ${acct.accountName}?`)) return;

    const expiredIds = new Set(expired.map((i) => i.id));
    acct.items = acct.items.filter((i) => !expiredIds.has(i.id));
    const closedAt = new Date().toISOString();
    expired.forEach((item) => acct.history.unshift({ ...item, outcome: 'removed', closedAt }));
    saveStore();
    render();
    showToast(`Cleared ${expired.length} expired item(s).`);
  }

  // ---------- Modal Helpers ----------
  function openModal(id) {
    const el = $(id);
    el.classList.remove('hidden');
    const resetScroll = () => {
      const card = el.querySelector('.modal-card');
      const body = el.querySelector('.modal-body');
      if (card) card.scrollTop = 0;
      if (body) body.scrollTop = 0;
    };
    resetScroll();
    requestAnimationFrame(resetScroll);
    syncMobileNavActive();
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
    if (id === 'scannerModal') stopCamera();
    syncMobileNavActive();
  }

  function getKnownProductMap(acct) {
    const map = new Map();
    for (const item of [...(acct?.items || []), ...(acct?.history || [])]) {
      const name = String(item.name || '').trim();
      if (!name) continue;
      if (!map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), {
          name,
          category: item.category || 'Groceries',
          price: item.price ?? '',
        });
      }
    }
    return map;
  }

  function refreshNameHistoryDatalist(acct) {
    const listEl = $('itemNameHistory');
    if (!listEl) return;
    listEl.innerHTML = '';
    const map = getKnownProductMap(acct);
    for (const entry of map.values()) {
      const opt = document.createElement('option');
      opt.value = entry.name;
      listEl.appendChild(opt);
    }
  }

  function openItemModal(prefill = null) {
    const acct = getActiveAccount();
    const isEdit = Boolean(prefill && prefill.id);
    const allowAutoExpiry = isEdit || Boolean(prefill && prefill.fromScanExpiry);
    const showBarcodeHint = Boolean(prefill && (prefill.needsManualExpiry || prefill.manualExpiryText));
    refreshNameHistoryDatalist(acct);
    $('itemModalTitle').textContent = isEdit ? '✏️ Edit Item' : `➕ Add Item (${acct.accountName})`;
    $('btnSaveAndNext').classList.toggle('hidden', isEdit);
    $('fieldId').value = isEdit ? prefill.id : '';
    $('fieldCode').value = prefill?.code || '';
    $('fieldName').value = prefill?.name || '';
    $('fieldCategory').value = prefill?.category || 'Groceries';
    $('fieldExpiry').value = allowAutoExpiry ? prefill?.expiryDate || '' : '';
    $('expiryScanHint').textContent =
      prefill?.manualExpiryText || "Barcodes don't include expiry dates — please enter the date printed on the pack.";
    $('expiryScanHint').classList.toggle('hidden', !showBarcodeHint);
    if ($('formOcrStatus')) {
      $('formOcrStatus').textContent = '';
      $('formOcrStatus').classList.add('hidden');
    }
    $('fieldQty').value = prefill?.qty || 1;
    $('fieldPrice').value = prefill?.price ?? '';
    $('fieldRemindDays').value = prefill?.remindDays ?? acct.defaultReminderDays ?? 3;
    $('fieldBatch').value = prefill?.batch || '';
    $('fieldRack').value = prefill?.rack || '';
    $('fieldNotes').value = prefill?.notes || '';
    openModal('itemModal');
    setTimeout(() => {
      if (prefill?.name && !$('fieldExpiry').value) {
        $('fieldExpiry').focus();
      } else {
        $('fieldName').focus();
      }
    }, 50);
  }

  function makeIsoDate(year, month, day) {
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
    if (year < 1990 || year > 2100 || month < 1 || month > 12) return '';
    const maxDay = new Date(year, month, 0).getDate();
    if (day < 1 || day > maxDay) return '';
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function gs1DateToIso(yyStr, mmStr, ddStr) {
    const yy = Number(yyStr);
    const mm = Number(mmStr);
    if (!Number.isFinite(yy) || mm < 1 || mm > 12) return '';
    const year = 2000 + yy;
    const rawDay = Number(ddStr);
    const maxDay = new Date(year, mm, 0).getDate();
    const day = rawDay === 0 ? maxDay : rawDay;
    return makeIsoDate(year, mm, day);
  }

  function parseNumericValue(raw) {
    const cleaned = String(raw || '').replace(/[^\d.]/g, '');
    if (!cleaned) return '';
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : '';
  }

  function extractGs1Fields(text, out) {
    const gtinMatch = text.match(/(?:\(01\)|(?:^|\x1D)01)(\d{14})/);
    if (gtinMatch && !out.gtin) {
      out.gtin = gtinMatch[1];
    }

    const gs1ExpMatch =
      text.match(/(?:\((?:17|15)\)|\x1D(?:17|15))(\d{2})(\d{2})(\d{2})/) ||
      text.match(/^01\d{14}(?:17|15)(\d{2})(\d{2})(\d{2})/);
    if (gs1ExpMatch && !out.expiryDate) {
      out.expiryDate = gs1DateToIso(gs1ExpMatch[1], gs1ExpMatch[2], gs1ExpMatch[3]);
    }

    const batchMatch = text.match(/(?:\(10\)|\x1D10)([^\x1D()]{1,24})/);
    if (batchMatch && !out.batch) {
      out.batch = batchMatch[1].trim();
    }
  }

  function parseStructuredBarcode(rawCode) {
    const clean = String(rawCode || '')
      .trim()
      .replace(/^\](?:C1|d2|Q3|e0|E0)/, '');

    const out = {
      gtin: '',
      expiryDate: '',
      batch: '',
      name: '',
      category: '',
      price: '',
      qty: '',
      notes: '',
      isOpaqueUrl: false,
    };

    if (!clean) return out;

    // 1. JSON QR payload support
    if (clean.startsWith('{') && clean.endsWith('}')) {
      try {
        const obj = JSON.parse(clean);
        if (obj && typeof obj === 'object') {
          out.expiryDate = normalizeImportedDate(
            obj.expiryDate || obj.expiry || obj.exp || obj.bestBefore || obj.bb || obj.useBy || ''
          );
          out.name = String(obj.name || obj.product || obj.productName || obj.title || obj.item || obj.itemName || '').trim();
          const rawCat = String(obj.category || obj.cat || '').trim();
          if (rawCat) out.category = normalizeImportedCategory(rawCat);
          out.batch = String(obj.batch || obj.lot || obj.batchNo || '').trim();
          out.gtin = String(obj.gtin || obj.barcode || obj.ean || obj.code || '').trim();
          out.price = parseNumericValue(obj.price ?? obj.mrp);
          const q = parseNumericValue(obj.qty ?? obj.quantity);
          if (q !== '' && q > 0) out.qty = Math.round(q);
          out.notes = String(obj.notes || obj.note || obj.description || '').trim();
          return out;
        }
      } catch {
        // continue to URL / GS1 / text patterns
      }
    }

    // 2. URL QR & GS1 Digital Link URL support (e.g. https://id.gs1.org/01/0890.../17/261231/10/B12?name=...)
    if (/^(?:https?|upi|mailto|tel):/i.test(clean)) {
      if (!/^https?:/i.test(clean)) {
        out.isOpaqueUrl = true;
        out.notes = clean;
        return out;
      }
      try {
        const u = new URL(clean);
        const segs = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
        for (let i = 0; i < segs.length - 1; i++) {
          const ai = segs[i];
          const val = segs[i + 1];
          if (ai === '01' && /^\d{8,14}$/.test(val) && !out.gtin) {
            out.gtin = val;
            i++;
          } else if ((ai === '17' || ai === '15') && /^\d{6}$/.test(val) && !out.expiryDate) {
            out.expiryDate = gs1DateToIso(val.slice(0, 2), val.slice(2, 4), val.slice(4, 6));
            i++;
          } else if (ai === '10' && val && !out.batch) {
            out.batch = val.slice(0, 24);
            i++;
          }
        }

        for (const [rawKey, rawVal] of u.searchParams.entries()) {
          const k = rawKey.trim().toLowerCase();
          const v = rawVal.trim();
          if (!v) continue;
          if ((k === 'name' || k === 'product' || k === 'productname' || k === 'title' || k === 'item') && !out.name) {
            out.name = v;
          } else if ((k === 'cat' || k === 'category') && !out.category) {
            out.category = normalizeImportedCategory(v);
          } else if ((k === 'exp' || k === 'expiry' || k === 'expirydate' || k === 'expiry_date' || k === 'bb' || k === 'bestbefore' || k === 'useby') && !out.expiryDate) {
            out.expiryDate = normalizeImportedDate(v);
          } else if ((k === '17' || k === '15') && /^\d{6}$/.test(v) && !out.expiryDate) {
            out.expiryDate = gs1DateToIso(v.slice(0, 2), v.slice(2, 4), v.slice(4, 6));
          } else if ((k === '01' || k === 'gtin' || k === 'ean' || k === 'barcode' || k === 'code') && !out.gtin) {
            out.gtin = v;
          } else if ((k === 'batch' || k === 'lot' || k === '10') && !out.batch) {
            out.batch = v;
          } else if ((k === 'price' || k === 'mrp' || k === 'rate') && out.price === '') {
            out.price = parseNumericValue(v);
          } else if ((k === 'qty' || k === 'quantity') && out.qty === '') {
            const q = parseNumericValue(v);
            if (q !== '' && q > 0) out.qty = Math.round(q);
          }
        }

        if (!out.name && !out.gtin && !out.expiryDate && !out.batch) {
          out.isOpaqueUrl = true;
          out.notes = clean;
        }
        return out;
      } catch {
        out.isOpaqueUrl = true;
        out.notes = clean;
        return out;
      }
    }

    // 3. GS1-128 / GS1 DataMatrix bracketed or FNC1 (\x1D) format
    extractGs1Fields(clean, out);

    // 4. Multi-line / structured key-value QR text (Name:, Product:, Exp:, MRP:, Batch:, Category:, Qty:, Barcode:)
    const segments = clean
      .split(/[\r\n;|]+|,\s*(?=(?:name|product|item|title|cat(?:egory)?|exp(?:iry)?|best\s*before|bb|use\s*by|ed|batch|lot|mrp|price|rate|qty|quantity|barcode|gtin|ean)\s*[:=])/i)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const seg of segments) {
      const kv = seg.match(/^([a-zA-Z][a-zA-Z0-9 _.-]{1,24})\s*[:=]\s*(.+)$/);
      if (!kv) continue;
      const k = kv[1].trim().toLowerCase().replace(/\s+/g, ' ');
      const v = kv[2].trim();
      if (!v) continue;

      if ((k === 'name' || k === 'product' || k === 'product name' || k === 'item' || k === 'item name' || k === 'title') && !out.name) {
        out.name = v;
      } else if ((k === 'category' || k === 'cat' || k === 'type') && !out.category) {
        out.category = normalizeImportedCategory(v);
      } else if ((k === 'expiry' || k === 'expiry date' || k === 'exp' || k === 'exp date' || k === 'ed' || k === 'bb' || k === 'best before' || k === 'use by') && !out.expiryDate) {
        out.expiryDate = normalizeImportedDate(v);
      } else if ((k === 'batch' || k === 'batch no' || k === 'lot' || k === 'lot no') && !out.batch) {
        out.batch = v;
      } else if ((k === 'price' || k === 'mrp' || k === 'rate') && out.price === '') {
        out.price = parseNumericValue(v);
      } else if ((k === 'qty' || k === 'quantity') && out.qty === '') {
        const q = parseNumericValue(v);
        if (q !== '' && q > 0) out.qty = Math.round(q);
      } else if ((k === 'barcode' || k === 'gtin' || k === 'ean' || k === 'code') && !out.gtin) {
        out.gtin = v;
      }
    }

    // 5. Inline expiry pattern e.g. EXP:2026-12-31, BB:12/2026, EXP 20 Dec 2026
    const expRegex = /\b(?:exp(?:iry)?(?:\s*date)?|best\s*before|use\s*by|ed|bb)\s*[:=\-]?\s*(\d{4}[-\/]\d{1,2}[-\/]\d{1,2}|\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}|\d{1,2}[-\/]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4}|[A-Za-z]{3,9}[-\s]\d{4})\b/i;
    if (!out.expiryDate) {
      const kvMatch = clean.match(expRegex);
      if (kvMatch) {
        out.expiryDate = normalizeImportedDate(kvMatch[1]);
      }
    }

    // 6. Plain human-readable QR text (e.g. "Amul Taaza 1L EXP 20/12/2026 MRP 54")
    if (!out.name && !/^\d+$/.test(clean) && !out.gtin) {
      const priceInline = clean.match(/\b(?:mrp|price|rs\.?|inr)\s*[:=\-]?\s*₹?\s*(\d+(?:\.\d{1,2})?)\b/i) || clean.match(/₹\s*(\d+(?:\.\d{1,2})?)/);
      if (priceInline && out.price === '') {
        out.price = parseNumericValue(priceInline[1]);
      }
      const batchInline = clean.match(/\b(?:batch|lot)(?:\s*no)?\s*[:=\-]?\s*([A-Za-z0-9/_-]{2,20})\b/i);
      if (batchInline && !out.batch) {
        out.batch = batchInline[1];
      }

      const stripped = clean
        .replace(expRegex, ' ')
        .replace(/\b(?:mfg|pkd|packed)(?:\s*date)?\s*[:=\-]?\s*[A-Za-z0-9\/-]+/gi, ' ')
        .replace(/\b(?:mrp|price|rs\.?|inr)\s*[:=\-]?\s*₹?\s*\d+(?:\.\d{1,2})?/gi, ' ')
        .replace(/₹\s*\d+(?:\.\d{1,2})?/g, ' ')
        .replace(/\b(?:batch|lot)(?:\s*no)?\s*[:=\-]?\s*[A-Za-z0-9/_-]+/gi, ' ')
        .replace(/[|;,]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (stripped.length >= 2 && /[A-Za-z]{2,}/.test(stripped) && !/^(true|false|ok|test)$/i.test(stripped)) {
        out.name = stripped.slice(0, 90);
      }
    }

    return out;
  }

  function mapOpenFoodFactsCategory(product, defaultCat = 'Groceries') {
    const tags = `${(product?.categories_tags || []).join(' ')} ${product?.categories || ''}`.toLowerCase();
    if (/dairy|milk|cheese|paneer|yogurt|curd|butter/.test(tags)) return 'Dairy';
    if (/bread|biscuit|bakery|cookie|cake|snack|chips|namkeen/.test(tags)) return 'Bakery';
    if (/beverage|drink|juice|tea|coffee|soda|water/.test(tags)) return 'Beverages';
    if (/fruit|vegetable|produce/.test(tags)) return 'Fruits & Veg';
    if (/cosmetic|soap|shampoo|cream|lotion|oil|beauty|skin|hair|deodorant/.test(tags)) return 'Cosmetics';
    if (/medicine|pharma|tablet|syrup|supplement|vitamin/.test(tags)) return 'Medicines';
    return defaultCat;
  }

  function extractOpenFactsProduct(data, fallbackCategory = 'Groceries') {
    const prod = data && data.status === 1 ? data.product : null;
    if (!prod) return null;
    const rawName = String(prod.product_name || prod.product_name_en || prod.generic_name || '').trim();
    const rawBrand = String(prod.brands || '')
      .split(',')[0]
      .trim();
    let name = rawName;
    if (rawBrand && rawName && !rawName.toLowerCase().includes(rawBrand.toLowerCase())) {
      name = `${rawBrand} ${rawName}`.trim();
    } else if (!name && rawBrand) {
      name = rawBrand;
    }
    if (!name) return null;
    return {
      name: name.slice(0, 90),
      category: mapOpenFoodFactsCategory(prod, fallbackCategory),
      price: '',
    };
  }

  async function fetchOpenFactsJson(baseHost, code, timeoutMs = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`https://${baseHost}/api/v2/product/${encodeURIComponent(code)}.json`, {
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function lookupOnlineBarcode(code) {
    if (!/^\d{8,14}$/.test(code) || !navigator.onLine) return null;
    const offData = await fetchOpenFactsJson('world.openfoodfacts.org', code, 4500);
    const offHit = extractOpenFactsProduct(offData, 'Groceries');
    if (offHit) return offHit;

    // Fallback for personal care / cosmetics & general household goods
    const [beautyData, generalData] = await Promise.all([
      fetchOpenFactsJson('world.openbeautyfacts.org', code, 4000),
      fetchOpenFactsJson('world.openproductsfacts.org', code, 4000),
    ]);
    return (
      extractOpenFactsProduct(beautyData, 'Cosmetics') ||
      extractOpenFactsProduct(generalData, 'Groceries') ||
      null
    );
  }

  // ---------- QR / Barcode Parsing & Scanning ----------
  async function handleDecodedPayload(rawText) {
    const code = String(rawText || '').trim();
    if (!code) return;

    stopCamera();
    closeModal('scannerModal');

    if (code.startsWith('SG|')) {
      const parts = code.split('|');
      const name = parts[1] || 'Scanned Item';
      const category = parts[2] || 'Groceries';
      const days = Number(parts[3] || 7);
      const qty = Number(parts[4] || 1);
      const price = parts[5] !== undefined && parts[5] !== '' ? Number(parts[5]) : '';
      openItemModal({
        code,
        name,
        category,
        expiryDate: formatDateInput(addDays(todayLocal(), days)),
        fromScanExpiry: true,
        qty,
        price,
      });
      showToast(`QR scanned: ${name} auto-filled!`);
      return;
    }

    const parsed = parseStructuredBarcode(code);
    const scannedExp = parsed.expiryDate;
    const lookupCode =
      parsed.gtin && parsed.gtin.startsWith('0') && parsed.gtin.length === 14
        ? parsed.gtin.slice(1)
        : parsed.gtin || code;

    const acct = getActiveAccount();
    const existing = acct.items.find(
      (i) => !scannedExp && i.code && (i.code === code || i.code === lookupCode)
    );
    if (existing) {
      openItemModal(existing);
      showToast(`"${existing.name}" is already in your active list.`);
      return;
    }

    const historyMatch = [...(acct.items || []), ...(acct.history || [])].find(
      (i) => i.code && (i.code === code || i.code === lookupCode || (parsed.gtin && i.code === parsed.gtin))
    );

    let catalogHit =
      barcodeCatalog[code] ||
      barcodeCatalog[parsed.gtin] ||
      barcodeCatalog[lookupCode] ||
      (historyMatch
        ? { name: historyMatch.name, category: historyMatch.category || 'Groceries', price: historyMatch.price ?? '' }
        : null);

    if (!catalogHit && parsed.name) {
      catalogHit = {
        name: parsed.name,
        category: parsed.category || 'Groceries',
        price: parsed.price ?? '',
      };
    }

    if (!catalogHit && /^\d{8,14}$/.test(lookupCode)) {
      showToast('Looking up barcode product name...');
      const onlineHit = await lookupOnlineBarcode(lookupCode);
      if (onlineHit) {
        catalogHit = onlineHit;
        barcodeCatalog[lookupCode] = onlineHit;
        localStorage.setItem(CATALOG_KEY, JSON.stringify(barcodeCatalog));
      }
    }

    const resolvedName = parsed.name || catalogHit?.name || '';
    const resolvedCategory = parsed.category || catalogHit?.category || 'Groceries';
    const resolvedPrice = parsed.price !== '' ? parsed.price : (catalogHit?.price ?? '');
    const resolvedQty = parsed.qty || 1;
    const displayCode = parsed.isOpaqueUrl ? '' : lookupCode;

    let manualHint = '';
    let toastMsg = '';
    if (parsed.isOpaqueUrl && !resolvedName && !scannedExp) {
      manualHint = "This QR only contains a website link — the pack didn't encode product name or expiry inside it. Enter them manually once.";
      toastMsg = 'Website link QR scanned — product name & expiry not inside QR. Enter manually.';
    } else if (resolvedName && scannedExp) {
      toastMsg = `Auto-filled from scan: ${resolvedName} (name & expiry ready).`;
    } else if (resolvedName && !scannedExp) {
      manualHint = `Found "${resolvedName}". This barcode/QR didn't carry an expiry date — enter the date printed on the pack.`;
      toastMsg = `Matched: ${resolvedName}. Enter expiry date from pack.`;
    } else if (!resolvedName && scannedExp) {
      manualHint = 'Expiry date read from code! Enter the product name once so ShelfGuard remembers it next time.';
      toastMsg = 'Expiry date read from barcode! Enter product name.';
    } else {
      manualHint = 'Product details were not embedded in this code/database yet. Enter Name & Expiry once — ShelfGuard will remember it next time.';
      toastMsg = 'Code scanned! Enter product name and expiry date.';
    }

    openItemModal({
      code: displayCode,
      name: resolvedName,
      category: resolvedCategory,
      expiryDate: scannedExp,
      fromScanExpiry: Boolean(scannedExp),
      needsManualExpiry: !scannedExp,
      manualExpiryText: manualHint,
      batch: parsed.batch || '',
      qty: resolvedQty,
      price: resolvedPrice,
      notes: parsed.notes || '',
    });
    showToast(toastMsg);
  }

  function resetScannerUi(statusMessage = 'Ready to scan a QR code or product barcode.') {
    const mountEl = $('html5QrMount');
    if (mountEl) {
      mountEl.classList.add('hidden');
      mountEl.innerHTML = '';
    }
    if ($('cameraVideo')) $('cameraVideo').classList.add('hidden');
    if ($('scannerPlaceholder')) $('scannerPlaceholder').classList.remove('hidden');
    if ($('btnStartCamera')) $('btnStartCamera').classList.remove('hidden');
    if ($('btnStopCamera')) $('btnStopCamera').classList.add('hidden');
    if (statusMessage && $('scanStatus')) $('scanStatus').textContent = statusMessage;
  }

  async function startCamera() {
    const statusEl = $('scanStatus');
    const videoEl = $('cameraVideo');
    const placeholder = $('scannerPlaceholder');
    const mountEl = $('html5QrMount');

    if (window.Html5Qrcode && mountEl) {
      try {
        placeholder.classList.add('hidden');
        videoEl.classList.add('hidden');
        mountEl.classList.remove('hidden');
        $('btnStartCamera').classList.add('hidden');
        $('btnStopCamera').classList.remove('hidden');
        statusEl.textContent = 'Starting camera... Point it at a QR code or barcode.';

        html5Scanner = new window.Html5Qrcode('html5QrMount');
        await html5Scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 230, height: 160 } },
          (decodedText) => handleDecodedPayload(decodedText),
          () => {}
        );
        return;
      } catch (err) {
        try {
          html5Scanner?.clear();
        } catch {
          // ignore
        }
        html5Scanner = null;
        mountEl.classList.add('hidden');
        mountEl.innerHTML = '';
        statusEl.textContent = `Camera error: ${err?.message || err}. Retrying native camera...`;
      }
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      resetScannerUi('Camera access requires HTTPS or localhost. Try image upload, manual code, or demo presets.');
      return;
    }

    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      videoEl.srcObject = cameraStream;
      await videoEl.play();
      placeholder.classList.add('hidden');
      videoEl.classList.remove('hidden');
      $('btnStartCamera').classList.add('hidden');
      $('btnStopCamera').classList.remove('hidden');

      if ('BarcodeDetector' in window) {
        const detector = new window.BarcodeDetector({
          formats: ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'code_128'],
        });
        statusEl.textContent = 'Scanning active... Hold QR or barcode steady.';
        const tick = async () => {
          if (!cameraStream) return;
          try {
            const codes = await detector.detect(videoEl);
            if (codes.length > 0 && codes[0].rawValue) {
              handleDecodedPayload(codes[0].rawValue);
              return;
            }
          } catch {
            // ignore transient frame errors
          }
          scanFrameId = requestAnimationFrame(tick);
        };
        scanFrameId = requestAnimationFrame(tick);
      } else {
        statusEl.textContent = 'Camera is open, but native BarcodeDetector is unavailable in this browser. Upload a QR photo or enter code manually below.';
      }
    } catch (err) {
      resetScannerUi(`Camera permission denied or unavailable: ${err.message}`);
    }
  }

  async function stopCamera() {
    if (scanFrameId) {
      cancelAnimationFrame(scanFrameId);
      scanFrameId = null;
    }
    if (html5Scanner) {
      try {
        await html5Scanner.stop();
      } catch {
        // ignore if already stopped
      }
      try {
        html5Scanner.clear();
      } catch {
        // ignore
      }
      html5Scanner = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    resetScannerUi('Camera stopped. Click "Start Camera" to scan again.');
  }

  async function scanUploadedImage(file) {
    if (!file) return;
    const statusEl = $('scanStatus');
    if (window.Html5Qrcode) {
      try {
        const tempId = 'qrImageTemp';
        let tempDiv = $(tempId);
        if (!tempDiv) {
          tempDiv = document.createElement('div');
          tempDiv.id = tempId;
          tempDiv.className = 'hidden';
          document.body.appendChild(tempDiv);
        }
        const scanner = new window.Html5Qrcode(tempId);
        const decoded = await scanner.scanFile(file, true);
        scanner.clear();
        handleDecodedPayload(decoded);
        return;
      } catch {
        // Fallback below to BarcodeDetector or Pack Label OCR
      }
    }
    if ('BarcodeDetector' in window) {
      try {
        const bitmap = await createImageBitmap(file);
        const detector = new window.BarcodeDetector();
        const res = await detector.detect(bitmap);
        if (res.length > 0) {
          handleDecodedPayload(res[0].rawValue);
          return;
        }
      } catch {
        // fall through to Pack Label OCR
      }
    }
    statusEl.textContent = 'No QR/barcode found in image — reading printed pack text (Expiry/MRP)...';
    await handlePackPhotoScan(file, 'scanner');
  }

  // ---------- Packet Photo Text Reader (OCR) ----------
  let tesseractScriptPromise = null;

  function loadTesseractScript() {
    if (window.Tesseract) return Promise.resolve();
    if (tesseractScriptPromise) return tesseractScriptPromise;
    tesseractScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        tesseractScriptPromise = null;
        reject(new Error('Could not load OCR text reader library (check internet connection)'));
      };
      document.head.appendChild(s);
    });
    return tesseractScriptPromise;
  }

  function addMonthsToIsoDate(isoDate, monthsToAdd) {
    const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    const yr = Number(m[1]);
    const mo = Number(m[2]) - 1 + Number(monthsToAdd || 0);
    const day = Number(m[3]);
    const targetYear = yr + Math.floor(mo / 12);
    const targetMonth = ((mo % 12) + 12) % 12 + 1;
    const maxDay = new Date(targetYear, targetMonth, 0).getDate();
    return makeIsoDate(targetYear, targetMonth, Math.min(day, maxDay));
  }

  function addDaysToIsoDate(isoDate, daysToAdd) {
    const dt = parseLocalDate(isoDate);
    if (!dt || Number.isNaN(dt.getTime())) return '';
    return formatDateInput(addDays(dt, Number(daysToAdd || 0)));
  }

  function normalizeOcrMonthName(rawMon) {
    const clean = String(rawMon || '').trim().toLowerCase();
    const fixes = {
      '1an': 'jan', ian: 'jan', jam: 'jan',
      f3b: 'feb', eeb: 'feb', reb: 'feb',
      m4r: 'mar', har: 'mar',
      '4pr': 'apr', hpr: 'apr',
      m4y: 'may', hay: 'may',
      '1un': 'jun', iun: 'jun', jvn: 'jun',
      '1ul': 'jul', iul: 'jul', jvl: 'jul',
      au6: 'aug', a0g: 'aug', auc: 'aug', '4ug': 'aug', hug: 'aug', huc: 'aug', hu6: 'aug', avg: 'aug', ag6: 'aug', rug: 'aug', bug: 'aug', alg: 'aug', sug: 'aug',
      '5ep': 'sep', s3p: 'sep',
      '0ct': 'oct', dct: 'oct', o0t: 'oct',
      n0v: 'nov', hov: 'nov', mov: 'nov',
      d3c: 'dec', bec: 'dec', oec: 'dec',
    };
    return fixes[clean] || clean;
  }

  function normalizeOcrDateCandidate(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/(?<=\d)[Oo]|[Oo](?=\d)/g, '0');
    // Normalize dots/spaces/commas around separators inside dates e.g. 20.12.2026 -> 20/12/2026
    const dotted = s.replace(/,/g, ' ').replace(/\s+/g, ' ').replace(/(\d)\.(\d)/g, '$1/$2');
    const base = normalizeImportedDate(dotted);
    if (base) return base;

    const MONTHS = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
      apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
      aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
      nov: 11, november: 11, dec: 12, december: 12,
    };

    // Month-first dot-matrix format: AUG 28 26, AUG 28 2026, AUG-28-2026
    const monDY = dotted.match(/^([A-Za-z0-9]{3,9})[\s.\/-]+([0-9OoB]{1,2})(?:st|nd|rd|th)?[\s.\/-]+([0-9OoB]{2,4})$/i);
    if (monDY) {
      const mo = MONTHS[normalizeOcrMonthName(monDY[1])];
      const dClean = Number(monDY[2].replace(/[Oo]/g, '0').replace(/B/g, '8'));
      const yTok = monDY[3].replace(/[Oo]/g, '0').replace(/B/g, '8');
      const yr = yTok.length === 2 ? 2000 + Number(yTok) : Number(yTok);
      if (mo && yr >= 2020 && yr <= 2045) {
        return makeIsoDate(yr, mo, dClean);
      }
    }

    // Day-first 2-digit year with Month name: 28 AUG 26
    const dMonYy = dotted.match(/^([0-9Oo]{1,2})[\s.\/-]+([A-Za-z0-9]{3,9})[\s.\/-]+([0-9Oo]{2})$/i);
    if (dMonYy) {
      const mo = MONTHS[normalizeOcrMonthName(dMonYy[2])];
      const dClean = Number(dMonYy[1].replace(/[Oo]/g, '0'));
      const yr = 2000 + Number(dMonYy[3].replace(/[Oo]/g, '0'));
      if (mo && yr >= 2020 && yr <= 2045) {
        return makeIsoDate(yr, mo, dClean);
      }
    }

    // MMM-YY or MMM YY (e.g. DEC 26, DEC-26)
    const monYy = dotted.match(/^([A-Za-z0-9]{3,9})[-\s\/]+([0-9Oo]{2})$/);
    if (monYy) {
      const mo = MONTHS[normalizeOcrMonthName(monYy[1])];
      const yr = 2000 + Number(monYy[2].replace(/[Oo]/g, '0'));
      if (mo && yr >= 2020 && yr <= 2045) {
        return makeIsoDate(yr, mo, new Date(yr, mo, 0).getDate());
      }
    }

    // MM/YY (e.g. 12/26, 08/27) -> last day of that month
    const mmYy = dotted.match(/^(\d{1,2})[-\/](\d{2})$/);
    if (mmYy) {
      const mo = Number(mmYy[1]);
      const yy = Number(mmYy[2]);
      if (mo >= 1 && mo <= 12 && yy >= 20 && yy <= 45) {
        const yr = 2000 + yy;
        return makeIsoDate(yr, mo, new Date(yr, mo, 0).getDate());
      }
    }

    // 8-digit compact DDMMYYYY e.g. 23022027
    const dmyCompact8 = dotted.match(/^(\d{2})(\d{2})((?:19|20)\d{2})$/);
    if (dmyCompact8) {
      const iso8 = makeIsoDate(Number(dmyCompact8[3]), Number(dmyCompact8[2]), Number(dmyCompact8[1]));
      if (iso8) return iso8;
    }

    // 6-digit compact DDMMYY (230217 -> 2017-02-23) or YYMMDD (270223 -> 2027-02-23)
    const compact6 = dotted.match(/^(\d{2})(\d{2})(\d{2})$/);
    if (compact6) {
      const a = Number(compact6[1]);
      const b = Number(compact6[2]);
      const c = Number(compact6[3]);
      const dmyIso = makeIsoDate(2000 + c, b, a);
      const ymdIso = makeIsoDate(2000 + a, b, c);
      if (dmyIso && ymdIso) {
        const dmyYr = 2000 + c;
        const ymdYr = 2000 + a;
        if (dmyYr >= 2024 && ymdYr < 2024) return dmyIso;
        if (ymdYr >= 2024 && dmyYr < 2024) return ymdIso;
        return dmyIso;
      }
      return dmyIso || ymdIso || '';
    }

    return '';
  }

  function parsePackLabelOcrText(rawText) {
    const cleanedRaw = String(rawText || '').replace(/\r/g, '\n');
    const text = cleanedRaw
      .replace(/\b([A-Za-z]{3,9}[-\s\/]+)([0-9Oo]{2,4})\b/g, (_, mon, yr) => `${mon}${yr.replace(/[Oo]/g, '0')}`)
      .replace(/\b([0-9Oo]{1,4}[-\/.][0-9Oo]{1,2}(?:[-\/.][0-9Oo]{2,4})?)\b/g, (tok) => (/\d/.test(tok) ? tok.replace(/[Oo]/g, '0') : tok));
    const out = { name: '', expiryDate: '', mfgDate: '', price: '', batch: '' };
    if (!text.trim()) return out;

    // Strip HH:MM:SS timestamps so they never confuse fallback date matching
    const textNoTimes = text.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');

    // Order matters: Month Day Year MUST come before Month Year so "AUG 28 26" is not misread as "AUG 2028"
    // Month token must contain letters (never match pure 6-digit numbers like "230217")
    const MON_PAT = '(?:[A-Za-z][A-Za-z0-9]{2,8}|[0145][A-Za-z]{2,8})';
    const DATE_PAT = `(\\d{4}[-\\/.]\\d{1,2}[-\\/.]\\d{1,2}|\\d{1,2}[-\\/.]\\d{1,2}[-\\/.]\\d{2,4}|${MON_PAT}[,\\s.\\/-]+[0-9OoB]{1,2}(?:st|nd|rd|th)?[,\\s.\\/-]+[0-9OoB]{2,4}|\\d{1,2}[-\\s]+${MON_PAT}[-\\s]+\\d{2,4}|${MON_PAT}[-\\s\\/]+\\d{2,4}|\\d{1,2}[-\\/.]\\d{2,4}|\\b\\d{8}\\b|\\b\\d{6}\\b)`;

    const mfgRe = new RegExp(`(?:pkd|pfd|mfd|mfg|packed(?:\\s*on)?|dom|m\\.?\\s*f\\.?\\s*g\\.?)\\s*(?:date)?\\s*[:=\\-\\.\\n]*\\s*${DATE_PAT}`, 'i');
    const mfgMatch = textNoTimes.match(mfgRe);
    if (mfgMatch) {
      out.mfgDate = normalizeOcrDateCandidate(mfgMatch[1]);
    }

    const expRe = new RegExp(`(?:exp(?:iry)?(?:\\s*date)?|best\\s*if\\s*used\\s*by|best\\s*used\\s*by|best\\s*before\\s*end|best\\s*by|use\\s*(?:by|before)|sell\\s*by|consume\\s*before|valid\\s*(?:up\\s*to|till)|best\\s*before(?:\\s*date)?|bbf|bbe|b\\.?\\s*b\\.?\\s*d?|u\\.?\\s*b\\.?\\s*d?)\\s*[:=\\-\\.\\n]*\\s*${DATE_PAT}`, 'i');
    const expMatch = textNoTimes.match(expRe);
    if (expMatch) {
      out.expiryDate = normalizeOcrDateCandidate(expMatch[1]);
    }

    // Disambiguate paired 6-digit compact dates (e.g. MFD 230816 + BBF 230217 -> DDMMYY gives 2016-08-23 < 2017-02-23)
    if (mfgMatch && expMatch && /^\d{6}$/.test(mfgMatch[1]) && /^\d{6}$/.test(expMatch[1])) {
      const m1 = mfgMatch[1], e1 = expMatch[1];
      const dmyM = makeIsoDate(2000 + Number(m1.slice(4, 6)), Number(m1.slice(2, 4)), Number(m1.slice(0, 2)));
      const dmyE = makeIsoDate(2000 + Number(e1.slice(4, 6)), Number(e1.slice(2, 4)), Number(e1.slice(0, 2)));
      const ymdM = makeIsoDate(2000 + Number(m1.slice(0, 2)), Number(m1.slice(2, 4)), Number(m1.slice(4, 6)));
      const ymdE = makeIsoDate(2000 + Number(e1.slice(0, 2)), Number(e1.slice(2, 4)), Number(e1.slice(4, 6)));
      const ymdValid = Boolean(ymdM && ymdE && ymdE >= ymdM);
      const dmyValid = Boolean(dmyM && dmyE && dmyE >= dmyM);
      if (dmyValid && (!ymdValid || Number(dmyE.slice(0, 4)) >= 2024 || Number(ymdE.slice(0, 4)) < 2024)) {
        out.mfgDate = dmyM;
        out.expiryDate = dmyE;
      } else if (ymdValid) {
        out.mfgDate = ymdM;
        out.expiryDate = ymdE;
      }
    }

    // "Best before 6 months from packaging / MFG" calculation
    if (!out.expiryDate && out.mfgDate) {
      const durMatch = textNoTimes.match(/(?:best\s*before|use\s*within|consume\s*within|shelf\s*life)[^.\n]{0,36}?\b(\d{1,3})\s*(months?|mths?|mos?|years?|yrs?|days?)\b/i);
      if (durMatch) {
        const num = Number(durMatch[1]);
        const unit = durMatch[2].toLowerCase();
        if (unit.startsWith('y') && num > 0 && num <= 10) {
          out.expiryDate = addMonthsToIsoDate(out.mfgDate, num * 12);
        } else if (unit.startsWith('m') && num > 0 && num <= 120) {
          out.expiryDate = addMonthsToIsoDate(out.mfgDate, num);
        } else if (unit.startsWith('d') && num > 0 && num <= 3650) {
          out.expiryDate = addDaysToIsoDate(out.mfgDate, num);
        }
      }
    }

    // Fallback unlabeled date heuristic (pick latest plausible date not equal to mfgDate)
    if (!out.expiryDate) {
      const allRe = new RegExp(DATE_PAT, 'gi');
      const candidates = [];
      let m;
      while ((m = allRe.exec(textNoTimes)) !== null) {
        const iso = normalizeOcrDateCandidate(m[1]);
        if (!iso) continue;
        const yr = Number(iso.slice(0, 4));
        if (yr < 2024 || yr > 2040) continue;
        if (out.mfgDate && iso === out.mfgDate) continue;
        candidates.push(iso);
      }
      if (candidates.length > 0) {
        candidates.sort();
        out.expiryDate = candidates[candidates.length - 1];
      }
    }

    // MRP / Price (handles "MRP (Incl. of all taxes) ₹ 45.00")
    const mrpMatch =
      text.match(/(?:m\.?\s*r\.?\s*p\.?|max\.?\s*retail\s*price)\s*(?:\([^)]{0,40}\))?\s*[:=\-]?\s*(?:rs\.?|inr|₹)?\s*(\d{1,5}(?:\.\d{1,2})?)/i) ||
      text.match(/(?:₹|rs\.?|inr)\s*(\d{1,5}(?:\.\d{1,2})?)/i);
    if (mrpMatch) {
      const n = Number(mrpMatch[1]);
      if (Number.isFinite(n) && n > 0 && n < 100000) {
        out.price = Math.round(n * 100) / 100;
      }
    }

    // Batch / Lot No
    const batchMatch = text.match(/(?:batch\s*(?:no\.?)?|b\.?\s*no\.?|lot\s*(?:no\.?)?|l\.?\s*no\.?)\s*[:=\-]?\s*([A-Za-z0-9/_-]{2,20})/i);
    if (batchMatch) {
      out.batch = batchMatch[1].trim();
    }

    // Best-effort clean product name line
    const skipLineRe = /\b(exp|expiry|pkd|pfd|mfd|mfg|dom|packed|bbf|bbe|best\s*before|best\s*if\s*use[dp]?|bestfusedby|best\s*f?used\s*by|best\s*used|use\s*by|use\s*before|sell\s*by|consume\s*before|valid|mrp|m\.r\.p|incl\.?\s*of|taxes|batch|lot|fssai|lic|net\s*wt|weight|ingredients|marketed|manufactured|customer|toll\s*free|email|www\.|http|instagram|whatsapp|facebook|youtube|snapchat|screenshot)\b/i;
    const isOcrDateLine = (lineStr) => {
      const m = lineStr.match(/^([A-Za-z0-9]{3,9})\s+\d{1,2}\s+\d{2,4}\b/i);
      if (!m) return false;
      const mon = normalizeOcrMonthName(m[1]);
      return /^(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)$/.test(mon);
    };
    const lines = text
      .split('\n')
      .map((l) => l.replace(/[^\w\s&().,/-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[\W_]+|[\W_]+$/g, ''))
      .filter((l) => l.length >= 3 && l.length <= 65 && /[A-Za-z]{3,}/.test(l));
    for (const line of lines) {
      if (skipLineRe.test(line) || isOcrDateLine(line)) continue;
      if (/^\d[\d\s./:-]*$/.test(line)) continue;
      const letterCount = (line.match(/[A-Za-z]/g) || []).length;
      const digitCount = (line.match(/\d/g) || []).length;
      if (letterCount <= digitCount || !/\b[A-Za-z]{3,}\b/.test(line)) continue;
      out.name = line;
      break;
    }

    return out;
  }

  function applyBradleyThreshold(grayBuf, w, h, sRatio = 1 / 16, t = 0.12) {
    const integral = new Uint32Array(w * h);
    for (let x = 0; x < w; x++) {
      let colSum = 0;
      for (let y = 0; y < h; y++) {
        colSum += grayBuf[y * w + x];
        integral[y * w + x] = (x > 0 ? integral[y * w + x - 1] : 0) + colSum;
      }
    }
    const radius = Math.max(8, Math.round(Math.max(w, h) * sRatio * 0.5));
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h - 1, y + radius);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w - 1, x + radius);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[y2 * w + x2] -
          (y1 > 0 ? integral[(y1 - 1) * w + x2] : 0) -
          (x1 > 0 ? integral[y2 * w + x1 - 1] : 0) +
          (x1 > 0 && y1 > 0 ? integral[(y1 - 1) * w + x1 - 1] : 0);
        out[y * w + x] = grayBuf[y * w + x] * count <= sum * (1 - t) ? 0 : 255;
      }
    }
    return out;
  }

  async function preprocessImageForOcr(file, options = {}) {
    const { centerCrop = false, angleDeg = 0, adaptive = false } = options;
    try {
      const bitmap = await createImageBitmap(file);
      // Use unmodified original file for Pass 1 when reasonable size (avoids canvas distortion)
      if (!centerCrop && !angleDeg && !adaptive && Math.max(bitmap.width, bitmap.height) <= 2000) {
        return file;
      }

      const isWideStrip = bitmap.width > bitmap.height * 1.8;
      const doCrop = centerCrop && !isWideStrip;
      const sx = doCrop ? Math.round(bitmap.width * 0.14) : 0;
      const sy = doCrop ? Math.round(bitmap.height * 0.14) : 0;
      const sw = doCrop ? Math.max(1, Math.round(bitmap.width * 0.72)) : bitmap.width;
      const sh = doCrop ? Math.max(1, Math.round(bitmap.height * 0.68)) : bitmap.height;

      const maxDim = 1500;
      let scale = 1;
      if (sw > maxDim || sh > maxDim) {
        scale = Math.min(maxDim / sw, maxDim / sh);
      } else if (sw < 1100 && (adaptive || doCrop)) {
        scale = Math.min(1400 / sw, maxDim / Math.max(sw, sh));
      }

      const w = Math.max(1, Math.round(sw * scale));
      const h = Math.max(1, Math.round(sh * scale));
      const pad = 28;
      const cw = w + pad * 2;
      const ch = h + pad * 2;

      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f5f5f5';
      ctx.fillRect(0, 0, cw, ch);

      if (angleDeg) {
        ctx.save();
        ctx.translate(cw / 2, ch / 2);
        ctx.rotate((angleDeg * Math.PI) / 180);
        ctx.drawImage(bitmap, sx, sy, sw, sh, -w / 2, -h / 2, w, h);
        ctx.restore();
      } else {
        ctx.drawImage(bitmap, sx, sy, sw, sh, pad, pad, w, h);
      }

      const imgData = ctx.getImageData(0, 0, cw, ch);
      const d = imgData.data;
      const grayBuf = new Uint8Array(cw * ch);
      for (let idx = 0, p = 0; idx < grayBuf.length; idx++, p += 4) {
        grayBuf[idx] = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
      }
      const finalGray = adaptive ? applyBradleyThreshold(grayBuf, cw, ch, 1 / 16, 0.12) : grayBuf;
      for (let idx = 0, p = 0; idx < finalGray.length; idx++, p += 4) {
        const v = finalGray[idx];
        d[p] = v;
        d[p + 1] = v;
        d[p + 2] = v;
      }
      ctx.putImageData(imgData, 0, 0);
      return await new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), 'image/png'));
    } catch {
      return file;
    }
  }

  async function runPackPhotoOcr(file, onProgress) {
    await loadTesseractScript();
    if (!window.Tesseract) throw new Error('Text reader unavailable');

    const ocrRecognize = async (blob, labelText) => {
      const res = await window.Tesseract.recognize(blob, 'eng', {
        logger: (m) => {
          if (onProgress && m?.status) {
            const pct = typeof m.progress === 'number' ? ` (${Math.round(m.progress * 100)}%)` : '';
            onProgress(`${m.status === 'recognizing text' ? `${labelText} (v44)` : 'Preparing reader'}${pct}...`);
          }
        },
      });
      const rawText = res?.data?.text || '';
      return { rawText, parsed: parsePackLabelOcrText(rawText) };
    };

    const currentYear = new Date().getFullYear();
    const isCurrentOrFuture = (iso) => Boolean(iso) && Number(iso.slice(0, 4)) >= currentYear;

    // Pass 1: Original image directly (zero distortion on clean labels)
    const prep1 = await preprocessImageForOcr(file, { centerCrop: false, angleDeg: 0, adaptive: false });
    const pass1 = await ocrRecognize(prep1, 'Reading printed text');
    if (isCurrentOrFuture(pass1.parsed.expiryDate)) {
      return pass1;
    }

    // Pass 2: Local adaptive threshold + center-crop + -7deg deskew (crinkled/glossy/tilted stamps)
    if (onProgress) onProgress('Enhancing uneven lighting & angle (Pass 2)...');
    const prep2 = await preprocessImageForOcr(file, { centerCrop: true, angleDeg: -7, adaptive: true });
    const pass2 = await ocrRecognize(prep2, 'Reading enhanced label');
    if (isCurrentOrFuture(pass2.parsed.expiryDate)) {
      return {
        rawText: pass2.rawText,
        parsed: {
          name: pass1.parsed.name || pass2.parsed.name || '',
          expiryDate: pass2.parsed.expiryDate,
          mfgDate: pass2.parsed.mfgDate || pass1.parsed.mfgDate || '',
          price: pass1.parsed.price !== '' ? pass1.parsed.price : pass2.parsed.price,
          batch: pass2.parsed.batch || pass1.parsed.batch || '',
        },
      };
    }

    // Pass 3: Upright adaptive threshold across full image if neither Pass 1 nor Pass 2 found expiry
    let pass3 = null;
    if (!pass1.parsed.expiryDate && !pass2.parsed.expiryDate) {
      if (onProgress) onProgress('Checking full-frame contrast (Pass 3)...');
      const prep3 = await preprocessImageForOcr(file, { centerCrop: false, angleDeg: 0, adaptive: true });
      pass3 = await ocrRecognize(prep3, 'Reading adaptive text');
    }

    // Preserve Pass 1 result when Pass 1 already read an upright past expiry date cleanly
    const winner = pass1.parsed.expiryDate
      ? pass1
      : pass2.parsed.expiryDate
        ? pass2
        : (pass3 || pass1);

    return {
      rawText: [pass1.rawText, pass2.rawText, pass3?.rawText].filter(Boolean).join('\n').trim(),
      parsed: {
        name: winner.parsed.name || '',
        expiryDate: winner.parsed.expiryDate || '',
        mfgDate: winner.parsed.mfgDate || pass1.parsed.mfgDate || '',
        price: pass1.parsed.price !== '' ? pass1.parsed.price : (winner.parsed.price ?? ''),
        batch: winner.parsed.batch || pass1.parsed.batch || '',
      },
    };
  }

  async function handlePackPhotoScan(file, source = 'scanner') {
    if (!file) return;
    const statusEl = source === 'form' ? $('formOcrStatus') : $('scanStatus');
    const setStatus = (msg) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.classList.remove('hidden');
    };

    try {
      setStatus('Loading text scanner...');
      const { rawText, parsed } = await runPackPhotoOcr(file, setStatus);
      const foundParts = [];
      if (parsed.expiryDate) foundParts.push(`Expiry ${parsed.expiryDate}`);
      if (parsed.price !== '') foundParts.push(`MRP ₹${parsed.price}`);
      if (parsed.batch) foundParts.push(`Batch ${parsed.batch}`);
      if (parsed.name && (source === 'scanner' || !$('fieldName').value.trim())) {
        foundParts.push(`Name "${parsed.name}"`);
      }

      const ocrSnippet = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 80);

      if (source === 'form') {
        if (parsed.expiryDate) $('fieldExpiry').value = parsed.expiryDate;
        if (parsed.price !== '' && !$('fieldPrice').value) $('fieldPrice').value = parsed.price;
        if (parsed.batch && !$('fieldBatch').value) $('fieldBatch').value = parsed.batch;
        if (parsed.name && !$('fieldName').value.trim()) $('fieldName').value = parsed.name;

        if (parsed.expiryDate || foundParts.length > 0) {
          setStatus(
            parsed.expiryDate
              ? `Detected: ${foundParts.join(' • ')}`
              : `Detected ${foundParts.join(' • ')} (no expiry date matched${ocrSnippet ? `; read: "${ocrSnippet}"` : ''})`
          );
          showToast(`Read from photo: ${foundParts.join(', ')}`);
        } else {
          setStatus(`Could not detect Expiry/MRP${ocrSnippet ? ` (read: "${ocrSnippet}")` : ''}. Try cropping closer to the date.`);
          showToast('Expiry not readable — crop closer to the date or enter manually.');
        }
        return;
      }

      stopCamera();
      closeModal('scannerModal');
      const hint =
        parsed.expiryDate
          ? `Read from pack photo: ${foundParts.join(' • ')}. Verify details before saving.`
          : `Checked photo${foundParts.length ? ` (${foundParts.join(' • ')})` : ''}${ocrSnippet ? ` — OCR read: "${ocrSnippet}"` : ''}. Crop closer to the date or enter Expiry manually.`;

      openItemModal({
        name: parsed.name || '',
        expiryDate: parsed.expiryDate || '',
        fromScanExpiry: Boolean(parsed.expiryDate),
        needsManualExpiry: !parsed.expiryDate,
        manualExpiryText: hint,
        price: parsed.price,
        batch: parsed.batch || '',
        qty: 1,
      });
      showToast(
        foundParts.length > 0
          ? `Photo scanned: ${foundParts.join(', ')}`
          : 'Photo checked — please verify or enter item details.'
      );
    } catch (err) {
      setStatus(err?.message || 'Could not read packet photo. Check internet or try a clearer photo.');
      showToast('Packet text scan failed — check connection or try another photo.');
    }
  }

  // ---------- Automatic Notifications Engine ----------
  async function fireSystemNotification(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      return false;
    }
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && reg.showNotification) {
          await reg.showNotification(title, {
            body,
            icon: './icon.svg',
            badge: './icon.svg',
            tag: 'shelfguard-expiry-alert',
            renotify: true,
          });
          return true;
        }
      }
      new Notification(title, { body, icon: './icon.svg' });
      return true;
    } catch {
      return false;
    }
  }

  async function runAutoExpiryEngine() {
    const acct = getActiveAccount();
    if (!acct || acct.notificationsEnabled === false) return;

    const urgent = acct.items
      .map((item) => ({ item, st: getItemStatus(item) }))
      .filter(({ st }) => st.key === 'expired' || st.key === 'soon')
      .sort((a, b) => a.st.left - b.st.left);

    if (urgent.length === 0) return;

    const now = new Date();
    const todayKey = formatDateInput(now);
    const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const signature = `${todayKey}|${urgent.map((u) => `${u.item.id}:${u.st.left}`).join(',')}`;

    if (acct.lastAlertSignature === signature) return;
    if (acct.lastAlertDate !== todayKey && currentHHMM < (acct.alertTime || '09:00')) {
      return;
    }

    const summary = urgent
      .slice(0, 4)
      .map(({ item, st }) => `• ${item.name} (${st.label})`)
      .join('\n');

    const notifTitle =
      acct.type === 'shop'
        ? `🏪 Shop Stock Alert (${acct.accountName}): ${urgent.length} batch(es)`
        : `🏠 Home Expiry Alert (${acct.accountName}): ${urgent.length} item(s)`;
    const pushed = await fireSystemNotification(notifTitle, summary);

    const channels = [];
    if (pushed) channels.push('browser-push');

    try {
      const res = await fetch(`${apiBase()}/api/alerts/sweep`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: acct.id }),
      });
      if (res.ok) {
        const data = await res.json();
        const match = (data.triggered || []).find((t) => t.userId === acct.id);
        if (match && Array.isArray(match.channels)) {
          match.channels.forEach((c) => {
            if (!channels.includes(c)) channels.push(c);
          });
        }
      }
    } catch {
      // Static mode still logs browser auto-alert locally
    }

    acct.lastAlertDate = todayKey;
    acct.lastAlertSignature = signature;
    acct.alertLogs = [
      {
        id: `log_${Date.now()}`,
        sentAt: now.toISOString(),
        itemCount: urgent.length,
        summary: urgent.slice(0, 3).map((u) => `${u.item.name} (${u.st.label})`).join(', '),
        items: urgent.map(({ item, st }) => ({
          name: item.name,
          category: item.category,
          expiryDate: item.expiryDate,
          status: st.label,
          qty: item.qty || 1,
        })),
        channels: channels.length ? channels : ['in-app-banner'],
        whatsappAutoSent: channels.includes('whatsapp-cloud'),
      },
      ...(acct.alertLogs || []),
    ].slice(0, 30);

    saveStore(false);
  }

  function openAlertsCenter() {
    const acct = getActiveAccount();
    if (!acct) return;

    const noteEl = $('waTestNote');
    if (noteEl) {
      noteEl.textContent = '';
      noteEl.classList.add('hidden');
    }

    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    $('engineBrowserStatus').textContent =
      perm === 'granted'
        ? '🟢 Active (Fires automatically)'
        : perm === 'denied'
          ? '🔴 Blocked in browser settings'
          : '🟡 Permission needed once';
    $('btnModalAllowPush').classList.toggle('hidden', perm === 'granted' || perm === 'unsupported');

    $('engineWhatsappStatus').textContent = serverHealth.whatsappCloudConfigured
      ? `🟢 Auto-Send Active (+${acct.whatsappNumber})`
      : serverHealth.online
        ? '🟡 Local Mode (Add WHATSAPP_TOKEN in .env for background WhatsApp)'
        : '🟡 Static Mode (Browser auto-notifications active)';

    $('engineScheduleTime').textContent = `${acct.alertTime || '09:00'} daily (+ immediate on urgent scan)`;

    const logsEl = $('alertLogsList');
    logsEl.innerHTML = '';
    const logs = acct.alertLogs || [];
    if (logs.length === 0) {
      logsEl.innerHTML =
        '<div class="alert-log-item"><small>No automatic alerts fired yet. When an item enters your reminder window, alerts trigger automatically.</small></div>';
    } else {
      for (const log of logs) {
        const div = document.createElement('div');
        div.className = 'alert-log-item';
        const itemsList = Array.isArray(log.items) ? log.items : [];
        const fallbackSummary = log.summary || '';

        const head = document.createElement('div');
        head.className = 'alert-log-head';
        head.innerHTML = `
          <div>
            <strong>${log.itemCount} item(s) alerted</strong>
            <small>${new Date(log.sentAt).toLocaleString('en-IN')} • ${escapeHtml((log.channels || []).join(', '))}</small>
          </div>
        `;

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'alert-toggle-btn';
        toggleBtn.textContent = 'Show List ⌄';

        const dropdown = document.createElement('div');
        dropdown.className = 'alert-log-dropdown hidden';

        if (itemsList.length > 0) {
          itemsList.forEach((entry, idx) => {
            const row = document.createElement('div');
            row.className = 'alert-sub-row';
            row.innerHTML = `
              <span><strong>${idx + 1}. ${escapeHtml(entry.name)}</strong> (Qty: ${entry.qty || 1})</span>
              <span>${escapeHtml(entry.status)} • ${formatReadableDate(entry.expiryDate)}</span>
            `;
            dropdown.appendChild(row);
          });
        } else {
          const row = document.createElement('div');
          row.className = 'alert-sub-row';
          row.textContent = fallbackSummary || 'No item details recorded.';
          dropdown.appendChild(row);
        }

        toggleBtn.addEventListener('click', () => {
          const opening = dropdown.classList.contains('hidden');
          dropdown.classList.toggle('hidden', !opening);
          toggleBtn.textContent = opening ? 'Hide List ^' : 'Show List ⌄';
        });

        head.appendChild(toggleBtn);
        div.appendChild(head);
        div.appendChild(dropdown);
        logsEl.appendChild(div);
      }
    }
    openModal('alertsModal');
  }

  function buildWhatsAppUrl(text) {
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }

  function getUrgentEntries(acct) {
    return acct.items
      .map((item) => ({ item, st: getItemStatus(item) }))
      .filter(({ st }) => st.key === 'expired' || st.key === 'soon')
      .sort((a, b) => a.st.left - b.st.left);
  }

  function getExportEntriesForAccount(acct, selectedStatuses, dateFrom, dateTo) {
    if (!acct) return [];
    const wantSet = new Set(selectedStatuses || []);
    if (wantSet.size === 0) return [];

    const out = [];
    for (const item of acct.items || []) {
      const st = getItemStatus(item);
      if (!wantSet.has(st.key)) continue;
      const exp = item.expiryDate || '';
      if (dateFrom && (!exp || exp < dateFrom)) continue;
      if (dateTo && (!exp || exp > dateTo)) continue;
      out.push({ item, st });
    }

    if (wantSet.has('history')) {
      for (const h of acct.history || []) {
        const exp = h.expiryDate || (h.closedAt ? String(h.closedAt).slice(0, 10) : '');
        if (dateFrom && (!exp || exp < dateFrom)) continue;
        if (dateTo && (!exp || exp > dateTo)) continue;
        const st = {
          key: 'history',
          left: null,
          label: h.outcome === 'used' ? 'Completed / Sold' : 'Removed',
        };
        out.push({ item: { ...h, expiryDate: exp }, st });
      }
    }

    out.sort((a, b) => {
      const la = a.st.left === null || a.st.left === undefined ? Number.POSITIVE_INFINITY : a.st.left;
      const lb = b.st.left === null || b.st.left === undefined ? Number.POSITIVE_INFINITY : b.st.left;
      if (la !== lb) return la - lb;
      return String(a.item.name || '').localeCompare(String(b.item.name || ''));
    });
    return out;
  }

  function groupEntriesByCategory(entries) {
    const map = new Map();
    for (const entry of entries) {
      const cat = String(entry.item.category || 'Other').trim() || 'Other';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat).push(entry);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }

  function readExportModalFilterState() {
    const statuses = Array.from(document.querySelectorAll('#exportStatusGroup input[type="checkbox"]:checked')).map(
      (cb) => cb.value
    );
    const dateFrom = $('exportDateFrom').value || '';
    const dateTo = $('exportDateTo').value || '';
    return { statuses, dateFrom, dateTo };
  }

  function formatFilterBadgeText(statuses, dateFrom, dateTo) {
    const names = {
      expired: 'Expired',
      soon: 'Expiring Soon',
      safe: 'Fresh / Safe',
      history: 'Finished',
    };
    const stText = statuses.map((s) => names[s] || s).join(', ') || 'None';
    const rangeText =
      dateFrom && dateTo
        ? `${formatReadableDate(dateFrom)} to ${formatReadableDate(dateTo)}`
        : dateFrom
          ? `From ${formatReadableDate(dateFrom)}`
          : dateTo
            ? `Up to ${formatReadableDate(dateTo)}`
            : 'All Dates';
    return { stText, rangeText };
  }

  const EXPORT_STATUS_TABS = [
    { key: 'expired', sheetName: 'Expired', label: 'Expired' },
    { key: 'soon', sheetName: 'Expiring Soon', label: 'Expiring Soon' },
    { key: 'safe', sheetName: 'Fresh Safe', label: 'Fresh / Safe' },
    { key: 'history', sheetName: 'Finished', label: 'Finished' },
  ];

  function updateExportPreview() {
    const acct = getActiveAccount();
    if (!acct) return;

    let cExpired = 0;
    let cSoon = 0;
    let cSafe = 0;
    for (const item of acct.items || []) {
      const k = getItemStatus(item).key;
      if (k === 'expired') cExpired++;
      else if (k === 'soon') cSoon++;
      else cSafe++;
    }
    $('expCountExpired').textContent = String(cExpired);
    $('expCountSoon').textContent = String(cSoon);
    $('expCountSafe').textContent = String(cSafe);
    $('expCountHistory').textContent = String((acct.history || []).length);

    const { statuses, dateFrom, dateTo } = readExportModalFilterState();
    const matched = getExportEntriesForAccount(acct, statuses, dateFrom, dateTo);
    const statusSet = new Set(statuses);
    const selectedTabs = EXPORT_STATUS_TABS.filter((t) => statusSet.has(t.key));

    const summaryEl = $('shareListSummary');
    const pillsEl = $('exportSheetsPreview');
    pillsEl.innerHTML = '';

    if (selectedTabs.length === 0) {
      summaryEl.textContent = 'Select at least one status from the picklist above.';
      $('btnShareExcel').disabled = true;
      $('btnShareExcelWhatsapp').disabled = true;
      return;
    }

    $('btnShareExcel').disabled = false;
    $('btnShareExcelWhatsapp').disabled = false;
    summaryEl.textContent = `${matched.length} item(s) matched • Overview + ${selectedTabs.length} picklist sheet(s)`;

    const overviewPill = document.createElement('span');
    overviewPill.className = 'sheet-tab-pill';
    overviewPill.textContent = 'Overview';
    pillsEl.appendChild(overviewPill);

    for (const tab of selectedTabs) {
      const count = matched.filter((e) => e.st.key === tab.key).length;
      const pill = document.createElement('span');
      pill.className = 'sheet-tab-pill';
      pill.textContent = `${tab.label} (${count})`;
      pillsEl.appendChild(pill);
    }
  }

  function openExportModal(preset = 'all') {
    const acct = getActiveAccount();
    if (!acct) return;

    const notice = $('waShareNotice');
    if (notice) {
      notice.textContent = '';
      notice.classList.add('hidden');
    }

    const wantSet = preset === 'urgent' ? new Set(['expired', 'soon']) : new Set(['expired', 'soon', 'safe']);
    document.querySelectorAll('#exportStatusGroup input[type="checkbox"]').forEach((cb) => {
      cb.checked = wantSet.has(cb.value);
    });
    $('exportDateFrom').value = '';
    $('exportDateTo').value = '';
    document.querySelectorAll('[data-exp-range]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.expRange === 'all');
    });

    updateExportPreview();
    openModal('shareListModal');
  }

  // ---------- Pure JS Multi-Sheet .xlsx Builder (OOXML + ZIP Store) ----------
  function escapeXml(str) {
    return String(str ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function excelColName(n) {
    let s = '';
    let idx = n;
    while (idx > 0) {
      const rem = (idx - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      idx = Math.floor((idx - 1) / 26);
    }
    return s;
  }

  function sanitizeSheetName(raw, usedLower) {
    let base = String(raw || 'Other')
      .replace(/[:\\/?*\[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!base) base = 'Other';
    if (base.toLowerCase() === 'history') base = 'Finished History';
    let candidate = base.slice(0, 31).trim() || 'Sheet';
    let counter = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      const suffix = ` (${counter})`;
      candidate = `${base.slice(0, 31 - suffix.length).trim()}${suffix}`;
      counter++;
    }
    usedLower.add(candidate.toLowerCase());
    return candidate;
  }

  function buildWorksheetXml(rows, colWidths, autoFilterRef = '') {
    const colsXml = colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('');

    const rowsXml = rows
      .map((cells, rIdx) => {
        const rNum = rIdx + 1;
        const cellsXml = cells
          .map((cell, cIdx) => {
            if (cell === null || cell === undefined) return '';
            const ref = `${excelColName(cIdx + 1)}${rNum}`;
            const val = typeof cell === 'object' && cell !== null && 'v' in cell ? cell.v : cell;
            const style = typeof cell === 'object' && cell !== null && cell.s ? ` s="${cell.s}"` : '';
            if (typeof val === 'number' && Number.isFinite(val)) {
              return `<c r="${ref}" t="n"${style}><v>${val}</v></c>`;
            }
            const text = String(val ?? '');
            if (text === '' && !style) return '';
            return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cellsXml}</row>`;
      })
      .join('');

    const afXml = autoFilterRef ? `<autoFilter ref="${autoFilterRef}"/>` : '';
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `<cols>${colsXml}</cols>` +
      `<sheetData>${rowsXml}</sheetData>` +
      afXml +
      '</worksheet>'
    );
  }

  const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32Bytes(u8) {
    let crc = 0xffffffff;
    for (let i = 0; i < u8.length; i++) {
      crc = CRC32_TABLE[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipStore(entries) {
    const enc = new TextEncoder();
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

    for (const entry of entries) {
      const nameBytes = enc.encode(entry.name);
      const dataBytes = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
      const crc = crc32Bytes(dataBytes);
      const size = dataBytes.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lhv = new DataView(lh.buffer);
      lhv.setUint32(0, 0x04034b50, true);
      lhv.setUint16(4, 20, true);
      lhv.setUint16(6, 0x0800, true);
      lhv.setUint16(8, 0, true);
      lhv.setUint16(10, dosTime, true);
      lhv.setUint16(12, dosDate, true);
      lhv.setUint32(14, crc, true);
      lhv.setUint32(18, size, true);
      lhv.setUint32(22, size, true);
      lhv.setUint16(26, nameBytes.length, true);
      lhv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localChunks.push(lh, dataBytes);

      const ch = new Uint8Array(46 + nameBytes.length);
      const chv = new DataView(ch.buffer);
      chv.setUint32(0, 0x02014b50, true);
      chv.setUint16(4, 20, true);
      chv.setUint16(6, 20, true);
      chv.setUint16(8, 0x0800, true);
      chv.setUint16(10, 0, true);
      chv.setUint16(12, dosTime, true);
      chv.setUint16(14, dosDate, true);
      chv.setUint32(16, crc, true);
      chv.setUint32(20, size, true);
      chv.setUint32(24, size, true);
      chv.setUint16(28, nameBytes.length, true);
      chv.setUint16(30, 0, true);
      chv.setUint16(32, 0, true);
      chv.setUint16(34, 0, true);
      chv.setUint16(36, 0, true);
      chv.setUint32(38, 0, true);
      chv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      centralChunks.push(ch);
      offset += lh.length + size;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const c of centralChunks) centralSize += c.length;

    const eocd = new Uint8Array(22);
    const eocdv = new DataView(eocd.buffer);
    eocdv.setUint32(0, 0x06054b50, true);
    eocdv.setUint16(4, 0, true);
    eocdv.setUint16(6, 0, true);
    eocdv.setUint16(8, entries.length, true);
    eocdv.setUint16(10, entries.length, true);
    eocdv.setUint32(12, centralSize, true);
    eocdv.setUint32(16, centralOffset, true);
    eocdv.setUint16(20, 0, true);

    const out = new Uint8Array(centralOffset + centralSize + eocd.length);
    let pos = 0;
    for (const c of localChunks) {
      out.set(c, pos);
      pos += c.length;
    }
    for (const c of centralChunks) {
      out.set(c, pos);
      pos += c.length;
    }
    out.set(eocd, pos);
    return out;
  }

  function buildMultiSheetXlsx(acct, entries, filterMeta, statuses) {
    const statusSet = new Set(statuses && statuses.length ? statuses : EXPORT_STATUS_TABS.map((t) => t.key));
    const selectedTabs = EXPORT_STATUS_TABS.filter((t) => statusSet.has(t.key));
    const categoryGroups = groupEntriesByCategory(entries);
    const usedNames = new Set();
    const sheets = [];

    const overviewName = sanitizeSheetName('Overview', usedNames);
    const statusSheetMeta = selectedTabs.map((tab) => {
      const list = entries
        .filter((e) => e.st.key === tab.key)
        .sort((a, b) => {
          const catCmp = String(a.item.category || 'Other').localeCompare(String(b.item.category || 'Other'));
          if (catCmp !== 0) return catCmp;
          const la = a.st.left === null || a.st.left === undefined ? Number.POSITIVE_INFINITY : a.st.left;
          const lb = b.st.left === null || b.st.left === undefined ? Number.POSITIVE_INFINITY : b.st.left;
          if (la !== lb) return la - lb;
          return String(a.item.name || '').localeCompare(String(b.item.name || ''));
        });
      return {
        ...tab,
        list,
        sheetName: sanitizeSheetName(tab.sheetName, usedNames),
      };
    });

    // Overview Sheet (Picklist Sheets Summary + Product Category Breakdown)
    const { stText, rangeText } = filterMeta;
    const overviewRows = [
      [{ v: `ShelfGuard Report — ${acct.accountName}`, s: 1 }],
      [{ v: `Picklist Sheets: ${stText} | Date Range: ${rangeText} | Generated: ${formatDateInput(todayLocal())}`, s: 5 }],
      [],
      [{ v: '1. Selected Picklist Sheets Summary', s: 5 }],
      [
        { v: 'Excel Sheet Tab', s: 2 },
        { v: 'Picklist Status', s: 2 },
        { v: 'Items Count', s: 2 },
        { v: 'Total Qty', s: 2 },
        { v: 'Stock Value (INR)', s: 2 },
      ],
    ];

    let sumItems = 0;
    let sumQty = 0;
    let sumVal = 0;
    for (const meta of statusSheetMeta) {
      let tQty = 0;
      let tVal = 0;
      for (const { item } of meta.list) {
        const q = Number(item.qty || 1);
        tQty += q;
        tVal += Number(item.price || 0) * q;
      }
      sumItems += meta.list.length;
      sumQty += tQty;
      sumVal += tVal;
      const stStyle = meta.key === 'expired' ? 3 : meta.key === 'soon' ? 4 : meta.key === 'safe' ? 7 : 8;
      overviewRows.push([
        { v: meta.sheetName, s: 0 },
        { v: meta.label, s: stStyle },
        { v: meta.list.length, s: 0 },
        { v: tQty, s: 0 },
        { v: tVal, s: 0 },
      ]);
    }
    overviewRows.push([
      { v: 'TOTAL', s: 6 },
      { v: `${statusSheetMeta.length} Picklist Sheets`, s: 6 },
      { v: sumItems, s: 6 },
      { v: sumQty, s: 6 },
      { v: sumVal, s: 6 },
    ]);

    overviewRows.push([]);
    overviewRows.push([{ v: '2. Product Category Breakdown', s: 5 }]);
    overviewRows.push([
      { v: 'Product Category', s: 2 },
      { v: 'Expired', s: 2 },
      { v: 'Expiring Soon', s: 2 },
      { v: 'Fresh / Safe', s: 2 },
      { v: 'Finished', s: 2 },
      { v: 'Total Items', s: 2 },
      { v: 'Total Qty', s: 2 },
      { v: 'Stock Value (INR)', s: 2 },
    ]);

    let gExp = 0;
    let gSoon = 0;
    let gSafe = 0;
    let gHist = 0;
    let gItems = 0;
    let gQty = 0;
    let gVal = 0;

    if (categoryGroups.length === 0) {
      overviewRows.push([{ v: 'No matching items in selected statuses / dates.', s: 0 }]);
    } else {
      for (const [cat, list] of categoryGroups) {
        let cExp = 0;
        let cSoon = 0;
        let cSafe = 0;
        let cHist = 0;
        let cQty = 0;
        let cVal = 0;
        for (const { item, st } of list) {
          if (st.key === 'expired') cExp++;
          else if (st.key === 'soon') cSoon++;
          else if (st.key === 'safe') cSafe++;
          else cHist++;
          const q = Number(item.qty || 1);
          cQty += q;
          cVal += Number(item.price || 0) * q;
        }
        gExp += cExp;
        gSoon += cSoon;
        gSafe += cSafe;
        gHist += cHist;
        gItems += list.length;
        gQty += cQty;
        gVal += cVal;

        overviewRows.push([
          { v: cat, s: 0 },
          { v: cExp, s: cExp > 0 ? 3 : 0 },
          { v: cSoon, s: cSoon > 0 ? 4 : 0 },
          { v: cSafe, s: cSafe > 0 ? 7 : 0 },
          { v: cHist, s: 0 },
          { v: list.length, s: 0 },
          { v: cQty, s: 0 },
          { v: cVal, s: 0 },
        ]);
      }
      overviewRows.push([
        { v: 'GRAND TOTAL', s: 6 },
        { v: gExp, s: 6 },
        { v: gSoon, s: 6 },
        { v: gSafe, s: 6 },
        { v: gHist, s: 6 },
        { v: gItems, s: 6 },
        { v: gQty, s: 6 },
        { v: gVal, s: 6 },
      ]);
    }

    sheets.push({
      name: overviewName,
      xml: buildWorksheetXml(overviewRows, [24, 18, 16, 15, 16, 13, 12, 18]),
    });

    // Separate Sheet Per Selected Multi-Picklist Status (items organized by Product Category)
    const statusColWidths = [7, 18, 28, 14, 18, 11, 9, 15, 17, 14, 16, 22, 26];
    for (const meta of statusSheetMeta) {
      const rows = [
        [{ v: `${acct.accountName} — ${meta.label} (${meta.list.length} items) | Date Range: ${rangeText}`, s: 1 }],
        [
          { v: 'S.No', s: 2 },
          { v: 'Category', s: 2 },
          { v: 'Item Name', s: 2 },
          { v: 'Expiry Date', s: 2 },
          { v: 'Status', s: 2 },
          { v: 'Days Left', s: 2 },
          { v: 'Qty', s: 2 },
          { v: 'Unit Price (INR)', s: 2 },
          { v: 'Total Value (INR)', s: 2 },
          { v: 'Batch', s: 2 },
          { v: 'Rack / Shelf', s: 2 },
          { v: 'Barcode / QR', s: 2 },
          { v: 'Notes', s: 2 },
        ],
      ];

      let tabQty = 0;
      let tabVal = 0;
      if (meta.list.length === 0) {
        rows.push([
          { v: '', s: 0 },
          { v: '—', s: 0 },
          { v: `No items in "${meta.label}" for selected date range.`, s: 0 },
        ]);
      } else {
        meta.list.forEach(({ item, st }, idx) => {
          const q = Number(item.qty || 1);
          const unit = Number(item.price || 0);
          const tot = unit * q;
          tabQty += q;
          tabVal += tot;
          const stStyle = st.key === 'expired' ? 3 : st.key === 'soon' ? 4 : st.key === 'safe' ? 7 : 8;
          rows.push([
            { v: idx + 1, s: 0 },
            { v: item.category || 'Other', s: 0 },
            { v: item.name || '', s: 0 },
            { v: item.expiryDate || '', s: 0 },
            { v: st.label, s: stStyle },
            { v: st.left === null || st.left === undefined ? '—' : st.left, s: 0 },
            { v: q, s: 0 },
            { v: unit || 0, s: 0 },
            { v: tot || 0, s: 0 },
            { v: item.batch || '', s: 0 },
            { v: item.rack || '', s: 0 },
            { v: item.code || '', s: 0 },
            { v: item.notes || '', s: 0 },
          ]);
        });
      }

      rows.push([
        { v: '', s: 6 },
        { v: `${meta.label} Total`, s: 6 },
        { v: `${meta.list.length} items`, s: 6 },
        { v: '', s: 6 },
        { v: '', s: 6 },
        { v: '', s: 6 },
        { v: tabQty, s: 6 },
        { v: '', s: 6 },
        { v: tabVal, s: 6 },
        { v: '', s: 6 },
        { v: '', s: 6 },
        { v: '', s: 6 },
        { v: '', s: 6 },
      ]);

      sheets.push({
        name: meta.sheetName,
        xml: buildWorksheetXml(
          rows,
          statusColWidths,
          meta.list.length > 0 ? `A2:M${2 + meta.list.length}` : 'A2:M2'
        ),
      });
    }

    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="7">' +
      '<font><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>' +
      '<font><b/><sz val="12"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF991B1B"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF92400E"/></font>' +
      '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF475569"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF166534"/></font>' +
      '</fonts>' +
      '<fills count="9">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF0D9488"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2">' +
      '<border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="9">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0"/>' +
      '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0"/>' +
      '<xf numFmtId="0" fontId="4" fillId="5" borderId="1" xfId="0"/>' +
      '<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0"/>' +
      '<xf numFmtId="0" fontId="6" fillId="7" borderId="1" xfId="0"/>' +
      '<xf numFmtId="0" fontId="5" fillId="8" borderId="1" xfId="0"/>' +
      '</cellXfs>' +
      '</styleSheet>';

    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      '</Types>';

    const rootRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    const workbookXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets>' +
      '</workbook>';

    const workbookRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>';

    const zipFiles = [
      { name: '[Content_Types].xml', data: contentTypesXml },
      { name: '_rels/.rels', data: rootRelsXml },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
      { name: 'xl/styles.xml', data: stylesXml },
      ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml })),
    ];

    return { bytes: buildZipStore(zipFiles), sheetCount: sheets.length };
  }

  function prepareFilteredExcelPayload() {
    const acct = getActiveAccount();
    if (!acct) return null;
    const { statuses, dateFrom, dateTo } = readExportModalFilterState();
    if (statuses.length === 0) {
      showToast('Select at least one status from the picklist.');
      return null;
    }
    const entries = getExportEntriesForAccount(acct, statuses, dateFrom, dateTo);
    const filterMeta = formatFilterBadgeText(statuses, dateFrom, dateTo);
    const { bytes, sheetCount } = buildMultiSheetXlsx(acct, entries, filterMeta, statuses);
    const filename = `shelfguard-${acct.type}-report-${formatDateInput(todayLocal())}.xlsx`;
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return { acct, entries, statuses, bytes, sheetCount, filename, mime };
  }

  function buildFilteredCsvString(acct, entries) {
    const header = [
      'Picklist Status',
      'Category',
      'Item Name',
      'Expiry Date',
      'Status Detail',
      'Days Left',
      'Qty',
      'Unit Price (INR)',
      'Total Value (INR)',
      'Batch',
      'Rack',
      'Barcode / QR',
      'Notes',
    ];
    const lines = [header.join(',')];
    for (const { item, st } of entries) {
      const q = Number(item.qty || 1);
      const unit = Number(item.price || 0);
      const stBucket = st.key === 'expired' ? 'Expired' : st.key === 'soon' ? 'Expiring Soon' : st.key === 'safe' ? 'Fresh / Safe' : 'Finished';
      const row = [
        stBucket,
        item.category || 'Other',
        item.name || '',
        item.expiryDate || '',
        st.label,
        st.left === null || st.left === undefined ? '' : st.left,
        q,
        unit,
        unit * q,
        item.batch || '',
        item.rack || '',
        item.code || '',
        item.notes || '',
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
      lines.push(row.join(','));
    }
    return '\uFEFF' + lines.join('\n');
  }

  function downloadFilteredExcelLocal() {
    const payload = prepareFilteredExcelPayload();
    if (!payload) return;
    downloadFile(payload.filename, payload.bytes, payload.mime);
    closeModal('shareListModal');
    showToast(`Downloaded ${payload.filename} (${payload.sheetCount} sheets) locally!`);
  }

  async function shareExcelOnWhatsapp() {
    const payload = prepareFilteredExcelPayload();
    if (!payload) return;

    const notice = $('waShareNotice');
    if (notice) notice.classList.add('hidden');
    const btn = $('btnShareExcelWhatsapp');
    const originalBtnText = btn ? btn.textContent : '';

    // 1. Upload .xlsx to public cloud storage and open WhatsApp contact picker with a real clickable .xlsx download link
    if (cloudEnabled() && window.ShelfGuardCloud?.uploadReportXlsx) {
      if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Preparing clickable Excel link...';
      }
      try {
        const up = await window.ShelfGuardCloud.uploadReportXlsx(payload.filename, payload.bytes);
        if (up.ok && up.publicUrl) {
          const stSet = new Set(payload.statuses || []);
          const sheetList = ['Overview', ...EXPORT_STATUS_TABS.filter((t) => stSet.has(t.key)).map((t) => t.label)].join(', ');
          const viewerUrl = new URL('./report.html', window.location.href);
          viewerUrl.searchParams.set('f', up.filename);
          const msg = `*ShelfGuard Excel Report — ${payload.acct.accountName}*\nItems: ${payload.entries.length}\nSheets: ${sheetList}\n\nOpen Excel Sheets:\n${viewerUrl.toString()}`;
          closeModal('shareListModal');
          window.open(buildWhatsAppUrl(msg), '_blank', 'noopener');
          showToast('Excel viewer link opened in WhatsApp — pick your contact!');
          return;
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = originalBtnText;
        }
      }
    }

    // 2. Fallback on phones / Safari that permit direct file sharing via native Share Sheet
    const xlsxFile = new File([payload.bytes], payload.filename, { type: payload.mime });
    if (navigator.share && navigator.canShare && navigator.canShare({ files: [xlsxFile] })) {
      try {
        await navigator.share({
          title: `ShelfGuard — ${payload.acct.accountName}`,
          files: [xlsxFile],
        });
        closeModal('shareListModal');
        showToast(`Excel (.xlsx) with ${payload.sheetCount} sheets shared!`);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    const isMobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    const csvName = payload.filename.replace(/\.xlsx$/i, '.csv');
    const csvFile = new File([buildFilteredCsvString(payload.acct, payload.entries)], csvName, {
      type: 'text/csv',
    });
    if (isMobileDevice && navigator.share && navigator.canShare && navigator.canShare({ files: [csvFile] })) {
      try {
        await navigator.share({
          title: `ShelfGuard — ${payload.acct.accountName}`,
          files: [csvFile],
        });
        closeModal('shareListModal');
        showToast('Excel-compatible spreadsheet (.csv) attached for WhatsApp!');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    if (notice) {
      notice.textContent =
        'Cloud Excel link needs Supabase storage upload permission once (or click "Download Excel (.xlsx) Locally" above and attach the file manually in WhatsApp).';
      notice.classList.remove('hidden');
    }
    showToast('Use Download Excel (.xlsx) above, then attach the file in WhatsApp.');
  }

  function shareAllUrgentWhatsApp() {
    const acct = getActiveAccount();
    if (!acct) return;
    const urgent = getUrgentEntries(acct);
    openExportModal(urgent.length > 0 ? 'urgent' : 'all');
  }

  function shareSingleWhatsApp(item, st) {
    if (isShopAccount() && st.key === 'soon') {
      openClearanceModal(item.id);
      return;
    }
    const acct = getActiveAccount();
    const msg = `*[EXPIRY REMINDER] ${acct.accountName}*\nItem: *${item.name}*\nStatus: ${st.label}\nExpiry: ${formatReadableDate(item.expiryDate)}\nQty: ${item.qty || 1}\n\nMark finished in ShelfGuard if already used.`;
    window.open(buildWhatsAppUrl(msg), '_blank', 'noopener');
  }

  // ---------- QR / Barcode Sticker Generator ----------
  function renderStickerGraphic() {
    const name = $('stkName').value.trim() || 'Item';
    const cat = $('stkCategory').value.trim() || 'Groceries';
    const days = Number($('stkDays').value || 30);
    const price = $('stkPrice').value.trim();
    const payload = `SG|${name}|${cat}|${days}|1|${price}`;

    $('stkPreviewTitle').textContent = name;
    $('stkPreviewMeta').textContent = `${cat} • +${days}d${price ? ` • ₹${price}` : ''}`;
    $('stkPayloadText').textContent = payload;

    const target = $('stkCodeGraphic');
    target.innerHTML = '';

    if (typeof window.qrcode === 'function') {
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(payload);
        qr.make();
        target.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2 });
        return;
      } catch {
        // Fallback below
      }
    }

    target.innerHTML = buildDeterministicCodeSvg(payload);
  }

  function downloadStickerPng() {
    const title = $('stkName').value.trim() || 'ShelfGuard Label';
    const cat = $('stkCategory').value.trim() || 'Groceries';
    const days = Number($('stkDays').value || 30);
    const price = $('stkPrice').value.trim();
    const svg = $('stkCodeGraphic').querySelector('svg');
    if (!svg) {
      showToast('Sticker graphic not ready.');
      return;
    }

    const svgData = new XMLSerializer().serializeToString(svg);
    const svgUrl = URL.createObjectURL(new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 440;
      canvas.height = 500;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 4;
      ctx.strokeRect(12, 12, canvas.width - 24, canvas.height - 24);

      ctx.fillStyle = '#0f766e';
      ctx.font = 'bold 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SHELFGUARD QR STICKER', canvas.width / 2, 48);

      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText(title.slice(0, 26), canvas.width / 2, 86);

      const qrSize = 260;
      ctx.drawImage(img, (canvas.width - qrSize) / 2, 110, qrSize, qrSize);

      ctx.fillStyle = '#475569';
      ctx.font = '600 18px sans-serif';
      ctx.fillText(`${cat} • +${days} Days${price ? ` • Rs.${price}` : ''}`, canvas.width / 2, 412);

      ctx.fillStyle = '#64748b';
      ctx.font = '500 14px sans-serif';
      ctx.fillText('Scan with ShelfGuard to auto-fill & track expiry', canvas.width / 2, 452);

      URL.revokeObjectURL(svgUrl);
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `sticker-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
      a.click();
      showToast('Sticker PNG downloaded! Ready to print or share.');
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
      showToast('Could not export PNG in this browser — use Print Sticker.');
    };
    img.src = svgUrl;
  }

  function buildDeterministicCodeSvg(text) {
    let bars = '';
    let x = 8;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      for (let b = 0; b < 4; b++) {
        const w = ((code >> (b * 2)) & 3) + 1;
        if (b % 2 === 0) {
          bars += `<rect x="${x}" y="4" width="${w}" height="46" fill="#0f172a"/>`;
        }
        x += w + 1;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.min(240, x + 8)}" height="54" viewBox="0 0 ${x + 8} 54">${bars}</svg>`;
  }

  function openStickerForItem(item) {
    $('stkName').value = item.name;
    $('stkCategory').value = item.category;
    $('stkDays').value = Math.max(1, daysUntil(item.expiryDate));
    $('stkPrice').value = item.price || '';
    renderStickerGraphic();
    openModal('stickerModal');
  }

  let selectedProPlan = 'monthly';
  let adsenseScriptLoaded = false;

  function syncProUi(acct) {
    const isPro = Boolean(acct && acct.isPro);
    const adBar = $('adBannerBar');
    if (adBar) {
      adBar.classList.toggle('hidden', isPro || !acct);
    }

    const cfg = window.SHELFGUARD_CONFIG || {};
    const monthly = Number(cfg.PRO_MONTHLY_INR || 99);
    const badge = $('drawerProBadge');
    if (badge) {
      badge.textContent = isPro ? 'PRO ACTIVE' : `₹${monthly}`;
      badge.classList.toggle('is-pro', isPro);
    }

    if (!isPro && acct && cfg.ADSENSE_CLIENT && cfg.ADSENSE_SLOT && !adsenseScriptLoaded) {
      adsenseScriptLoaded = true;
      const adContent = $('adBannerContent');
      if (adContent) {
        const ins = document.createElement('ins');
        ins.className = 'adsbygoogle';
        ins.style.display = 'block';
        ins.setAttribute('data-ad-client', cfg.ADSENSE_CLIENT);
        ins.setAttribute('data-ad-slot', cfg.ADSENSE_SLOT);
        ins.setAttribute('data-ad-format', 'auto');
        ins.setAttribute('data-full-width-responsive', 'true');
        adContent.innerHTML = '';
        adContent.appendChild(ins);
        const s = document.createElement('script');
        s.async = true;
        s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(cfg.ADSENSE_CLIENT)}`;
        s.crossOrigin = 'anonymous';
        s.onload = () => {
          try {
            (window.adsbygoogle = window.adsbygoogle || []).push({});
          } catch {
            // ignore adblocker
          }
        };
        document.head.appendChild(s);
      }
    }
  }

  function updateProPlanSelection(plan) {
    selectedProPlan = plan === 'yearly' ? 'yearly' : 'monthly';
    const cfg = window.SHELFGUARD_CONFIG || {};
    const monthly = Number(cfg.PRO_MONTHLY_INR || 99);
    const yearly = Number(cfg.PRO_YEARLY_INR || 799);
    $('proMonthlyPriceText').textContent = `₹${monthly} / month`;
    $('proYearlyPriceText').textContent = `₹${yearly} / year`;

    document.querySelectorAll('[data-pro-plan]').forEach((card) => {
      card.classList.toggle('active', card.dataset.proPlan === selectedProPlan);
    });
    const payAmt = selectedProPlan === 'yearly' ? yearly : monthly;
    $('btnPayGoPro').textContent = `💳 Pay ₹${payAmt} & Remove Ads`;
  }

  function openProUpgradeModal() {
    const acct = getActiveAccount();
    const isPro = Boolean(acct && acct.isPro);
    $('proActiveBanner').classList.toggle('hidden', !isPro);
    $('proPurchaseSection').classList.toggle('hidden', isPro);
    $('proPaymentNotice').classList.add('hidden');
    updateProPlanSelection(selectedProPlan);
    openModal('proUpgradeModal');
  }

  let razorpayScriptPromise = null;

  function loadRazorpayCheckoutScript() {
    if (window.Razorpay) return Promise.resolve();
    if (razorpayScriptPromise) return razorpayScriptPromise;
    razorpayScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        razorpayScriptPromise = null;
        reject(new Error('Could not load Razorpay checkout'));
      };
      document.head.appendChild(s);
    });
    return razorpayScriptPromise;
  }

  function activateProLocally(plan) {
    const acct = getActiveAccount();
    if (!acct) return;
    acct.isPro = true;
    acct.proPlan = plan === 'yearly' ? 'yearly' : 'monthly';
    saveStore(false);
    render();
    closeModal('proUpgradeModal');
    showToast('👑 Payment verified! ShelfGuard Pro is active & ads are off.');
  }

  async function handleProCheckout() {
    const cfg = window.SHELFGUARD_CONFIG || {};
    const notice = $('proPaymentNotice');
    const payBtn = $('btnPayGoPro');
    const acct = getActiveAccount();
    const payUrl = String(cfg.RAZORPAY_PAYMENT_LINK || '').trim();
    const playUrl = String(cfg.PLAY_STORE_URL || '').trim();
    const restorePayBtn = () => {
      if (payBtn) payBtn.disabled = false;
      updateProPlanSelection(selectedProPlan);
    };

    notice.classList.add('hidden');
    if (!acct) return;

    // 1. Native Android / Google Play Billing bridge (when wrapped for Play Store)
    if (window.ShelfGuardNativeBilling && typeof window.ShelfGuardNativeBilling.purchasePro === 'function') {
      try {
        if (payBtn) {
          payBtn.disabled = true;
          payBtn.textContent = '⏳ Opening Google Play Billing...';
        }
        const nativeRes = await window.ShelfGuardNativeBilling.purchasePro({
          accountId: acct.id,
          plan: selectedProPlan,
        });
        if (nativeRes && nativeRes.ok) {
          activateProLocally(nativeRes.plan || selectedProPlan);
        } else if (nativeRes && nativeRes.message) {
          notice.textContent = nativeRes.message;
          notice.classList.remove('hidden');
        }
      } catch (err) {
        notice.textContent = err?.message || 'Google Play Billing cancelled or failed.';
        notice.classList.remove('hidden');
      } finally {
        restorePayBtn();
      }
      return;
    }

    // 2. Automatic Razorpay Checkout + Server HMAC Verification (Web / PWA)
    if (serverHealth.online && serverHealth.razorpayConfigured) {
      try {
        if (payBtn) {
          payBtn.disabled = true;
          payBtn.textContent = '⏳ Starting secure checkout...';
        }
        const orderRes = await fetch(`${apiBase()}/api/payments/create-order`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accountId: acct.id, plan: selectedProPlan }),
        });
        const orderData = await orderRes.json().catch(() => ({}));
        if (!orderRes.ok || !orderData.orderId || !orderData.keyId) {
          throw new Error(orderData.error || 'Unable to start Razorpay order');
        }

        await loadRazorpayCheckoutScript();
        if (!window.Razorpay) {
          throw new Error('Razorpay Checkout unavailable');
        }

        const rzp = new window.Razorpay({
          key: orderData.keyId,
          amount: orderData.amount,
          currency: orderData.currency || 'INR',
          name: 'ShelfGuard Pro',
          description: selectedProPlan === 'yearly' ? 'Yearly Ad-Free + WhatsApp Alerts' : 'Monthly Ad-Free + WhatsApp Alerts',
          order_id: orderData.orderId,
          prefill: {
            name: acct.accountName || '',
            contact: acct.whatsappNumber || '',
          },
          notes: {
            account_id: acct.id,
            plan: selectedProPlan,
          },
          theme: { color: '#1a73e8' },
          modal: {
            ondismiss() {
              restorePayBtn();
              notice.textContent = 'Payment cancelled. No amount was charged.';
              notice.classList.remove('hidden');
            },
          },
          handler: async (paymentResponse) => {
            try {
              if (payBtn) {
                payBtn.disabled = true;
                payBtn.textContent = '⏳ Verifying payment...';
              }
              const verifyRes = await fetch(`${apiBase()}/api/payments/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  accountId: acct.id,
                  plan: selectedProPlan,
                  razorpay_order_id: paymentResponse.razorpay_order_id,
                  razorpay_payment_id: paymentResponse.razorpay_payment_id,
                  razorpay_signature: paymentResponse.razorpay_signature,
                }),
              });
              const verifyData = await verifyRes.json().catch(() => ({}));
              if (!verifyRes.ok || !verifyData.ok) {
                throw new Error(verifyData.error || 'Payment verification failed');
              }
              restorePayBtn();
              activateProLocally(verifyData.plan || selectedProPlan);
            } catch (verifyErr) {
              restorePayBtn();
              notice.textContent = `${verifyErr?.message || 'Verification pending'}. If amount was deducted, Razorpay webhook will activate Pro automatically within a minute.`;
              notice.classList.remove('hidden');
            }
          },
        });

        rzp.on('payment.failed', (failEvent) => {
          restorePayBtn();
          const reason = failEvent?.error?.description || 'Payment failed. Please try again.';
          notice.textContent = reason;
          notice.classList.remove('hidden');
        });
        rzp.open();
      } catch (err) {
        restorePayBtn();
        notice.textContent = err?.message || 'Unable to launch payment checkout.';
        notice.classList.remove('hidden');
      }
      return;
    }

    // 3. Payment Link with account note (auto-activates via Razorpay Webhook)
    if (payUrl) {
      let targetUrl = payUrl;
      try {
        const u = new URL(payUrl);
        u.searchParams.set('notes[account_id]', acct.id);
        u.searchParams.set('notes[plan]', selectedProPlan);
        targetUrl = u.toString();
      } catch {
        // use raw link if not a full URL
      }
      window.open(targetUrl, '_blank', 'noopener');
      notice.textContent =
        'Payment page opened! Once payment succeeds, Razorpay Webhook activates Pro automatically on your account (refresh after paying).';
      notice.classList.remove('hidden');
      return;
    }

    // 4. Play Store App fallback
    if (playUrl && /Android/i.test(navigator.userAgent || '')) {
      window.open(playUrl, '_blank', 'noopener');
      notice.textContent = 'Opening Google Play Store for automatic Pro subscription.';
      notice.classList.remove('hidden');
      return;
    }

    notice.textContent =
      'Automatic checkout needs BACKEND_URL in config.js plus RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET & RAZORPAY_WEBHOOK_SECRET on the server (or Google Play Billing on Android).';
    notice.classList.remove('hidden');
  }

  async function sendTestWhatsappFromModal() {
    const acct = getActiveAccount();
    if (!acct) return;
    const noteEl = $('waTestNote');
    const phone = normalizeWhatsapp(acct.whatsappNumber);
    if (!phone) {
      showToast('Add a valid WhatsApp number in Account Settings first.');
      return;
    }
    if (!serverHealth.online || !serverHealth.whatsappCloudConfigured) {
      noteEl.textContent =
        'WhatsApp Auto-Sender server is not connected yet. Deploy server.js (e.g. on Render using render.yaml) with WHATSAPP_TOKEN & WHATSAPP_PHONE_NUMBER_ID, and set BACKEND_URL in config.js.';
      noteEl.classList.remove('hidden');
      return;
    }

    try {
      const res = await fetch(`${apiBase()}/api/whatsapp/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: phone, accountName: acct.accountName }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        noteEl.textContent = `✅ Test WhatsApp sent to +${phone}!`;
        noteEl.classList.remove('hidden');
        showToast('Test WhatsApp sent!');
      } else {
        noteEl.textContent = `WhatsApp API error: ${data.reason || data.error || 'Check Meta token & test number'}`;
        noteEl.classList.remove('hidden');
      }
    } catch (err) {
      noteEl.textContent = `Could not reach backend server: ${err.message}`;
      noteEl.classList.remove('hidden');
    }
  }

  // ---------- Toast ----------
  function showToast(msg, undoFn = null) {
    clearTimeout(toastTimer);
    $('toastMessage').textContent = msg;
    const undoBtn = $('toastUndo');
    lastUndoAction = undoFn;
    undoBtn.classList.toggle('hidden', !undoFn);
    $('toast').classList.remove('hidden');
    toastTimer = setTimeout(() => {
      $('toast').classList.add('hidden');
      lastUndoAction = null;
    }, 4500);
  }

  // ---------- Navigation Drawer, Bulk Import, Rate & Share App ----------
  function openDrawer() {
    const acct = getActiveAccount();
    if (acct) {
      $('drawerAvatar').textContent = acct.type === 'shop' ? '🏪' : '🏠';
      $('drawerAccountName').textContent = acct.accountName;
      $('drawerAccountMeta').textContent = `${acct.type === 'shop' ? 'Shop' : 'Home'} • ${formatDisplayWhatsapp(acct.whatsappNumber)}`;
    }
    $('drawerBackdrop').classList.remove('hidden');
    $('appDrawer').classList.remove('hidden');
  }

  function closeDrawer() {
    $('drawerBackdrop').classList.add('hidden');
    $('appDrawer').classList.add('hidden');
  }

  function setSelectedStars(stars) {
    selectedAppRating = Math.max(1, Math.min(5, Number(stars || 5)));
    document.querySelectorAll('#ratingStarsGroup .star-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.star) <= selectedAppRating);
    });
  }

  function openRateAppModal() {
    const saved = Number(localStorage.getItem('sg_user_rating') || 5);
    setSelectedStars(saved);
    $('rateFeedbackInput').value = localStorage.getItem('sg_user_feedback') || '';
    const playUrl = String(window.SHELFGUARD_CONFIG?.PLAY_STORE_URL || '').trim();
    const playBtn = $('btnRatePlayStore');
    if (playBtn) {
      if (playUrl) {
        playBtn.href = playUrl;
        playBtn.classList.remove('hidden');
      } else {
        playBtn.classList.add('hidden');
      }
    }
    openModal('rateAppModal');
  }

  async function shareAppWithFriends() {
    const appUrl = new URL('./', window.location.href).toString();
    const shareText = `Try ShelfGuard — Smart Expiry Reminder & Barcode Scanner for Home & Shop! Track expiry dates, get WhatsApp & browser reminders, and export Excel reports:\n${appUrl}`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: 'ShelfGuard — Smart Expiry Reminder',
          text: 'Never let groceries, medicines, or store stock expire silently.',
          url: appUrl,
        });
        showToast('Thanks for sharing ShelfGuard!');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(appUrl);
      showToast('App link copied! Opening WhatsApp to share...');
    } catch {
      // ignore clipboard block
    }
    window.open(buildWhatsAppUrl(shareText), '_blank', 'noopener');
  }

  function downloadImportTemplateCsv() {
    const sample = [
      'Item Name,Category,Expiry Date,Qty,Unit Price,Batch,Rack,Barcode,Notes',
      'Fresh Milk 1L,Dairy,2026-12-20,2,54,D-101,Fridge Top,8901262010023,Daily stock',
      'Paracetamol 650mg,Medicines,2027-06-15,5,34,M-42,Counter A,,Fever strip',
    ].join('\n');
    downloadFile('shelfguard-import-template.csv', '\uFEFF' + sample, 'text/csv;charset=utf-8');
  }

  function parseCsvRows(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"' && clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell.trim());
        cell = '';
      } else if (ch === '\r') {
        // ignore CR
      } else if (ch === '\n') {
        row.push(cell.trim());
        if (row.some((v) => v !== '')) rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
    row.push(cell.trim());
    if (row.some((v) => v !== '')) rows.push(row);
    return rows;
  }

  async function unzipXlsxFilesForImport(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    const dv = new DataView(arrayBuffer);
    const dec = new TextDecoder('utf-8');

    let eocdOffset = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) throw new Error('Invalid .xlsx file');

    const totalEntries = dv.getUint16(eocdOffset + 10, true);
    let ptr = dv.getUint32(eocdOffset + 16, true);
    const files = new Map();

    for (let i = 0; i < totalEntries; i++) {
      if (dv.getUint32(ptr, true) !== 0x02014b50) break;
      const method = dv.getUint16(ptr + 10, true);
      const compSize = dv.getUint32(ptr + 20, true);
      const nameLen = dv.getUint16(ptr + 28, true);
      const extraLen = dv.getUint16(ptr + 30, true);
      const commentLen = dv.getUint16(ptr + 32, true);
      const localOffset = dv.getUint32(ptr + 42, true);
      const name = dec.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen));

      const lNameLen = dv.getUint16(localOffset + 26, true);
      const lExtraLen = dv.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const compressed = u8.subarray(dataStart, dataStart + compSize);

      let rawBytes;
      if (method === 0) {
        rawBytes = compressed;
      } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream('deflate-raw');
        const stream = new Blob([compressed]).stream().pipeThrough(ds);
        rawBytes = new Uint8Array(await new Response(stream).arrayBuffer());
      } else {
        throw new Error(`Unsupported ZIP compression method ${method}`);
      }
      files.set(name, dec.decode(rawBytes));
      ptr += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  function colLettersToZeroIndex(ref) {
    const m = String(ref || '').match(/^([A-Z]+)/i);
    if (!m) return 0;
    const letters = m[1].toUpperCase();
    let n = 0;
    for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return Math.max(0, n - 1);
  }

  function extractXlsxTables(files) {
    const ssXml = files.get('xl/sharedStrings.xml');
    const shared = [];
    if (ssXml) {
      const ssDoc = new DOMParser().parseFromString(ssXml, 'application/xml');
      for (const si of Array.from(ssDoc.getElementsByTagName('si'))) {
        const parts = Array.from(si.getElementsByTagName('t')).map((t) => t.textContent || '');
        shared.push(parts.join(''));
      }
    }

    const wbDoc = new DOMParser().parseFromString(files.get('xl/workbook.xml') || '', 'application/xml');
    const relDoc = new DOMParser().parseFromString(files.get('xl/_rels/workbook.xml.rels') || '', 'application/xml');
    const relMap = new Map();
    for (const rel of Array.from(relDoc.getElementsByTagName('Relationship'))) {
      const target = String(rel.getAttribute('Target') || '').replace(/^\/+/, '');
      relMap.set(rel.getAttribute('Id'), target.startsWith('xl/') ? target : `xl/${target}`);
    }

    const sheetNodes = Array.from(wbDoc.getElementsByTagName('sheet'));
    const tables = [];
    for (const sh of sheetNodes) {
      const sheetName = String(sh.getAttribute('name') || '').trim();
      if (sheetName.toLowerCase() === 'overview' && sheetNodes.length > 1) continue;
      const rId = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const path = relMap.get(rId);
      if (!path || !files.has(path)) continue;

      const doc = new DOMParser().parseFromString(files.get(path), 'application/xml');
      const tableRows = [];
      for (const rEl of Array.from(doc.getElementsByTagName('row'))) {
        const arr = [];
        for (const cEl of Array.from(rEl.getElementsByTagName('c'))) {
          const idx = colLettersToZeroIndex(cEl.getAttribute('r'));
          const t = cEl.getAttribute('t') || '';
          let val = '';
          if (t === 's') {
            const vNode = cEl.getElementsByTagName('v')[0];
            val = vNode ? shared[Number(vNode.textContent)] ?? '' : '';
          } else if (t === 'inlineStr') {
            const tNode = cEl.getElementsByTagName('t')[0];
            val = tNode ? tNode.textContent || '' : '';
          } else {
            const vNode = cEl.getElementsByTagName('v')[0];
            val = vNode ? vNode.textContent || '' : '';
          }
          arr[idx] = String(val).trim();
        }
        if (arr.some((v) => v && v !== '')) tableRows.push(arr.map((v) => v || ''));
      }
      if (tableRows.length > 0) tables.push(tableRows);
    }
    return tables;
  }

  function normalizeImportedDate(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';

    const ymd = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
    if (ymd) {
      return makeIsoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    }
    const ymdCompact = s.match(/^((?:19|20)\d{2})(\d{2})(\d{2})$/);
    if (ymdCompact) {
      return makeIsoDate(Number(ymdCompact[1]), Number(ymdCompact[2]), Number(ymdCompact[3]));
    }
    const dmy = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/);
    if (dmy) {
      const y = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
      return makeIsoDate(y, Number(dmy[2]), Number(dmy[1]));
    }
    const mmyyyy = s.match(/^(\d{1,2})[-\/](\d{4})$/);
    if (mmyyyy) {
      const yr = Number(mmyyyy[2]);
      const mo = Number(mmyyyy[1]);
      if (mo >= 1 && mo <= 12) {
        return makeIsoDate(yr, mo, new Date(yr, mo, 0).getDate());
      }
    }
    const MONTHS = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
      apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
      aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
      nov: 11, november: 11, dec: 12, december: 12,
    };
    const dMonY = s.match(/^(\d{1,2})[-\s]+([A-Za-z]{3,9})[-\s]+(\d{2,4})$/);
    if (dMonY) {
      const mo = MONTHS[dMonY[2].toLowerCase()];
      const y = dMonY[3].length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3]);
      if (mo) return makeIsoDate(y, mo, Number(dMonY[1]));
    }
    const monY = s.match(/^([A-Za-z]{3,9})[-\s]+(\d{4})$/);
    if (monY) {
      const mo = MONTHS[monY[1].toLowerCase()];
      const yr = Number(monY[2]);
      if (mo) return makeIsoDate(yr, mo, new Date(yr, mo, 0).getDate());
    }
    if (/^\d+(\.\d+)?$/.test(s)) {
      const num = Number(s);
      if (num >= 30000 && num <= 90000) {
        const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(num) * 86400000);
        return formatDateInput(dt);
      }
    }
    return '';
  }

  function normalizeImportedCategory(raw) {
    const v = String(raw || '').trim().toLowerCase();
    if (!v) return 'Groceries';
    if (v.includes('dairy') || v.includes('milk')) return 'Dairy';
    if (v.includes('med')) return 'Medicines';
    if (v.includes('bak') || v.includes('snack') || v.includes('bread')) return 'Bakery';
    if (v.includes('fruit') || v.includes('veg')) return 'Fruits & Veg';
    if (v.includes('cosmet') || v.includes('care')) return 'Cosmetics';
    if (v.includes('bever') || v.includes('drink')) return 'Beverages';
    if (v.includes('other')) return 'Other';
    return 'Groceries';
  }

  function parseImportedTableRows(rows, defaultRemindDays) {
    if (!rows || rows.length === 0) return { items: [], skipped: 0 };

    let headerIdx = -1;
    let colMap = {};
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      const normalized = rows[i].map((c) => String(c || '').toLowerCase().trim());
      const nameIdx = normalized.findIndex((c) => c === 'name' || c === 'item name' || c === 'product' || c === 'product name');
      const expIdx = normalized.findIndex((c) => c.includes('expiry') || c === 'exp date' || c === 'exp');
      if (nameIdx !== -1 && expIdx !== -1) {
        headerIdx = i;
        colMap = {
          name: nameIdx,
          expiry: expIdx,
          category: normalized.findIndex((c) => c === 'category' || c === 'cat'),
          qty: normalized.findIndex((c) => c === 'qty' || c === 'quantity' || c === 'units'),
          price: normalized.findIndex((c) => c.includes('unit price') || c === 'price' || c.includes('mrp')),
          batch: normalized.findIndex((c) => c.includes('batch')),
          rack: normalized.findIndex((c) => c.includes('rack') || c.includes('shelf')),
          code: normalized.findIndex((c) => c.includes('barcode') || c === 'code' || c === 'qr'),
          notes: normalized.findIndex((c) => c.includes('note')),
        };
        break;
      }
    }

    if (headerIdx === -1) return { items: [], skipped: rows.length };

    const items = [];
    let skipped = 0;
    const now = Date.now();
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const name = String(row[colMap.name] || '').trim();
      const upperName = name.toUpperCase();
      if (!name || upperName.includes('TOTAL')) {
        continue;
      }
      const expiryDate = normalizeImportedDate(row[colMap.expiry]);
      if (!expiryDate) {
        skipped++;
        continue;
      }
      const qtyRaw = colMap.qty !== -1 ? Number(row[colMap.qty]) : 1;
      const priceRaw = colMap.price !== -1 && row[colMap.price] !== '' ? Number(row[colMap.price]) : '';
      items.push({
        id: crypto.randomUUID ? crypto.randomUUID() : `imp_${now}_${r}`,
        createdAt: now - r,
        code: colMap.code !== -1 ? String(row[colMap.code] || '').trim() : '',
        name,
        category: normalizeImportedCategory(colMap.category !== -1 ? row[colMap.category] : ''),
        expiryDate,
        qty: Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.round(qtyRaw) : 1,
        price: Number.isFinite(priceRaw) && priceRaw >= 0 ? priceRaw : '',
        remindDays: Number(defaultRemindDays || 3),
        batch: colMap.batch !== -1 ? String(row[colMap.batch] || '').trim() : '',
        rack: colMap.rack !== -1 ? String(row[colMap.rack] || '').trim() : '',
        notes: colMap.notes !== -1 ? String(row[colMap.notes] || '').trim() : '',
      });
    }
    return { items, skipped };
  }

  function openImportModal() {
    pendingImportedItems = [];
    $('importItemsFile').value = '';
    $('importPreviewBox').classList.add('hidden');
    $('importPreviewList').innerHTML = '';
    $('importItemsError').classList.add('hidden');
    $('btnConfirmImportItems').disabled = true;
    $('btnConfirmImportItems').textContent = '📥 Import Items';
    openModal('importItemsModal');
  }

  async function handleImportFileSelect(file) {
    const errEl = $('importItemsError');
    const box = $('importPreviewBox');
    const listEl = $('importPreviewList');
    const confirmBtn = $('btnConfirmImportItems');
    errEl.classList.add('hidden');
    box.classList.add('hidden');
    listEl.innerHTML = '';
    pendingImportedItems = [];
    confirmBtn.disabled = true;
    if (!file) return;

    const acct = getActiveAccount();
    const defaultRemind = Number(acct?.defaultReminderDays || (isShopAccount() ? 15 : 3));

    try {
      const lowerName = String(file.name || '').toLowerCase();
      let allItems = [];
      let totalSkipped = 0;

      if (lowerName.endsWith('.xlsx')) {
        const files = await unzipXlsxFilesForImport(await file.arrayBuffer());
        const tables = extractXlsxTables(files);
        for (const rows of tables) {
          const parsed = parseImportedTableRows(rows, defaultRemind);
          allItems = allItems.concat(parsed.items);
          totalSkipped += parsed.skipped;
        }
      } else {
        const text = await file.text();
        const rows = parseCsvRows(text);
        const parsed = parseImportedTableRows(rows, defaultRemind);
        allItems = parsed.items;
        totalSkipped = parsed.skipped;
      }

      if (allItems.length === 0) {
        errEl.textContent =
          'No valid rows found. Make sure your file has "Item Name" and "Expiry Date" (YYYY-MM-DD or DD-MM-YYYY) headers — download our Sample CSV Template to check format.';
        errEl.classList.remove('hidden');
        return;
      }

      pendingImportedItems = allItems;
      $('importPreviewSummary').textContent = `${allItems.length} valid item(s) ready to import${
        totalSkipped > 0 ? ` (${totalSkipped} skipped without valid expiry date)` : ''
      }`;
      allItems.slice(0, 6).forEach((it) => {
        const row = document.createElement('div');
        row.className = 'import-preview-row';
        row.innerHTML = `<span><strong>${escapeHtml(it.name)}</strong> (${escapeHtml(it.category)})</span><span>Exp: ${escapeHtml(it.expiryDate)} • Qty ${it.qty}</span>`;
        listEl.appendChild(row);
      });
      if (allItems.length > 6) {
        const more = document.createElement('small');
        more.className = 'muted-note';
        more.style.margin = '4px 0 0';
        more.textContent = `...and ${allItems.length - 6} more item(s).`;
        listEl.appendChild(more);
      }

      box.classList.remove('hidden');
      confirmBtn.disabled = false;
      confirmBtn.textContent = `📥 Import ${allItems.length} Item(s)`;
    } catch (err) {
      errEl.textContent = `Could not read file: ${err?.message || err}`;
      errEl.classList.remove('hidden');
    }
  }

  // ---------- Export / Import ----------
  function downloadFile(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportCsv() {
    const acct = getActiveAccount();
    const header = ['Account', 'Name', 'Category', 'ExpiryDate', 'Status', 'Qty', 'UnitPriceINR', 'Code', 'Batch', 'Rack'];
    const lines = [header.join(',')];
    for (const item of acct.items) {
      const st = getItemStatus(item);
      const row = [
        acct.accountName,
        item.name,
        item.category,
        item.expiryDate,
        st.label,
        item.qty || 1,
        item.price || 0,
        item.code || '',
        item.batch || '',
        item.rack || '',
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
      lines.push(row.join(','));
    }
    downloadFile(
      `shelfguard-${acct.type}-${formatDateInput(todayLocal())}.csv`,
      '\uFEFF' + lines.join('\n'),
      'text/csv;charset=utf-8'
    );
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function requestPushPermission() {
    if (!('Notification' in window)) {
      showToast('This browser does not support desktop/mobile push notifications.');
      return;
    }
    const perm = await Notification.requestPermission();
    render();
    if (perm === 'granted') {
      showToast('Auto-notifications enabled! Alerts will fire automatically.');
      const acct = getActiveAccount();
      if (acct) {
        acct.lastAlertSignature = '';
        runAutoExpiryEngine();
      }
      if (!$('alertsModal').classList.contains('hidden')) {
        openAlertsCenter();
      }
    } else {
      showToast('Notification permission denied in browser.');
    }
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    $('tabSignup').addEventListener('click', () => showAuthTab('signup'));
    $('tabLogin').addEventListener('click', () => showAuthTab('login'));
    $('signupTypeHome').addEventListener('click', () => setSignupType('home'));
    $('signupTypeShop').addEventListener('click', () => setSignupType('shop'));
    $('loginTypeHome').addEventListener('click', () => {
      selectedLoginUserId = null;
      setLoginType('home');
    });
    $('loginTypeShop').addEventListener('click', () => {
      selectedLoginUserId = null;
      setLoginType('shop');
    });

    $('signupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('signupError');
      const name = $('signupName').value.trim();
      const phone = normalizeWhatsapp($('signupWhatsapp').value);
      const pin = $('signupPin').value.trim();
      const remindDays = Math.max(1, Number($('signupRemindDays').value || (signupType === 'shop' ? 15 : 3)));
      const alertTime = $('signupAlertTime').value || '09:00';
      const pushEnabled = $('signupPushCheck').checked;

      if (!name) {
        errEl.textContent = 'Please enter your name or shop name.';
        errEl.classList.remove('hidden');
        return;
      }
      if (!phone) {
        errEl.textContent = 'Please enter a valid 10 to 15 digit WhatsApp number.';
        errEl.classList.remove('hidden');
        return;
      }
      if (pin.length < 4) {
        errEl.textContent = 'PIN must be at least 4 characters.';
        errEl.classList.remove('hidden');
        return;
      }
      const duplicate = store.users.find((u) => normalizeWhatsapp(u.whatsappNumber) === phone && u.type === signupType);
      if (duplicate) {
        errEl.textContent = `A ${signupType === 'shop' ? 'Shop' : 'Home'} account already exists for +${phone}. You can only have 1 Home and 1 Shop account per number.`;
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');

      if (cloudEnabled()) {
        const cloudRes = await window.ShelfGuardCloud.signup({
          type: signupType,
          accountName: name,
          whatsappNumber: phone,
          pin,
          defaultReminderDays: remindDays,
          alertTime,
          notificationsEnabled: pushEnabled,
        });
        if (!cloudRes.ok) {
          errEl.textContent =
            cloudRes.error === 'DUPLICATE_ACCOUNT'
              ? `A ${signupType === 'shop' ? 'Shop' : 'Home'} account already exists for +${phone}. Please log in instead.`
              : `Cloud signup error: ${cloudRes.error}`;
          errEl.classList.remove('hidden');
          return;
        }
        const cloudUser = normalizeUser({ ...cloudRes.user, pin });
        store.users = store.users.filter(
          (u) => !(normalizeWhatsapp(u.whatsappNumber) === phone && u.type === signupType)
        );
        store.users.push(cloudUser);
        returnUserIdBeforeSwitch = null;
        store.activeUserId = cloudUser.id;
        activeFilter = 'all';
        saveStore(false);
        $('signupForm').reset();
        setSignupType('home');
        render();
        showToast(`Welcome, ${cloudUser.accountName}! Cloud sync active.`);
        return;
      }

      const newUser = normalizeUser({
        id: crypto.randomUUID ? `usr_${crypto.randomUUID()}` : `usr_${Date.now()}`,
        type: signupType,
        accountName: name,
        whatsappNumber: phone,
        pin,
        defaultReminderDays: remindDays,
        alertTime,
        notificationsEnabled: pushEnabled,
      });

      if (pushEnabled && 'Notification' in window && Notification.permission === 'default') {
        try {
          await Notification.requestPermission();
        } catch {
          // ignore
        }
      }

      store.users.push(newUser);
      returnUserIdBeforeSwitch = null;
      store.activeUserId = newUser.id;
      activeFilter = 'all';
      saveStore();
      $('signupForm').reset();
      setSignupType('home');
      render();
      showToast(`Welcome, ${newUser.accountName}! Auto-alerts set for ${alertTime}.`);
    });

    $('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('loginError');
      const phone = normalizeWhatsapp($('loginWhatsapp').value);
      const pin = $('loginPin').value.trim();

      if (cloudEnabled()) {
        const cloudLogin = await window.ShelfGuardCloud.login({
          type: loginType,
          whatsappNumber: phone,
          pin,
        });
        if (cloudLogin.ok && cloudLogin.user) {
          errEl.classList.add('hidden');
          const syncedUser = normalizeUser({ ...cloudLogin.user, pin });
          const idx = store.users.findIndex((u) => u.id === syncedUser.id);
          if (idx !== -1) store.users[idx] = syncedUser;
          else store.users.push(syncedUser);
          selectedLoginUserId = null;
          returnUserIdBeforeSwitch = null;
          store.activeUserId = syncedUser.id;
          activeFilter = 'all';
          saveStore(false);
          $('loginForm').reset();
          render();
          runAutoExpiryEngine();
          showToast(`Welcome back, ${syncedUser.accountName}!`);
          return;
        }
      }

      let match = selectedLoginUserId
        ? store.users.find(
            (u) => u.id === selectedLoginUserId && normalizeWhatsapp(u.whatsappNumber) === phone && u.pin === pin
          )
        : null;
      if (!match) {
        match = store.users.find(
          (u) => normalizeWhatsapp(u.whatsappNumber) === phone && u.type === loginType && u.pin === pin
        );
      }

      if (!match) {
        errEl.textContent = `Invalid WhatsApp number, PIN, or account type (${loginType === 'shop' ? 'Shop' : 'Home'}).`;
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');
      selectedLoginUserId = null;
      returnUserIdBeforeSwitch = null;
      store.activeUserId = match.id;
      activeFilter = 'all';
      saveStore();
      $('loginForm').reset();
      render();
      runAutoExpiryEngine();
      showToast(`Welcome back, ${match.accountName}!`);
    });

    document.querySelectorAll('[data-toggle-pin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $(btn.dataset.togglePin);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.classList.toggle('is-shown', show);
      });
    });

    $('btnForgotLoginPin').addEventListener('click', () => {
      $('loginForgotPanel').classList.toggle('hidden');
      $('loginError').classList.add('hidden');
      if (!$('loginForgotPanel').classList.contains('hidden')) {
        $('resetAccountName').focus();
      }
    });

    $('btnCancelLoginReset').addEventListener('click', () => {
      $('loginForgotPanel').classList.add('hidden');
      $('loginError').classList.add('hidden');
    });

    $('btnApplyLoginReset').addEventListener('click', async () => {
      const errEl = $('loginError');
      const phone = normalizeWhatsapp($('loginWhatsapp').value);
      const acctName = $('resetAccountName').value.trim();
      const acctNameLower = acctName.toLowerCase();
      const newPin = $('resetNewPin').value.trim();

      if (!phone) {
        errEl.textContent = 'Enter your registered WhatsApp number first.';
        errEl.classList.remove('hidden');
        return;
      }
      if (newPin.length < 4) {
        errEl.textContent = 'New PIN must be at least 4 characters.';
        errEl.classList.remove('hidden');
        return;
      }

      if (cloudEnabled()) {
        const cloudReset = await window.ShelfGuardCloud.resetPin({
          type: loginType,
          whatsappNumber: phone,
          accountName: acctName,
          newPin,
        });
        if (!cloudReset.ok) {
          errEl.textContent = 'Account name, type, and WhatsApp number do not match.';
          errEl.classList.remove('hidden');
          return;
        }
      }

      const target = store.users.find(
        (u) =>
          normalizeWhatsapp(u.whatsappNumber) === phone &&
          u.type === loginType &&
          u.accountName.trim().toLowerCase() === acctNameLower
      );
      if (!cloudEnabled() && !target) {
        errEl.textContent = 'Account name, type, and WhatsApp number do not match.';
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');
      if (target) target.pin = newPin;
      saveStore(false);
      $('loginForgotPanel').classList.add('hidden');
      $('resetAccountName').value = '';
      $('resetNewPin').value = '';
      $('loginPin').value = '';
      $('loginPin').focus();
      showToast(`PIN updated! You can log in now.`);
    });

    function logoutActiveUser() {
      returnUserIdBeforeSwitch = null;
      store.activeUserId = null;
      saveStore();
      showAuthTab('login');
      render();
      showToast('Logged out.');
    }

    function restorePreviousAccountFromSwitch(fromPopstate = false) {
      const prevUser = returnUserIdBeforeSwitch
        ? store.users.find((u) => u.id === returnUserIdBeforeSwitch)
        : null;
      returnUserIdBeforeSwitch = null;
      if (!prevUser) return;
      store.activeUserId = prevUser.id;
      if (!fromPopstate && window.history.state?.sgSwitchAuth) {
        try {
          window.history.replaceState(null, '');
        } catch {
          // ignore
        }
      }
      render();
    }

    function openSwitchAuthScreen(tab) {
      closeModal('accountModal');
      returnUserIdBeforeSwitch = store.activeUserId;
      store.activeUserId = null;
      try {
        window.history.pushState({ sgSwitchAuth: true }, '');
      } catch {
        // ignore
      }
      showAuthTab(tab);
      render();
    }

    $('btnBackToAppFromAuth').addEventListener('click', () => restorePreviousAccountFromSwitch(false));
    window.addEventListener('popstate', () => {
      if (!getActiveAccount() && returnUserIdBeforeSwitch) {
        restorePreviousAccountFromSwitch(true);
      }
    });

    $('btnModalLoginAccount').addEventListener('click', () => openSwitchAuthScreen('login'));

    $('btnModalAddAccount').addEventListener('click', () => openSwitchAuthScreen('signup'));

    $('btnHelp').addEventListener('click', () => openModal('helpModal'));
    $('btnBell').addEventListener('click', openAlertsCenter);
    $('btnOpenAlertCenter').addEventListener('click', openAlertsCenter);
    $('btnEnableBrowserPush').addEventListener('click', requestPushPermission);
    $('btnModalAllowPush').addEventListener('click', requestPushPermission);
    $('btnBannerWhatsapp').addEventListener('click', shareAllUrgentWhatsApp);

    $('btnOpenScanner').addEventListener('click', () => openModal('scannerModal'));
    $('btnEmptyScan').addEventListener('click', () => openModal('scannerModal'));
    $('btnOpenAdd').addEventListener('click', () => openItemModal());
    $('btnEmptyAdd').addEventListener('click', () => openItemModal());
    $('btnBulkClearExpired').addEventListener('click', clearAllExpired);

    $('btnOpenExport').addEventListener('click', () => openExportModal('all'));

    function openSettingsModal() {
      const acct = getActiveAccount();
      if (!acct) return;
      $('setAccountNameLabel').textContent = isShopAccount() ? 'Shop / Business Name' : 'Home / Personal Name';
      $('setAccountName').value = acct.accountName || '';
      $('setDefaultRemind').value = acct.defaultReminderDays || (isShopAccount() ? 15 : 3);
      $('setAlertTime').value = acct.alertTime || '09:00';
      $('setWhatsapp').value = acct.whatsappNumber || '';
      openModal('settingsModal');
    }

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });

    document.querySelectorAll('.modal').forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal(modal.id);
      });
    });

    document.querySelectorAll('.tab-btn, .stat-card, .mnav-btn[data-filter]').forEach((el) => {
      el.addEventListener('click', () => {
        activeFilter = el.dataset.filter;
        activeCategoryFilter = 'all';
        currentPage = 1;
        render();
        const toolbar = $('itemsToolbar');
        if (toolbar && toolbar.scrollIntoView) {
          toolbar.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    $('mnavScan').addEventListener('click', () => openModal('scannerModal'));
    $('mnavSticker').addEventListener('click', () => {
      renderStickerGraphic();
      openModal('stickerModal');
    });
    $('mnavSettings').addEventListener('click', openSettingsModal);

    $('searchInput').addEventListener('input', (e) => {
      searchQuery = e.target.value;
      currentPage = 1;
      renderList();
    });

    $('categoryFilterSelect').addEventListener('change', (e) => {
      activeCategoryFilter = e.target.value || 'all';
      currentPage = 1;
      renderList();
    });

    $('sortSelect').addEventListener('change', (e) => {
      sortBy = e.target.value;
      currentPage = 1;
      renderList();
    });

    $('btnViewCards').addEventListener('click', () => {
      viewMode = 'cards';
      localStorage.setItem('sg_view_mode', viewMode);
      renderList();
    });

    $('btnViewCompact').addEventListener('click', () => {
      viewMode = 'compact';
      localStorage.setItem('sg_view_mode', viewMode);
      renderList();
    });

    $('pageSizeSelect').addEventListener('change', (e) => {
      pageSize = e.target.value === 'all' ? 'all' : Number(e.target.value || 12);
      currentPage = 1;
      renderList();
    });

    $('btnPagePrev').addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage--;
        renderList();
        const toolbar = $('itemsToolbar');
        if (toolbar && toolbar.scrollIntoView) toolbar.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });

    $('btnPageNext').addEventListener('click', () => {
      currentPage++;
      renderList();
      const toolbar = $('itemsToolbar');
      if (toolbar && toolbar.scrollIntoView) toolbar.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Scanner Controls
    $('btnStartCamera').addEventListener('click', startCamera);
    $('btnStopCamera').addEventListener('click', stopCamera);
    $('qrImageInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      scanUploadedImage(f);
    });
    if ($('packPhotoInput')) {
      $('packPhotoInput').addEventListener('change', (e) => {
        const f = e.target.files[0];
        e.target.value = '';
        handlePackPhotoScan(f, 'scanner');
      });
    }
    if ($('formPackPhotoInput')) {
      $('formPackPhotoInput').addEventListener('change', (e) => {
        const f = e.target.files[0];
        e.target.value = '';
        handlePackPhotoScan(f, 'form');
      });
    }
    $('btnUseCode').addEventListener('click', () => handleDecodedPayload($('manualCodeInput').value));
    // Quick Date Chips
    document.querySelectorAll('[data-days]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('fieldExpiry').value = formatDateInput(addDays(todayLocal(), Number(chip.dataset.days)));
      });
    });

    // Smart product autocomplete from previous entries (never auto-fills expiry)
    $('fieldName').addEventListener('change', () => {
      if ($('fieldId').value.trim()) return;
      const acct = getActiveAccount();
      const match = getKnownProductMap(acct).get($('fieldName').value.trim().toLowerCase());
      if (match) {
        if (match.category) $('fieldCategory').value = match.category;
        if (match.price !== '' && !$('fieldPrice').value) $('fieldPrice').value = match.price;
      }
    });

    async function handleSaveItem(keepOpenForNext = false) {
      if (!$('itemForm').reportValidity()) return;
      if (!$('fieldExpiry').value) {
        showToast('Expiry date is required.');
        $('fieldExpiry').focus();
        return;
      }
      const acct = getActiveAccount();
      const id = $('fieldId').value.trim();
      const existing = id ? acct.items.find((i) => i.id === id) : null;
      const itemData = {
        id: id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
        createdAt: existing?.createdAt || Date.now(),
        code: $('fieldCode').value.trim(),
        name: $('fieldName').value.trim(),
        category: $('fieldCategory').value,
        expiryDate: $('fieldExpiry').value,
        qty: Math.max(1, Number($('fieldQty').value || 1)),
        price: $('fieldPrice').value !== '' ? Number($('fieldPrice').value) : '',
        remindDays: Number($('fieldRemindDays').value || acct.defaultReminderDays || 3),
        batch: $('fieldBatch').value.trim(),
        rack: $('fieldRack').value.trim(),
        notes: $('fieldNotes').value.trim(),
      };

      if (itemData.code && !itemData.code.startsWith('SG|')) {
        barcodeCatalog[itemData.code] = {
          name: itemData.name,
          category: itemData.category,
          price: itemData.price || '',
        };
        localStorage.setItem(CATALOG_KEY, JSON.stringify(barcodeCatalog));
      }

      if (id) {
        const idx = acct.items.findIndex((i) => i.id === id);
        if (idx !== -1) acct.items[idx] = itemData;
      } else {
        acct.items.unshift(itemData);
      }

      await saveStore();
      render();
      runAutoExpiryEngine();

      if (keepOpenForNext && !id) {
        refreshNameHistoryDatalist(acct);
        $('fieldId').value = '';
        $('fieldCode').value = '';
        $('fieldName').value = '';
        $('fieldExpiry').value = '';
        $('fieldQty').value = 1;
        $('fieldPrice').value = '';
        $('fieldBatch').value = '';
        $('fieldRack').value = '';
        $('fieldNotes').value = '';
        $('expiryScanHint').classList.add('hidden');
        $('fieldName').focus();
        showToast(`"${itemData.name}" saved! Add next item.`);
      } else {
        closeModal('itemModal');
        showToast(`"${itemData.name}" saved to ${acct.accountName}!`);
      }
    }

    // Save Item Form
    $('itemForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await handleSaveItem(false);
    });
    $('btnSaveAndNext').addEventListener('click', () => handleSaveItem(true));

    // Sticker Inputs
    ['stkName', 'stkCategory', 'stkDays', 'stkPrice'].forEach((id) => {
      const ev = id === 'stkCategory' ? 'change' : 'input';
      $(id).addEventListener(ev, renderStickerGraphic);
    });
    $('btnCopyStickerCode').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('stkPayloadText').textContent);
        showToast('QR payload copied!');
      } catch {
        showToast('Copy failed — please select and copy the payload text manually.');
      }
    });
    $('btnDownloadStickerPng').addEventListener('click', downloadStickerPng);
    $('btnPrintSticker').addEventListener('click', () => window.print());

    // Settings
    $('settingsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const phone = normalizeWhatsapp($('setWhatsapp').value);
      if (!phone) {
        showToast('Please enter a valid 10 to 15 digit WhatsApp number.');
        $('setWhatsapp').focus();
        return;
      }
      const acct = getActiveAccount();
      const duplicate = store.users.find(
        (u) => u.id !== acct.id && normalizeWhatsapp(u.whatsappNumber) === phone && u.type === acct.type
      );
      if (duplicate) {
        showToast(`Another ${acct.type === 'shop' ? 'Shop' : 'Home'} account already uses +${phone}.`);
        $('setWhatsapp').focus();
        return;
      }
      acct.accountName = $('setAccountName').value.trim() || (isShopAccount() ? 'Shop Account' : 'Home Account');
      acct.defaultReminderDays = Math.max(1, Number($('setDefaultRemind').value || (isShopAccount() ? 15 : 3)));
      acct.alertTime = $('setAlertTime').value || '09:00';
      acct.whatsappNumber = phone;
      saveStore();
      closeModal('settingsModal');
      render();
      showToast(`${acct.accountName} settings saved!`);
    });

    document.querySelectorAll('#exportStatusGroup input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', updateExportPreview);
    });

    $('btnExpSelectAll').addEventListener('click', () => {
      const activeSet = new Set(['expired', 'soon', 'safe']);
      document.querySelectorAll('#exportStatusGroup input[type="checkbox"]').forEach((cb) => {
        cb.checked = activeSet.has(cb.value);
      });
      updateExportPreview();
    });

    $('btnExpSelectUrgent').addEventListener('click', () => {
      const urgentSet = new Set(['expired', 'soon']);
      document.querySelectorAll('#exportStatusGroup input[type="checkbox"]').forEach((cb) => {
        cb.checked = urgentSet.has(cb.value);
      });
      updateExportPreview();
    });

    $('btnExpClearDates').addEventListener('click', () => {
      $('exportDateFrom').value = '';
      $('exportDateTo').value = '';
      document.querySelectorAll('[data-exp-range]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.expRange === 'all');
      });
      updateExportPreview();
    });

    document.querySelectorAll('[data-exp-range]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const mode = chip.dataset.expRange;
        const today = todayLocal();
        const todayStr = formatDateInput(today);
        if (mode === 'all') {
          $('exportDateFrom').value = '';
          $('exportDateTo').value = '';
        } else if (mode === 'expired') {
          $('exportDateFrom').value = '';
          $('exportDateTo').value = todayStr;
        } else {
          const days = Number(mode);
          $('exportDateFrom').value = todayStr;
          $('exportDateTo').value = formatDateInput(addDays(today, days));
        }
        document.querySelectorAll('[data-exp-range]').forEach((btn) => {
          btn.classList.toggle('active', btn === chip);
        });
        updateExportPreview();
      });
    });

    ['exportDateFrom', 'exportDateTo'].forEach((id) => {
      $(id).addEventListener('change', () => {
        document.querySelectorAll('[data-exp-range]').forEach((btn) => btn.classList.remove('active'));
        updateExportPreview();
      });
    });

    $('btnShareExcel').addEventListener('click', downloadFilteredExcelLocal);

    $('btnShareExcelWhatsapp').addEventListener('click', shareExcelOnWhatsapp);

    $('btnExportCsv').addEventListener('click', exportCsv);

    $('btnOpenDrawer').addEventListener('click', openDrawer);
    $('btnCloseDrawer').addEventListener('click', closeDrawer);
    $('drawerBackdrop').addEventListener('click', closeDrawer);

    document.querySelectorAll('[data-drawer-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.drawerAction;
        closeDrawer();
        if (action === 'items') {
          activeFilter = 'all';
          activeCategoryFilter = 'all';
          currentPage = 1;
          render();
        } else if (action === 'import') {
          openImportModal();
        } else if (action === 'clearance') {
          openClearanceModal();
        } else if (action === 'analytics') {
          openAnalyticsModal();
        } else if (action === 'export') {
          openExportModal('all');
        } else if (action === 'sticker') {
          renderStickerGraphic();
          openModal('stickerModal');
        } else if (action === 'switch') {
          openAccountSwitcherModal();
        } else if (action === 'pro') {
          openProUpgradeModal();
        } else if (action === 'settings') {
          openSettingsModal();
        } else if (action === 'rate') {
          openRateAppModal();
        } else if (action === 'share-app') {
          shareAppWithFriends();
        } else if (action === 'help') {
          openModal('helpModal');
        }
      });
    });

    $('btnDrawerLogout').addEventListener('click', () => {
      closeDrawer();
      logoutActiveUser();
    });

    $('btnDownloadImportTemplate').addEventListener('click', downloadImportTemplateCsv);
    $('importItemsFile').addEventListener('change', (e) => {
      const f = e.target.files[0];
      handleImportFileSelect(f);
    });
    $('btnConfirmImportItems').addEventListener('click', async () => {
      const acct = getActiveAccount();
      if (!acct || pendingImportedItems.length === 0) return;
      acct.items = [...pendingImportedItems, ...acct.items];
      const importedCount = pendingImportedItems.length;
      pendingImportedItems = [];
      await saveStore();
      closeModal('importItemsModal');
      activeFilter = 'all';
      activeCategoryFilter = 'all';
      currentPage = 1;
      render();
      runAutoExpiryEngine();
      showToast(`Imported ${importedCount} item(s) into ${acct.accountName}!`);
    });

    document.querySelectorAll('#ratingStarsGroup .star-btn').forEach((btn) => {
      btn.addEventListener('click', () => setSelectedStars(Number(btn.dataset.star)));
    });
    $('btnTestWhatsappAlert').addEventListener('click', sendTestWhatsappFromModal);
    $('btnAdUpgrade').addEventListener('click', openProUpgradeModal);
    document.querySelectorAll('[data-pro-plan]').forEach((btn) => {
      btn.addEventListener('click', () => updateProPlanSelection(btn.dataset.proPlan));
    });
    $('btnPayGoPro').addEventListener('click', handleProCheckout);

    $('btnSubmitAppRating').addEventListener('click', async () => {
      const feedback = $('rateFeedbackInput').value.trim();
      const acct = getActiveAccount();
      localStorage.setItem('sg_user_rating', String(selectedAppRating));
      localStorage.setItem('sg_user_feedback', feedback);

      try {
        const localList = JSON.parse(localStorage.getItem('sg_local_ratings') || '[]');
        localList.unshift({
          accountName: acct?.accountName || 'User',
          accountType: acct?.type || 'home',
          stars: selectedAppRating,
          feedback,
          createdAt: new Date().toISOString(),
        });
        localStorage.setItem('sg_local_ratings', JSON.stringify(localList.slice(0, 50)));
      } catch {
        // ignore local log error
      }

      if (cloudEnabled() && window.ShelfGuardCloud?.submitRating) {
        window.ShelfGuardCloud
          .submitRating({
            accountId: acct?.id || '',
            accountName: acct?.accountName || 'User',
            accountType: acct?.type || 'home',
            stars: selectedAppRating,
            feedback,
          })
          .catch(() => {});
      }

      closeModal('rateAppModal');
      showToast(`Thank you for rating ShelfGuard ${selectedAppRating}/5 stars!`);
    });

    $('btnDeleteAccount').addEventListener('click', () => {
      const acct = getActiveAccount();
      if (acct) deleteAccountById(acct.id);
    });

    $('btnForgotDeletePin').addEventListener('click', () => {
      showDeleteForgotMode(true);
      $('deleteRecoveryWhatsapp').focus();
    });

    $('btnBackToDeletePin').addEventListener('click', () => {
      showDeleteForgotMode(false);
      $('deleteAccountPin').focus();
    });

    $('btnVerifyDeleteWhatsapp').addEventListener('click', () => {
      const target = store.users.find((u) => u.id === pendingDeleteUserId);
      if (!target) {
        closeModal('deleteAccountModal');
        return;
      }
      const enteredPhone = normalizeWhatsapp($('deleteRecoveryWhatsapp').value);
      const errEl = $('deleteRecoveryError');
      if (!enteredPhone || enteredPhone !== normalizeWhatsapp(target.whatsappNumber)) {
        errEl.textContent = 'WhatsApp number does not match this account.';
        errEl.classList.remove('hidden');
        $('deleteRecoveryWhatsapp').focus();
        return;
      }
      errEl.classList.add('hidden');
      executeDeleteAccount(target, { whatsappNumber: enteredPhone });
    });

    $('deleteAccountForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const target = store.users.find((u) => u.id === pendingDeleteUserId);
      if (!target) {
        closeModal('deleteAccountModal');
        return;
      }
      const enteredPin = $('deleteAccountPin').value.trim();
      const errEl = $('deleteAccountError');
      if (!enteredPin || enteredPin !== target.pin) {
        errEl.textContent = 'Incorrect PIN. Use "Forgot PIN?" below if you do not remember it.';
        errEl.classList.remove('hidden');
        $('deleteAccountPin').focus();
        return;
      }
      errEl.classList.add('hidden');
      executeDeleteAccount(target, { pin: enteredPin });
    });

    $('btnClearAccount').addEventListener('click', () => {
      const acct = getActiveAccount();
      if (!confirm(`Clear all items and history in ${acct.accountName}?`)) return;
      acct.items = [];
      acct.history = [];
      saveStore();
      closeModal('settingsModal');
      render();
      showToast(`${acct.accountName} cleared.`);
    });

    $('toastUndo').addEventListener('click', () => {
      if (lastUndoAction) {
        lastUndoAction();
        lastUndoAction = null;
        $('toast').classList.add('hidden');
      }
    });

    // Theme & Hindi Language Toggles
    $('btnThemeToggle').addEventListener('click', () => applyTheme(currentTheme === 'dark' ? 'light' : 'dark'));
    $('btnDrawerTheme').addEventListener('click', () => {
      closeDrawer();
      applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
    });
    $('btnLangToggle').addEventListener('click', () => applyLanguage(currentLang === 'hi' ? 'en' : 'hi'));
    $('btnDrawerLang').addEventListener('click', () => {
      closeDrawer();
      applyLanguage(currentLang === 'hi' ? 'en' : 'hi');
    });

    // Weekly Calendar & Analytics
    $('btnClearCalendarFilter').addEventListener('click', () => {
      selectedCalendarDate = '';
      currentPage = 1;
      render();
    });
    $('btnCalendarClearFilter').addEventListener('click', () => {
      selectedCalendarDate = '';
      currentPage = 1;
      closeModal('analyticsModal');
      render();
    });
    $('btnOpenAnalytics').addEventListener('click', openAnalyticsModal);

    // Clearance Deal Studio
    $('btnBannerClearance').addEventListener('click', () => openClearanceModal());
    document.querySelectorAll('#clearanceDiscountPills [data-discount]').forEach((chip) => {
      chip.addEventListener('click', () => {
        setClearanceDiscount(Number(chip.dataset.discount));
      });
    });
    $('clearanceCustomPct').addEventListener('input', () => {
      setClearanceDiscount(Number($('clearanceCustomPct').value || 20), false);
    });
    $('btnCopyClearance').addEventListener('click', async () => {
      const txt = $('clearanceMessageInput').value.trim();
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
        showToast(currentLang === 'hi' ? 'ऑफ़र मैसेज कॉपी हो गया!' : 'Clearance offer copied!');
      } catch {
        $('clearanceMessageInput').select();
        showToast('Select & copy the text above.');
      }
    });
    $('btnShareClearanceWa').addEventListener('click', () => {
      const txt = $('clearanceMessageInput').value.trim();
      if (!txt) return;
      closeModal('clearanceModal');
      window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, '_blank', 'noopener');
    });

    // Voice Search & Voice Item Entry
    $('btnVoiceSearch').addEventListener('click', () => {
      startVoiceInput({
        buttonEl: $('btnVoiceSearch'),
        fallbackInputEl: $('searchInput'),
        onResult: (transcript) => {
          const parsed = parseVoiceItemSpeech(transcript);
          const term = parsed.name || transcript.trim();
          $('searchInput').value = term;
          searchQuery = term;
          currentPage = 1;
          renderList();
          showToast(currentLang === 'hi' ? `खोजा: "${term}"` : `Searching: "${term}"`);
        },
      });
    });

    $('btnVoiceFillItem').addEventListener('click', () => {
      startVoiceInput({
        buttonEl: $('btnVoiceFillItem'),
        statusEl: $('voiceFillStatus'),
        fallbackInputEl: $('fieldName'),
        onResult: (transcript) => {
          const parsed = parseVoiceItemSpeech(transcript);
          if (parsed.name) $('fieldName').value = parsed.name;
          if (parsed.expiryDate) $('fieldExpiry').value = parsed.expiryDate;
          if (parsed.price !== '') $('fieldPrice').value = parsed.price;
          if (parsed.qty !== '') $('fieldQty').value = parsed.qty;
          const parts = [];
          if (parsed.name) parts.push(parsed.name);
          if (parsed.expiryDate) parts.push(`Exp ${parsed.expiryDate}`);
          if (parsed.price !== '') parts.push(`₹${parsed.price}`);
          $('voiceFillStatus').textContent = `Heard: "${transcript}"${parts.length ? ` → ${parts.join(' • ')}` : ''}`;
          showToast(parts.length ? `Voice filled: ${parts.join(', ')}` : `Heard: "${transcript}"`);
        },
      });
    });
  }

  // ---------- Dark Mode, Language Switch (EN/HI), Voice, Clearance & Analytics ----------
  const I18N_UI = {
    en: {
      drawer_items: 'All Items',
      drawer_clearance: 'Clearance Deals (Share)',
      drawer_analytics: 'Savings & Calendar',
      drawer_sticker: 'Create QR Sticker',
      drawer_import: 'Import Items (Excel / CSV)',
      drawer_export: 'Export / Share Excel',
      drawer_switch: 'Switch Account',
      drawer_pro: 'Go Ad-Free (Pro)',
      drawer_settings: 'Account Settings',
      drawer_rate: 'Rate App',
      drawer_share: 'Share App',
      drawer_help: 'How It Works',
      stat_soon: 'Expiring Soon',
      stat_expired: 'Expired',
      stat_safe: 'Fresh / Safe',
      stat_saved: 'Used / Saved',
      btn_scan: '📷 Scan QR / Barcode',
      btn_add: '➕ Add Item',
      btn_export: '📊 Export / Share Excel',
      btn_clearance: '🏷️ Clearance Deals',
      btn_analytics: '📅 Savings & Calendar',
      btn_voice_item: '🎤 Speak Item & Expiry',
      tab_all: 'All',
      tab_soon: 'Expiring Soon',
      tab_expired: 'Expired',
      tab_safe: 'Safe',
      tab_history: 'History',
      search_ph: 'Search by item name, barcode, category, or batch...',
      mnav_items: 'Items',
      mnav_soon: 'Expiring',
      mnav_stickers: 'Stickers',
      mnav_settings: 'Settings',
      tab_signup: 'Create Account',
      tab_login: 'Log In',
    },
    hi: {
      drawer_items: 'सभी आइटम',
      drawer_clearance: 'सेल ऑफ़र (WhatsApp शेयर)',
      drawer_analytics: 'मासिक बचत और कैलेंडर',
      drawer_sticker: 'QR स्टिकर बनाएं',
      drawer_import: 'एक्सेल / CSV इम्पोर्ट',
      drawer_export: 'एक्सेल रिपोर्ट / शेयर',
      drawer_switch: 'अकाउंट बदलें',
      drawer_pro: 'विज्ञापन हटाएं (Pro)',
      drawer_settings: 'अकाउंट सेटिंग्स',
      drawer_rate: 'ऐप को रेट करें',
      drawer_share: 'ऐप शेयर करें',
      drawer_help: 'ऐप कैसे चलाएं',
      stat_soon: 'जल्द एक्सपायर',
      stat_expired: 'एक्सपायर हो चुके',
      stat_safe: 'ताज़ा / सुरक्षित',
      stat_saved: 'बचत / इस्तेमाल',
      btn_scan: '📷 QR / बारकोड स्कैन',
      btn_add: '➕ नया आइटम',
      btn_export: '📊 एक्सेल शेयर करें',
      btn_clearance: '🏷️ सेल ऑफ़र',
      btn_analytics: '📅 बचत और कैलेंडर',
      btn_voice_item: '🎤 बोलकर नाम और एक्सपायरी डालें',
      tab_all: 'सभी',
      tab_soon: 'जल्द एक्सपायर',
      tab_expired: 'एक्सपायर',
      tab_safe: 'सुरक्षित',
      tab_history: 'हिस्ट्री',
      search_ph: 'आइटम का नाम, बारकोड, कैटेगरी या बैच खोजें...',
      mnav_items: 'आइटम',
      mnav_soon: 'एक्सपायरिंग',
      mnav_stickers: 'स्टिकर',
      mnav_settings: 'सेटिंग्स',
      tab_signup: 'नया अकाउंट',
      tab_login: 'लॉग इन',
    },
  };

  function applyTheme(theme) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    localStorage.setItem('shelfguard_theme_v1', currentTheme);
    document.documentElement.classList.toggle('theme-dark', currentTheme === 'dark');
    const isDark = currentTheme === 'dark';
    if ($('btnThemeToggle')) $('btnThemeToggle').textContent = isDark ? '☀️' : '🌙';
    if ($('drawerThemeIcon')) $('drawerThemeIcon').textContent = isDark ? '☀️' : '🌙';
    if ($('drawerThemeLabel')) {
      $('drawerThemeLabel').textContent =
        currentLang === 'hi' ? (isDark ? 'लाइट मोड' : 'डार्क मोड') : isDark ? 'Light Mode' : 'Dark Mode';
    }
  }

  function applyLanguage(lang) {
    currentLang = lang === 'hi' ? 'hi' : 'en';
    localStorage.setItem('shelfguard_lang_v1', currentLang);
    const dict = I18N_UI[currentLang] || I18N_UI.en;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.dataset.i18n;
      if (dict[k]) el.textContent = dict[k];
    });
    const setText = (id, key) => { if ($(id) && dict[key]) $(id).textContent = dict[key]; };
    const setSel = (sel, key) => {
      const el = document.querySelector(sel);
      if (el && dict[key]) el.textContent = dict[key];
    };
    setSel('.stat-soon .stat-label', 'stat_soon');
    setSel('.stat-expired .stat-label', 'stat_expired');
    setSel('.stat-safe .stat-label', 'stat_safe');
    setSel('.stat-saved .stat-label', 'stat_saved');
    setSel('.tab-btn[data-filter="all"]', 'tab_all');
    setSel('.tab-btn[data-filter="soon"]', 'tab_soon');
    setSel('.tab-btn[data-filter="expired"]', 'tab_expired');
    setSel('.tab-btn[data-filter="safe"]', 'tab_safe');
    setSel('.tab-btn[data-filter="history"]', 'tab_history');
    setSel('#mnavAll span:last-child', 'mnav_items');
    setSel('#mnavSoon span:last-child', 'mnav_soon');
    setSel('#mnavSticker span:last-child', 'mnav_stickers');
    setSel('#mnavSettings span:last-child', 'mnav_settings');
    setText('btnOpenScanner', 'btn_scan');
    setText('btnOpenAdd', 'btn_add');
    setText('btnOpenExport', 'btn_export');
    setText('btnBannerClearance', 'btn_clearance');
    setText('btnOpenAnalytics', 'btn_analytics');
    setText('btnVoiceFillItem', 'btn_voice_item');
    setText('tabSignup', 'tab_signup');
    setText('tabLogin', 'tab_login');
    if ($('searchInput')) $('searchInput').placeholder = dict.search_ph;
    if ($('langToggleLabel')) $('langToggleLabel').textContent = currentLang === 'hi' ? 'हिं' : 'EN';
    if ($('drawerLangLabel')) {
      $('drawerLangLabel').textContent = currentLang === 'hi' ? 'भाषा: हिंदी (Switch to English)' : 'Language: English / हिंदी';
    }
    applyTheme(currentTheme);
    render();
  }

  function parseVoiceItemSpeech(transcript, refDate = todayLocal()) {
    const raw = String(transcript || '').trim();
    const out = { name: '', expiryDate: '', price: '', qty: '' };
    if (!raw) return out;

    const hindiMonthMap = {
      जनवरी: 'january', फरवरी: 'february', मार्च: 'march', अप्रैल: 'april', मई: 'may', जून: 'june',
      जुलाई: 'july', अगस्त: 'august', सितंबर: 'september', अक्टूबर: 'october', नवंबर: 'november', दिसंबर: 'december',
      din: 'days', दिन: 'days', mahina: 'months', mahine: 'months', महीना: 'months', महीने: 'months',
      saal: 'years', साल: 'years', kal: 'tomorrow', कल: 'tomorrow', aaj: 'today', आज: 'today',
      rupaye: 'rupees', रुपया: 'rupees', रुपये: 'rupees', rupaye_: 'rupees',
    };

    let work = raw;
    for (const [hiWord, enWord] of Object.entries(hindiMonthMap)) {
      work = work.replace(new RegExp(`(^|\\s)${hiWord}(?=\\s|$)`, 'gi'), `$1${enWord}`);
    }

    const MONTHS = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
      may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
      sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
    };

    const refYear = refDate.getFullYear();
    const refIso = formatDateInput(refDate);

    // 1. Price e.g. "60 rupees", "rs 60", "₹45"
    const priceMatch = work.match(/(?:₹|rs\.?|rupees?)\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(?:rupees?|rs\.?|₹)/i);
    if (priceMatch) {
      const n = Number(priceMatch[1] || priceMatch[2]);
      if (Number.isFinite(n) && n > 0 && n < 100000) out.price = n;
      work = work.replace(priceMatch[0], ' ');
    }

    // 2. Qty e.g. "2 packs", "3 pieces"
    const qtyMatch = work.match(/\b(\d{1,3})\s*(?:packs?|packets?|pieces?|pcs?|bottles?|units?|boxes?|strips?)\b/i);
    if (qtyMatch) {
      const q = Number(qtyMatch[1]);
      if (q > 0) out.qty = q;
      work = work.replace(qtyMatch[0], ' ');
    }

    // 3. Relative expiry ("tomorrow", "today", "5 days", "6 months", "1 year", "next month")
    if (/\btomorrow\b/i.test(work)) {
      out.expiryDate = formatDateInput(addDays(refDate, 1));
      work = work.replace(/\btomorrow\b/i, ' ');
    } else if (/\btoday\b/i.test(work)) {
      out.expiryDate = refIso;
      work = work.replace(/\btoday\b/i, ' ');
    } else if (/\bnext\s+month\b/i.test(work)) {
      out.expiryDate = addMonthsToIsoDate(refIso, 1);
      work = work.replace(/\bnext\s+month\b/i, ' ');
    } else {
      const relDur = work.match(/\b(\d{1,3})\s*(days?|months?|years?)\b/i);
      if (relDur) {
        const n = Number(relDur[1]);
        const u = relDur[2].toLowerCase();
        if (u.startsWith('d')) out.expiryDate = formatDateInput(addDays(refDate, n));
        else if (u.startsWith('m')) out.expiryDate = addMonthsToIsoDate(refIso, n);
        else if (u.startsWith('y')) out.expiryDate = addMonthsToIsoDate(refIso, n * 12);
        work = work.replace(relDur[0], ' ');
      }
    }

    // 4. Explicit numeric or spoken Month Date ("25 December", "December 25 2027", "12/04/2027")
    if (!out.expiryDate) {
      const numDate = work.match(/\b(\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}|\d{4}[-\/]\d{1,2}[-\/]\d{1,2})\b/);
      if (numDate) {
        out.expiryDate = normalizeOcrDateCandidate(numDate[1]);
        work = work.replace(numDate[0], ' ');
      }
    }
    if (!out.expiryDate) {
      const dMonY = work.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})(?:\s+(\d{2,4}))?\b/i);
      if (dMonY && MONTHS[dMonY[2].toLowerCase()]) {
        const mo = MONTHS[dMonY[2].toLowerCase()];
        const day = Number(dMonY[1]);
        let yr = dMonY[3] ? (dMonY[3].length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3])) : refYear;
        let candidate = makeIsoDate(yr, mo, day);
        if (candidate && !dMonY[3] && candidate < refIso) {
          candidate = makeIsoDate(yr + 1, mo, day);
        }
        out.expiryDate = candidate;
        work = work.replace(dMonY[0], ' ');
      }
    }
    if (!out.expiryDate) {
      const monDY = work.match(/\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{2,4}))?\b/i);
      if (monDY && MONTHS[monDY[1].toLowerCase()]) {
        const mo = MONTHS[monDY[1].toLowerCase()];
        const day = Number(monDY[2]);
        let yr = monDY[3] ? (monDY[3].length === 2 ? 2000 + Number(monDY[3]) : Number(monDY[3])) : refYear;
        let candidate = makeIsoDate(yr, mo, day);
        if (candidate && !monDY[3] && candidate < refIso) {
          candidate = makeIsoDate(yr + 1, mo, day);
        }
        out.expiryDate = candidate;
        work = work.replace(monDY[0], ' ');
      }
    }

    out.name = work
      .replace(/\b(?:expiry|expires?|exp|date|on|ko|hai|pack)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return out;
  }

  async function startVoiceInput({ onResult, buttonEl, statusEl, fallbackInputEl }) {
    // 1. Trigger native browser / WebView Microphone permission dialog upfront if available
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
      } catch (permErr) {
        const isDenied = permErr?.name === 'NotAllowedError' || permErr?.name === 'PermissionDeniedError';
        const msg = isDenied
          ? (currentLang === 'hi'
              ? 'माइक अनुमति बंद है — ब्राउज़र या फोन App Settings में Microphone Allow करें।'
              : 'Microphone blocked — allow Microphone permission in browser/app settings.')
          : (currentLang === 'hi'
              ? 'माइक चालू नहीं हो पा रहा — फोन कीबोर्ड के 🎤 बटन से बोलकर लिखें।'
              : 'Microphone unavailable — tap the 🎤 mic key on your phone keyboard.');
        if (statusEl) statusEl.textContent = msg;
        if (fallbackInputEl) fallbackInputEl.focus();
        showToast(msg);
        return;
      }
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      const msg =
        currentLang === 'hi'
          ? 'इस ऐप/ब्राउज़र में सीधा Voice उपलब्ध नहीं — नीचे बॉक्स में फोन कीबोर्ड का 🎤 बटन दबाकर बोलें।'
          : 'Direct speech engine unavailable here — tap the 🎤 mic key on your phone keyboard inside the box!';
      if (statusEl) statusEl.textContent = msg;
      if (fallbackInputEl) fallbackInputEl.focus();
      showToast(msg);
      return;
    }

    try {
      const rec = new SR();
      rec.lang = currentLang === 'hi' ? 'hi-IN' : 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      if (buttonEl) buttonEl.classList.add('is-listening');
      if (statusEl) statusEl.textContent = currentLang === 'hi' ? '🔴 सुन रहा हूँ... बोलिए' : '🔴 Listening... speak item & date';

      rec.onresult = (evt) => {
        const text = evt?.results?.[0]?.[0]?.transcript || '';
        if (text && onResult) onResult(text);
      };
      rec.onerror = (err) => {
        let msg;
        if (err?.error === 'not-allowed' || err?.error === 'service-not-allowed') {
          msg =
            currentLang === 'hi'
              ? 'वॉइस सेवा अनुमति नहीं मिली — फोन कीबोर्ड के 🎤 बटन से बोलकर लिखें।'
              : 'Speech permission/service blocked — allow Mic or use your keyboard 🎤 button.';
          if (fallbackInputEl) fallbackInputEl.focus();
        } else if (err?.error === 'no-speech') {
          msg = currentLang === 'hi' ? 'आवाज़ सुनाई नहीं दी — माइक के पास बोलें।' : 'No speech heard — please speak closer to the mic.';
        } else {
          msg = currentLang === 'hi' ? 'आवाज़ साफ नहीं आई — दोबारा कोशिश करें।' : 'Could not recognize speech — try again or use keyboard 🎤.';
        }
        if (statusEl) statusEl.textContent = msg;
        showToast(msg);
      };
      rec.onend = () => {
        if (buttonEl) buttonEl.classList.remove('is-listening');
      };
      rec.start();
    } catch {
      if (buttonEl) buttonEl.classList.remove('is-listening');
      if (fallbackInputEl) fallbackInputEl.focus();
      showToast('Voice input unavailable — tap the 🎤 mic key on your phone keyboard.');
    }
  }

  // ---------- Monthly Savings/Wastage & 7-Day Expiry Calendar ----------
  function computeMonthlyAnalytics(acct, refDate = todayLocal()) {
    const monthPrefix = formatDateInput(refDate).slice(0, 7);
    let savedValue = 0;
    let savedCount = 0;
    let wastedValue = 0;
    let wastedCount = 0;

    for (const h of acct?.history || []) {
      const val = Number(h.price || 0) * Number(h.qty || 1);
      const inMonth = String(h.closedAt || '').slice(0, 7) === monthPrefix;
      if (!inMonth) continue;
      if (h.outcome === 'used') {
        savedValue += val;
        savedCount++;
      } else if (h.outcome === 'removed') {
        wastedValue += val;
        wastedCount++;
      }
    }

    let activeExpiredVal = 0;
    const catTotals = new Map();
    const dateCounts = new Map();

    for (const item of acct?.items || []) {
      const st = getItemStatus(item);
      const val = Number(item.price || 0) * Number(item.qty || 1);
      if (st.key === 'expired') activeExpiredVal += val;
      const cat = item.category || 'Other';
      catTotals.set(cat, (catTotals.get(cat) || 0) + val);
      if (item.expiryDate) {
        const prev = dateCounts.get(item.expiryDate) || { count: 0, hasExpired: false };
        prev.count++;
        if (st.key === 'expired') prev.hasExpired = true;
        dateCounts.set(item.expiryDate, prev);
      }
    }

    const totalLost = Math.round(wastedValue + activeExpiredVal);
    const totalSaved = Math.round(savedValue);
    const denom = totalSaved + totalLost;
    const saveRate = denom > 0 ? Math.round((totalSaved / denom) * 100) : 100;

    return {
      monthPrefix,
      savedValue: totalSaved,
      savedCount,
      wastedValue: totalLost,
      wastedCount,
      saveRate,
      catTotals,
      dateCounts,
    };
  }

  function renderWeeklyCalendarAndSummary(acct) {
    const stats = computeMonthlyAnalytics(acct);
    if ($('monthSavedPill')) {
      $('monthSavedPill').textContent = currentLang === 'hi' ? `💰 बचत: ₹${stats.savedValue}` : `💰 Saved: ₹${stats.savedValue}`;
    }
    if ($('monthWastedPill')) {
      $('monthWastedPill').textContent = currentLang === 'hi' ? `📉 नुकसान/एक्सपायर: ₹${stats.wastedValue}` : `📉 Expired/Lost: ₹${stats.wastedValue}`;
    }
    if ($('btnClearCalendarFilter')) {
      $('btnClearCalendarFilter').classList.toggle('hidden', !selectedCalendarDate);
      $('btnClearCalendarFilter').textContent =
        currentLang === 'hi' ? '✕ सभी तारीखें दिखाएं' : '✕ Clear Date Filter';
    }
    if ($('weeklyCalendarSubtitle')) {
      $('weeklyCalendarSubtitle').textContent = selectedCalendarDate
        ? (currentLang === 'hi'
            ? `📅 चुनी हुई तारीख: ${formatReadableDate(selectedCalendarDate)} (सिर्फ इसी दिन के आइटम दिख रहे हैं)`
            : `📅 Filtered to ${formatReadableDate(selectedCalendarDate)} — tap "Clear Date Filter" to show all`)
        : (currentLang === 'hi'
            ? '📅 अगले 7 दिन की एक्सपायरी — उस दिन के आइटम देखने के लिए तारीख पर टैप करें'
            : '📅 Next 7 Days Expiry — Tap any day below to filter items expiring on that date');
    }

    const grid = $('weeklyCalendarGrid');
    if (!grid) return;
    grid.innerHTML = '';
    const base = todayLocal();
    for (let i = 0; i < 7; i++) {
      const dt = addDays(base, i);
      const iso = formatDateInput(dt);
      const cnt = stats.dateCounts.get(iso)?.count || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cal-day-pill${cnt > 0 ? ' has-expiring' : ' is-zero'}${selectedCalendarDate === iso ? ' active-day' : ''}`;
      const dayLabel =
        i === 0
          ? (currentLang === 'hi' ? 'आज' : 'Today')
          : dt.toLocaleDateString(currentLang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short' });
      const countLabel =
        cnt > 0
          ? (currentLang === 'hi' ? `${cnt} आइटम` : `${cnt}`)
          : '0';
      btn.innerHTML = `
        <span class="cal-day-name">${escapeHtml(dayLabel)}</span>
        <strong class="cal-day-num">${dt.getDate()}</strong>
        <span class="cal-day-badge">${escapeHtml(countLabel)}</span>
      `;
      btn.addEventListener('click', () => {
        selectedCalendarDate = selectedCalendarDate === iso ? '' : iso;
        if (selectedCalendarDate && activeFilter === 'history') activeFilter = 'all';
        currentPage = 1;
        render();
      });
      grid.appendChild(btn);
    }
  }

  function openAnalyticsModal() {
    const acct = getActiveAccount();
    if (!acct) return;
    const stats = computeMonthlyAnalytics(acct);
    $('analyticsSavedVal').textContent = `₹${stats.savedValue}`;
    $('analyticsWastedVal').textContent = `₹${stats.wastedValue}`;
    $('analyticsSaveRate').textContent = `${stats.saveRate}%`;

    const maxBar = Math.max(1, stats.savedValue, stats.wastedValue);
    const savedPct = Math.round((stats.savedValue / maxBar) * 100);
    const wastePct = Math.round((stats.wastedValue / maxBar) * 100);
    $('analyticsBarChart').innerHTML = `
      <div class="bar-row">
        <span>💰 ${currentLang === 'hi' ? 'बचाया गया' : 'Saved'}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${savedPct}%;background:var(--ok);"></div></div>
        <strong style="text-align:right;">₹${stats.savedValue}</strong>
      </div>
      <div class="bar-row" style="margin-bottom:0;">
        <span>🚨 ${currentLang === 'hi' ? 'एक्सपायर / नुकसान' : 'Lost / Expired'}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${wastePct}%;background:var(--danger);"></div></div>
        <strong style="text-align:right;">₹${stats.wastedValue}</strong>
      </div>
    `;

    const catEntries = Array.from(stats.catTotals.entries()).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const catMax = Math.max(1, catEntries[0]?.[1] || 1);
    $('analyticsCategoryBars').innerHTML =
      catEntries.length === 0
        ? '<p class="muted-note" style="margin:0;">Add unit prices to active items to view category stock value breakdown.</p>'
        : catEntries
            .map(([cat, val]) => {
              const pct = Math.max(8, Math.round((val / catMax) * 100));
              return `
                <div class="bar-row">
                  <span>${escapeHtml(cat)}</span>
                  <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:var(--primary);"></div></div>
                  <strong style="text-align:right;">₹${Math.round(val)}</strong>
                </div>`;
            })
            .join('');

    const now = todayLocal();
    const yr = now.getFullYear();
    const mo = now.getMonth();
    const daysInMonth = new Date(yr, mo + 1, 0).getDate();
    $('analyticsCalendarTitle').textContent = now.toLocaleDateString(currentLang === 'hi' ? 'hi-IN' : 'en-IN', {
      month: 'long',
      year: 'numeric',
    });
    $('btnCalendarClearFilter').classList.toggle('hidden', !selectedCalendarDate);
    if ($('analyticsCalendarHelp')) {
      $('analyticsCalendarHelp').textContent =
        currentLang === 'hi'
          ? '🟡 जल्द एक्सपायर • 🔴 एक्सपायर • तारीख पर टैप करके उस दिन के आइटम देखें'
          : '🟡 Expiring • 🔴 Expired • Numbers show item count. Tap any date to filter.';
    }

    const calGrid = $('analyticsCalendarGrid');
    calGrid.innerHTML = '';
    const firstWeekday = new Date(yr, mo, 1).getDay();
    for (let pad = 0; pad < firstWeekday; pad++) {
      const emptyCell = document.createElement('span');
      emptyCell.className = 'month-cal-empty';
      calGrid.appendChild(emptyCell);
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${yr}-${String(mo + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const info = stats.dateCounts.get(iso);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = `month-cal-cell${info ? (info.hasExpired ? ' has-expired' : ' has-items') : ''}${selectedCalendarDate === iso ? ' active-day' : ''}`;
      cell.innerHTML = `<span>${day}</span>${info ? `<span class="month-cal-dot">${info.count}</span>` : ''}`;
      cell.addEventListener('click', () => {
        selectedCalendarDate = selectedCalendarDate === iso ? '' : iso;
        if (selectedCalendarDate && activeFilter === 'history') activeFilter = 'all';
        currentPage = 1;
        closeModal('analyticsModal');
        render();
      });
      calGrid.appendChild(cell);
    }
    openModal('analyticsModal');
  }

  // ---------- Clearance Deal Studio (WhatsApp Status / Customer Offer) ----------
  function buildClearanceOfferText(acctName, items, discountPct, lang = 'en') {
    const pct = Math.max(5, Math.min(90, Math.round(Number(discountPct || 20))));
    if (!items || items.length === 0) return '';
    const factor = (100 - pct) / 100;
    const lines = items.map((item) => {
      const mrp = Number(item.price || 0);
      const offer = mrp > 0 ? Math.max(1, Math.round(mrp * factor)) : 0;
      const priceStr =
        mrp > 0
          ? (lang === 'hi' ? `MRP ₹${mrp} → ऑफ़र ₹${offer}` : `MRP ₹${mrp} → Offer ₹${offer}`)
          : `${pct}% OFF`;
      return `• *${item.name}* (${item.qty || 1} left) — *${priceStr}* | Exp: ${formatReadableDate(item.expiryDate)}`;
    });

    if (lang === 'hi') {
      return `🔥 *आज का फ्रेश क्लीयरेंस ऑफ़र (${pct}% छूट) — ${acctName}*\n\n${lines.join('\n')}\n\n⏳ सीमित स्टॉक! ऑर्डर या पिकअप के लिए अभी मैसेज करें।`;
    }
    return `🔥 *TODAY'S FRESH CLEARANCE DEAL (${pct}% OFF) — ${acctName}*\n\n${lines.join('\n')}\n\n⏳ Limited stock! Reply now on WhatsApp to reserve.`;
  }

  function refreshClearancePreview(acct, candidateItems) {
    const selected = candidateItems.filter((it) => clearanceSelectedIds.has(it.id));
    $('clearanceMessageInput').value = buildClearanceOfferText(acct.accountName, selected, clearanceDiscountPct, currentLang);
  }

  function setClearanceDiscount(pct, syncInput = true) {
    clearanceDiscountPct = Math.max(5, Math.min(90, Number(pct || 20)));
    if (syncInput && $('clearanceCustomPct')) $('clearanceCustomPct').value = String(clearanceDiscountPct);
    document.querySelectorAll('#clearanceDiscountPills [data-discount]').forEach((chip) => {
      chip.classList.toggle('active', Number(chip.dataset.discount) === clearanceDiscountPct);
    });
    const acct = getActiveAccount();
    if (acct) renderClearanceItemsList(acct);
  }

  let currentClearanceCandidates = [];

  function renderClearanceItemsList(acct) {
    const list = $('clearanceItemsList');
    if (!list) return;
    list.innerHTML = '';
    if (currentClearanceCandidates.length === 0) {
      list.innerHTML = '<p class="muted-note" style="margin:6px;">No active items to build a clearance deal yet.</p>';
      $('clearanceMessageInput').value = '';
      return;
    }
    const factor = (100 - clearanceDiscountPct) / 100;
    for (const item of currentClearanceCandidates) {
      const row = document.createElement('label');
      row.className = 'clearance-row';
      const checked = clearanceSelectedIds.has(item.id);
      const mrp = Number(item.price || 0);
      const offer = mrp > 0 ? Math.max(1, Math.round(mrp * factor)) : 0;
      row.innerHTML = `
        <span class="clearance-row-left">
          <input type="checkbox" ${checked ? 'checked' : ''} />
          <span><strong>${escapeHtml(item.name)}</strong> (${formatReadableDate(item.expiryDate)})</span>
        </span>
        <span class="clearance-row-price">${mrp > 0 ? `₹${mrp} → ₹${offer}` : `${clearanceDiscountPct}% OFF`}</span>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) clearanceSelectedIds.add(item.id);
        else clearanceSelectedIds.delete(item.id);
        refreshClearancePreview(acct, currentClearanceCandidates);
      });
      list.appendChild(row);
    }
    refreshClearancePreview(acct, currentClearanceCandidates);
  }

  function openClearanceModal(preselectItemId = null) {
    const acct = getActiveAccount();
    if (!acct) return;
    const soonItems = acct.items
      .map((item) => ({ item, st: getItemStatus(item) }))
      .filter(({ st }) => st.key === 'soon')
      .sort((a, b) => a.st.left - b.st.left)
      .map(({ item }) => item);

    currentClearanceCandidates =
      soonItems.length > 0
        ? soonItems
        : [...acct.items].sort((a, b) => String(a.expiryDate).localeCompare(String(b.expiryDate))).slice(0, 12);

    clearanceSelectedIds = new Set(
      preselectItemId
        ? [preselectItemId]
        : currentClearanceCandidates.slice(0, 8).map((i) => i.id)
    );
    setClearanceDiscount(clearanceDiscountPct);
    renderClearanceItemsList(acct);
    openModal('clearanceModal');
  }

  // ---------- Init ----------
  if ('serviceWorker' in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        if (reg && reg.update) reg.update().catch(() => {});
      })
      .catch(() => {});
  }

  window.addEventListener('appinstalled', async () => {
    store.metrics = { installs: Number(store.metrics?.installs || 0) + 1 };
    saveStore(false);
    if (cloudEnabled()) {
      try {
        await window.ShelfGuardCloud.trackInstall();
      } catch {
        // ignore
      }
    }
    try {
      await fetch(`${apiBase()}/api/metrics/install`, { method: 'POST' });
    } catch {
      // Static hosting tracks local install count
    }
  });

  bindEvents();
  applyTheme(currentTheme);
  applyLanguage(currentLang);
  setSignupType('home');
  setLoginType('home');
  render();
  fetchServerStatusAndHydrate().then(() => runAutoExpiryEngine());
  setInterval(() => runAutoExpiryEngine(), 60 * 1000);

  if (window.Capacitor?.Plugins?.App?.addListener) {
    window.Capacitor.Plugins.App.addListener('backButton', () => {
      const openModals = Array.from(document.querySelectorAll('.modal:not(.hidden)'));
      if (openModals.length > 0) {
        closeModal(openModals[openModals.length - 1].id);
        return;
      }
      const drawer = $('appDrawer');
      if (drawer && !drawer.classList.contains('hidden')) {
        closeDrawer();
        return;
      }
      if (!getActiveAccount() && returnUserIdBeforeSwitch && $('btnBackToAppFromAuth')) {
        $('btnBackToAppFromAuth').click();
        return;
      }
      window.Capacitor.Plugins.App.exitApp();
    });
  }
})();
