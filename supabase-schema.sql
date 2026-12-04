-- Ready-to-run PostgreSQL schema for Supabase (Play Store & Cloud Sync Phase)
create table if not exists public.sg_accounts (
  id uuid primary key default gen_random_uuid(),
  account_type text not null check (account_type in ('home', 'shop')),
  account_name text not null,
  whatsapp_number text not null,
  pin_hash text not null,
  default_reminder_days integer not null default 3,
  alert_time text not null default '09:00',
  notifications_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  unique (whatsapp_number, account_type)
);

create table if not exists public.sg_items (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.sg_accounts(id) on delete cascade,
  code text,
  name text not null,
  category text not null default 'Groceries',
  expiry_date date not null,
  qty integer not null default 1,
  unit_price numeric(10, 2),
  remind_days integer not null default 3,
  batch text,
  rack text,
  notes text,
  status text not null default 'active' check (status in ('active', 'used', 'removed')),
  closed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.sg_alert_logs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.sg_accounts(id) on delete cascade,
  item_count integer not null,
  summary text not null,
  channels text[] not null default '{}',
  sent_at timestamptz not null default now()
);

create table if not exists public.sg_app_metrics (
  id integer primary key default 1,
  install_count integer not null default 0,
  updated_at timestamptz not null default now()
);
