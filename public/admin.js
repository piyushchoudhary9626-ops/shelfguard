(() => {
  'use strict';

  const STORAGE_KEY = 'shelfguard_app_v3';
  const ADMIN_PIN_KEY = 'shelfguard_admin_pin_v1';
  const ADMIN_SESSION_KEY = 'shelfguard_admin_unlocked_v1';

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

  async function loadStoreData() {
    try {
      const h = await fetch('/api/health');
      serverOnline = h.ok;
      if (h.ok) {
        const res = await fetch('/api/store');
        if (res.ok) return await res.json();
      }
    } catch {
      serverOnline = false;
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : { users: [], metrics: { installs: 0 } };
    } catch {
      return { users: [], metrics: { installs: 0 } };
    }
  }

  async function renderDashboard() {
    const data = await loadStoreData();
    const users = Array.isArray(data.users) ? data.users : [];
    const homeCount = users.filter((u) => u.type === 'home').length;
    const shopCount = users.filter((u) => u.type === 'shop').length;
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

    $('adminStatInstalls').textContent = String(Number(data.metrics?.installs || 0));
    $('adminStatUsers').textContent = String(users.length);
    $('adminUsersBreakdown').textContent = `${homeCount} Home • ${shopCount} Shop`;
    $('adminStatItems').textContent = String(totalItems);
    $('adminStatSaved').textContent = `₹${totalSaved} saved total`;
    $('adminStatAlerts').textContent = String(totalAlerts);
    $('adminServerBadge').textContent = serverOnline ? 'Server Connected' : 'Browser Storage';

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
        <span class="list-count-pill">${(u.items || []).length} active • ${(u.alertLogs || []).length} alerts</span>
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

  $('adminLoginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const savedPin = localStorage.getItem(ADMIN_PIN_KEY) || '202699';
    const entered = $('adminPasscodeInput').value.trim();
    const errEl = $('adminLoginError');
    if (!entered || entered !== savedPin) {
      errEl.textContent = 'Invalid admin passcode.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
    $('adminPasscodeInput').value = '';
    syncView();
  });

  $('btnAdminRefresh').addEventListener('click', async () => {
    await renderDashboard();
    showToast('Analytics refreshed.');
  });

  $('btnAdminLogout').addEventListener('click', () => {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    syncView();
  });

  $('adminPinChangeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const nextPin = $('adminNewPasscode').value.trim();
    if (nextPin.length < 4) return;
    localStorage.setItem(ADMIN_PIN_KEY, nextPin);
    $('adminNewPasscode').value = '';
    showToast('Admin passcode updated!');
  });

  syncView();
})();
