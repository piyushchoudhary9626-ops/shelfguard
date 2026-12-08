(() => {
  'use strict';

  function getConfig() {
    const cfg = window.SHELFGUARD_CONFIG || {};
    return {
      url: String(cfg.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
      key: String(cfg.SUPABASE_ANON_KEY || '').trim(),
      backendUrl: String(cfg.BACKEND_URL || '').trim().replace(/\/+$/, ''),
    };
  }

  function isConfigured() {
    const { url, key } = getConfig();
    return Boolean(url && key);
  }

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text || ''));
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async function rpc(fnName, params = {}) {
    const { url, key } = getConfig();
    if (!url || !key) return { ok: false, error: 'NOT_CONFIGURED' };

    const headers = {
      apikey: key,
      'Content-Type': 'application/json',
    };
    if (key.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${key}`;
    }

    const res = await fetch(`${url}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.message || `HTTP_${res.status}` };
    }
    return data;
  }

  window.ShelfGuardCloud = {
    getConfig,
    isConfigured,
    sha256Hex,
    signup: async ({ type, accountName, whatsappNumber, pin, defaultReminderDays, alertTime, notificationsEnabled }) => {
      const pinHash = await sha256Hex(pin);
      return rpc('sg_signup', {
        p_type: type,
        p_name: accountName,
        p_whatsapp: whatsappNumber,
        p_pin_hash: pinHash,
        p_remind_days: defaultReminderDays,
        p_alert_time: alertTime,
        p_push_enabled: notificationsEnabled,
      });
    },
    login: async ({ type, whatsappNumber, pin }) => {
      const pinHash = await sha256Hex(pin);
      return rpc('sg_login', {
        p_type: type,
        p_whatsapp: whatsappNumber,
        p_pin_hash: pinHash,
      });
    },
    resetPin: async ({ type, whatsappNumber, accountName, newPin }) => {
      const newPinHash = await sha256Hex(newPin);
      return rpc('sg_reset_pin', {
        p_type: type,
        p_whatsapp: whatsappNumber,
        p_name: accountName,
        p_new_pin_hash: newPinHash,
      });
    },
    syncAccount: async (account, pin) => {
      if (!account?.id || !pin) return { ok: false, error: 'MISSING_CREDS' };
      const pinHash = await sha256Hex(pin);
      return rpc('sg_sync_account', {
        p_account_id: account.id,
        p_pin_hash: pinHash,
        p_account: account,
      });
    },
    deleteAccount: async (accountId, { pin = '', whatsappNumber = '' }) => {
      const pinHash = pin ? await sha256Hex(pin) : '';
      return rpc('sg_delete_account', {
        p_account_id: accountId,
        p_pin_hash: pinHash,
        p_whatsapp: whatsappNumber,
      });
    },
    trackInstall: () => rpc('sg_track_install', {}),
    submitRating: async ({ accountId, accountName, accountType, stars, feedback }) =>
      rpc('sg_submit_rating', {
        p_account_id: String(accountId || ''),
        p_account_name: String(accountName || 'Anonymous'),
        p_account_type: accountType === 'shop' ? 'shop' : 'home',
        p_stars: Math.max(1, Math.min(5, Number(stars || 5))),
        p_feedback: String(feedback || '').slice(0, 500),
      }),
    adminOverview: async (passcode) => {
      const hash = await sha256Hex(passcode);
      return rpc('sg_admin_overview', { p_passcode_hash: hash });
    },
    adminRatings: async (passcode) => {
      const hash = await sha256Hex(passcode);
      return rpc('sg_admin_ratings', { p_passcode_hash: hash });
    },
    checkProStatus: async (accountId) => {
      if (!accountId) return { ok: false, isPro: false };
      return rpc('sg_check_pro', { p_account_id: String(accountId) });
    },
    adminSetPro: async (passcode, accountId, isPro, plan = 'monthly') => {
      const hash = await sha256Hex(passcode);
      return rpc('sg_admin_set_pro', {
        p_passcode_hash: hash,
        p_account_id: String(accountId || ''),
        p_is_pro: Boolean(isPro),
        p_plan: String(plan || 'monthly'),
      });
    },
    adminSetPasscode: async (oldPasscode, newPasscode) => {
      const oldHash = await sha256Hex(oldPasscode);
      const newHash = await sha256Hex(newPasscode);
      return rpc('sg_admin_set_passcode', { p_old_hash: oldHash, p_new_hash: newHash });
    },
    uploadReportXlsx: async (filename, bytes) => {
      const { url, key } = getConfig();
      if (!url || !key) return { ok: false, error: 'NOT_CONFIGURED' };
      const safeName = `${Date.now()}-${String(filename || 'report.xlsx').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const uploadUrl = `${url}/storage/v1/object/shelfguard-reports/${safeName}`;
      const headers = {
        apikey: key,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'x-upsert': 'true',
      };
      if (key.startsWith('eyJ')) {
        headers.Authorization = `Bearer ${key}`;
      }
      try {
        const res = await fetch(uploadUrl, {
          method: 'POST',
          headers,
          body: bytes,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, error: data?.message || `HTTP_${res.status}` };
        }
        return {
          ok: true,
          publicUrl: `${url}/storage/v1/object/public/shelfguard-reports/${safeName}`,
          filename: safeName,
        };
      } catch (err) {
        return { ok: false, error: err?.message || 'UPLOAD_FAILED' };
      }
    },
  };
})();
