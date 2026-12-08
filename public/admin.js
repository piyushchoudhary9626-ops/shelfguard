(() => {
  'use strict';

  const STORAGE_KEY = 'shelfguard_app_v3';
  const ADMIN_PIN_KEY = 'shelfguard_admin_pin_v1';
  const ADMIN_SESSION_KEY = 'shelfguard_admin_unlocked_v1';
  const ADMIN_PASS_TEMP = 'shelfguard_admin_pass_session';

  const $ = (id) => document.getElementById(id);

  let serverOnline = false;
  let toastTimer = null;

  function showToast(msg) {
    clearTimeout(toastTimer);
    $('toastMessage').textContent = msg;
    $('toast').classList.remove('hidden');
    toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 3200);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cloudEnabled() {
    return Boolean(window.ShelfGuardCloud && window.ShelfGuardCloud.isConfigured());
  }

  function backendBase() {
    return window.ShelfGuardCloud ? window.ShelfGuardCloud.getConfig().backendUrl : '';
  }

  async function loadStoreData() {
    const passcode = sessionStorage.getItem(ADMIN_PASS_TEMP) || '';
    if (cloudEnabled() && passcode) {
      const cloudRes = await window.ShelfGuardCloud.adminOverview(passcode);
      if (cloudRes && cloudRes.ok) {
        return { mode: 'Supabase Cloud DB', ...cloudRes };
      }
    }

    try {
      const h = await fetch(`${backendBase()}/api/health`);
      serverOnline = h.ok;
      if (h.ok) {
        const res = await fetch(`${backendBase()}/api/store`);
        if (res.ok) {
          const data = await res.json();
          return { mode: 'Server Connected', ...normalizeLocalOverview(data) };
        }
      }
    } catch {
      serverOnline = false;
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const data = raw ? JSON.parse(raw) : { users: [], metrics: { installs: 0 } };
      return { mode: 'Browser Storage', ...normalizeLocalOverview(data) };
    } catch {
      return { mode: 'Browser Storage', installs: 0, totalItems: 0, totalSaved: 0, totalAlerts: 0, users: [] };
    }
  }

  function normalizeLocalOverview(data) {
    const users = Array.isArray(data.users) ? data.users : [];
    const totalItems = users.reduce((sum, u) => sum + (u.items?.length || 0), 0);
    const totalSaved = users.reduce(
      (sum, u) =>
        sum +
        (u.history || [])
          .filter((h) => h.outcome === 'used')
          .reduce((s, h) => s + Number(h.price || 0) * Number(h.qty || 1), 0),
      0
    );
    const totalAlerts = users.reduce((sum, u) => sum + (u.alertLogs?.length || 0), 0);
    return {
      installs: Number(data.metrics?.installs || 0),
      totalItems,
      totalSaved,
      totalAlerts,
      users: users.map((u) => ({
        id: u.id,
        type: u.type,
        accountName: u.accountName,
        whatsappNumber: u.whatsappNumber,
        alertTime: u.alertTime || '09:00',
        createdAt: u.createdAt,
        activeItems: (u.items || []).length,
        alertCount: (u.alertLogs || []).length,
      })),
    };
  }

  async function renderDashboard() {
    const overview = await loadStoreData();
    const users = Array.isArray(overview.users) ? overview.users : [];
    const homeCount = users.filter((u) => u.type === 'home').length;
    const shopCount = users.filter((u) => u.type === 'shop').length;

    $('adminStatInstalls').textContent = String(Number(overview.installs || 0));
    $('adminStatUsers').textContent = String(users.length);
    $('adminUsersBreakdown').textContent = `${homeCount} Home • ${shopCount} Shop`;
    $('adminStatItems').textContent = String(Number(overview.totalItems || 0));
    $('adminStatSaved').textContent = `₹${Number(overview.totalSaved || 0)} saved total`;
    $('adminStatAlerts').textContent = String(Number(overview.totalAlerts || 0));
    $('adminServerBadge').textContent = overview.mode;

    const listEl = $('adminUsersList');
    listEl.innerHTML = '';
    if (users.length === 0) {
      listEl.innerHTML = '<div class="admin-user-row"><small>No registered accounts yet.</small></div>';
      return;
    }

    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'admin-user-row';
      const badge = u.type === 'shop' ? '🏪 Shop' : '🏠 Home';
      const joined = u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-IN') : 'N/A';
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(u.accountName)} • ${badge}</strong>
          <small>WhatsApp: +${escapeHtml(u.whatsappNumber)} • Alert: ${escapeHtml(u.alertTime || '09:00')} • Joined ${joined}</small>
        </div>
        <span class="list-count-pill">${u.activeItems ?? 0} active • ${u.alertCount ?? 0} alerts</span>
      `;
      listEl.appendChild(row);
    }
  }

  function syncView() {
    const unlocked = sessionStorage.getItem(ADMIN_SESSION_KEY) === '1';
    $('adminAuthView').classList.toggle('hidden', unlocked);
    $('adminDashboard').classList.toggle('hidden', !unlocked);
    if (unlocked) {
      renderDashboard();
    } else {
      setTimeout(() => $('adminPasscodeInput').focus(), 50);
    }
  }

  $('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const entered = $('adminPasscodeInput').value.trim();
    const errEl = $('adminLoginError');

    if (cloudEnabled()) {
      const res = await window.ShelfGuardCloud.adminOverview(entered);
      if (!res || !res.ok) {
        errEl.textContent =
          res?.error === 'UNAUTHORIZED'
            ? 'Invalid cloud admin passcode. Use "Forgot Passcode?" below to reset via Supabase SQL Editor.'
            : `Cloud connection error: ${res?.error || 'Check Supabase config'}`;
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');
      sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
      sessionStorage.setItem(ADMIN_PASS_TEMP, entered);
      $('adminPasscodeInput').value = '';
      syncView();
      return;
    }

    const savedPin = localStorage.getItem(ADMIN_PIN_KEY) || '202699';
    if (!entered || entered !== savedPin) {
      errEl.textContent = 'Invalid admin passcode.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
    sessionStorage.setItem(ADMIN_PASS_TEMP, entered);
    $('adminPasscodeInput').value = '';
    syncView();
  });

  $('btnAdminForgot').addEventListener('click', () => {
    $('adminForgotBox').classList.toggle('hidden');
  });

  $('btnCopyAdminSql').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('adminResetSql').textContent);
      showToast('Reset SQL copied! Paste in Supabase SQL Editor.');
    } catch {
      showToast('Copy failed — select the SQL text manually.');
    }
  });

  $('btnAdminRefresh').addEventListener('click', async () => {
    await renderDashboard();
    showToast('Analytics refreshed.');
  });

  $('btnAdminLogout').addEventListener('click', () => {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem(ADMIN_PASS_TEMP);
    syncView();
  });

  $('adminPinChangeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nextPin = $('adminNewPasscode').value.trim();
    if (nextPin.length < 4) return;
    const oldPin = sessionStorage.getItem(ADMIN_PASS_TEMP) || '';

    if (cloudEnabled()) {
      const res = await window.ShelfGuardCloud.adminSetPasscode(oldPin, nextPin);
      if (!res || !res.ok) {
        showToast('Failed to update cloud admin passcode.');
        return;
      }
    }
    localStorage.setItem(ADMIN_PIN_KEY, nextPin);
    sessionStorage.setItem(ADMIN_PASS_TEMP, nextPin);
    $('adminNewPasscode').value = '';
    showToast('Admin passcode updated!');
  });

  syncView();
})();
