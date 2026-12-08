// ShelfGuard Runtime Configuration
// Fill SUPABASE_URL and SUPABASE_ANON_KEY from Supabase Dashboard -> Project Settings -> API
// to enable multi-device Cloud Database sync and global Admin analytics.
// Leave blank for local / offline mode.
window.SHELFGUARD_CONFIG = {
  SUPABASE_URL: 'https://piwmojapjgsclqfjouec.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_tDv3B_-UXGL028YFOZZWGg_u8IHsylY',
  // Optional: URL of your hosted server.js (e.g. https://shelfguard-api.onrender.com)
  // for 24/7 background WhatsApp Cloud API alerts and OTPs.
  BACKEND_URL: '',
  // Optional: Paste your Google Play Store listing URL after publishing (e.g. https://play.google.com/store/apps/details?id=in.shelfguard.app)
  PLAY_STORE_URL: '',
  // Monetization & Ads Configuration (public keys only — never put secret keys here)
  PRO_MONTHLY_INR: 99,
  PRO_YEARLY_INR: 799,
  RAZORPAY_PAYMENT_LINK: '',
  ADSENSE_CLIENT: '',
  ADSENSE_SLOT: '',
};
