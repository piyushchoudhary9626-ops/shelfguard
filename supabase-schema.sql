-- ShelfGuard Cloud Database Schema (Supabase PostgreSQL)
-- Run this entire file in Supabase Dashboard -> SQL Editor -> Run.
-- Uses strict RLS + SECURITY DEFINER RPCs so normal users cannot read other users' data
-- or the Admin dashboard metrics.

create extension if not exists pgcrypto;

-- 1. Tables
create table if not exists public.sg_accounts (
  id uuid primary key default gen_random_uuid(),
  account_type text not null check (account_type in ('home', 'shop')),
  account_name text not null,
  whatsapp_number text not null,
  pin_hash text not null,
  default_reminder_days integer not null default 3,
  alert_time text not null default '09:00',
  notifications_enabled boolean not null default true,
  last_alert_date text not null default '',
  last_alert_signature text not null default '',
  created_at timestamptz not null default now(),
  unique (whatsapp_number, account_type)
);

create table if not exists public.sg_items (
  id text primary key,
  account_id uuid not null references public.sg_accounts(id) on delete cascade,
  code text not null default '',
  name text not null,
  category text not null default 'Groceries',
  expiry_date text not null,
  qty integer not null default 1,
  unit_price numeric(10, 2),
  remind_days integer not null default 3,
  batch text not null default '',
  rack text not null default '',
  notes text not null default '',
  status text not null default 'active' check (status in ('active', 'used', 'removed')),
  closed_at timestamptz,
  created_ms bigint not null default (extract(epoch from now()) * 1000)::bigint
);

create index if not exists idx_sg_items_account on public.sg_items(account_id);

create table if not exists public.sg_alert_logs (
  id text primary key,
  account_id uuid not null references public.sg_accounts(id) on delete cascade,
  item_count integer not null,
  summary text not null,
  channels jsonb not null default '[]'::jsonb,
  whatsapp_auto_sent boolean not null default false,
  sent_at timestamptz not null default now()
);

create table if not exists public.sg_app_metrics (
  id integer primary key default 1,
  install_count integer not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.sg_app_metrics (id, install_count)
values (1, 0)
on conflict (id) do nothing;

create table if not exists public.sg_admin_config (
  id integer primary key default 1,
  passcode_hash text not null,
  updated_at timestamptz not null default now()
);

-- Initial admin passcode hash for '202699' (change immediately in Admin Portal!)
insert into public.sg_admin_config (id, passcode_hash)
values (1, encode(digest('202699', 'sha256'), 'hex'))
on conflict (id) do nothing;

-- Lock down direct table access from anon clients
alter table public.sg_accounts enable row level security;
alter table public.sg_items enable row level security;
alter table public.sg_alert_logs enable row level security;
alter table public.sg_app_metrics enable row level security;
alter table public.sg_admin_config enable row level security;

-- Helper: build full account payload matching ShelfGuard frontend shape
create or replace function public.sg_build_user_payload(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_acc public.sg_accounts%rowtype;
  v_items jsonb;
  v_history jsonb;
  v_logs jsonb;
begin
  select * into v_acc from public.sg_accounts where id = p_account_id;
  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'createdAt', i.created_ms,
    'code', i.code,
    'name', i.name,
    'category', i.category,
    'expiryDate', i.expiry_date,
    'qty', i.qty,
    'price', coalesce(i.unit_price::text, ''),
    'remindDays', i.remind_days,
    'batch', i.batch,
    'rack', i.rack,
    'notes', i.notes
  ) order by i.created_ms desc), '[]'::jsonb)
  into v_items
  from public.sg_items i
  where i.account_id = p_account_id and i.status = 'active';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'createdAt', i.created_ms,
    'code', i.code,
    'name', i.name,
    'category', i.category,
    'expiryDate', i.expiry_date,
    'qty', i.qty,
    'price', coalesce(i.unit_price::text, ''),
    'remindDays', i.remind_days,
    'batch', i.batch,
    'rack', i.rack,
    'notes', i.notes,
    'outcome', i.status,
    'closedAt', coalesce(i.closed_at, now())
  ) order by i.closed_at desc), '[]'::jsonb)
  into v_history
  from public.sg_items i
  where i.account_id = p_account_id and i.status in ('used', 'removed');

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id,
    'sentAt', l.sent_at,
    'itemCount', l.item_count,
    'summary', l.summary,
    'channels', l.channels,
    'whatsappAutoSent', l.whatsapp_auto_sent
  ) order by l.sent_at desc), '[]'::jsonb)
  into v_logs
  from (
    select * from public.sg_alert_logs where account_id = p_account_id order by sent_at desc limit 30
  ) l;

  return jsonb_build_object(
    'id', v_acc.id::text,
    'type', v_acc.account_type,
    'accountName', v_acc.account_name,
    'whatsappNumber', v_acc.whatsapp_number,
    'defaultReminderDays', v_acc.default_reminder_days,
    'alertTime', v_acc.alert_time,
    'notificationsEnabled', v_acc.notifications_enabled,
    'lastAlertDate', v_acc.last_alert_date,
    'lastAlertSignature', v_acc.last_alert_signature,
    'createdAt', v_acc.created_at,
    'items', v_items,
    'history', v_history,
    'alertLogs', v_logs
  );
end;
$$;

-- RPC: Sign Up
create or replace function public.sg_signup(
  p_type text,
  p_name text,
  p_whatsapp text,
  p_pin_hash text,
  p_remind_days integer default 3,
  p_alert_time text default '09:00',
  p_push_enabled boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if exists (
    select 1 from public.sg_accounts where whatsapp_number = p_whatsapp and account_type = p_type
  ) then
    return jsonb_build_object('ok', false, 'error', 'DUPLICATE_ACCOUNT');
  end if;

  insert into public.sg_accounts (
    account_type, account_name, whatsapp_number, pin_hash, default_reminder_days, alert_time, notifications_enabled
  )
  values (
    p_type, p_name, p_whatsapp, p_pin_hash, p_remind_days, p_alert_time, p_push_enabled
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'user', public.sg_build_user_payload(v_id));
end;
$$;

-- RPC: Log In
create or replace function public.sg_login(
  p_type text,
  p_whatsapp text,
  p_pin_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  select id into v_id
  from public.sg_accounts
  where whatsapp_number = p_whatsapp and account_type = p_type and pin_hash = p_pin_hash
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'INVALID_CREDENTIALS');
  end if;

  return jsonb_build_object('ok', true, 'user', public.sg_build_user_payload(v_id));
end;
$$;

-- RPC: Reset PIN
create or replace function public.sg_reset_pin(
  p_type text,
  p_whatsapp text,
  p_name text,
  p_new_pin_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  select id into v_id
  from public.sg_accounts
  where whatsapp_number = p_whatsapp
    and account_type = p_type
    and lower(trim(account_name)) = lower(trim(p_name))
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'ACCOUNT_NOT_FOUND');
  end if;

  update public.sg_accounts set pin_hash = p_new_pin_hash where id = v_id;
  return jsonb_build_object('ok', true);
end;
$$;

-- RPC: Sync Account & Items
create or replace function public.sg_sync_account(
  p_account_id uuid,
  p_pin_hash text,
  p_account jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_acc public.sg_accounts%rowtype;
  v_new_wa text;
  v_item jsonb;
begin
  select * into v_acc from public.sg_accounts where id = p_account_id and pin_hash = p_pin_hash;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED');
  end if;

  v_new_wa := coalesce(p_account->>'whatsappNumber', v_acc.whatsapp_number);
  if exists (
    select 1 from public.sg_accounts
    where id <> p_account_id and whatsapp_number = v_new_wa and account_type = v_acc.account_type
  ) then
    return jsonb_build_object('ok', false, 'error', 'DUPLICATE_WHATSAPP');
  end if;

  update public.sg_accounts
  set account_name = coalesce(p_account->>'accountName', account_name),
      whatsapp_number = v_new_wa,
      default_reminder_days = coalesce((p_account->>'defaultReminderDays')::integer, default_reminder_days),
      alert_time = coalesce(p_account->>'alertTime', alert_time),
      notifications_enabled = coalesce((p_account->>'notificationsEnabled')::boolean, notifications_enabled),
      last_alert_date = coalesce(p_account->>'lastAlertDate', last_alert_date),
      last_alert_signature = coalesce(p_account->>'lastAlertSignature', last_alert_signature)
  where id = p_account_id;

  delete from public.sg_items where account_id = p_account_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_account->'items', '[]'::jsonb))
  loop
    insert into public.sg_items (
      id, account_id, code, name, category, expiry_date, qty, unit_price, remind_days, batch, rack, notes, status, created_ms
    ) values (
      v_item->>'id',
      p_account_id,
      coalesce(v_item->>'code', ''),
      v_item->>'name',
      coalesce(v_item->>'category', 'Groceries'),
      v_item->>'expiryDate',
      greatest(1, coalesce((v_item->>'qty')::integer, 1)),
      nullif(v_item->>'price', '')::numeric,
      coalesce((v_item->>'remindDays')::integer, 3),
      coalesce(v_item->>'batch', ''),
      coalesce(v_item->>'rack', ''),
      coalesce(v_item->>'notes', ''),
      'active',
      coalesce((v_item->>'createdAt')::bigint, (extract(epoch from now()) * 1000)::bigint)
    )
    on conflict (id) do update set
      code = excluded.code,
      name = excluded.name,
      category = excluded.category,
      expiry_date = excluded.expiry_date,
      qty = excluded.qty,
      unit_price = excluded.unit_price,
      remind_days = excluded.remind_days,
      batch = excluded.batch,
      rack = excluded.rack,
      notes = excluded.notes,
      status = 'active',
      closed_at = null;
  end loop;

  for v_item in select * from jsonb_array_elements(coalesce(p_account->'history', '[]'::jsonb))
  loop
    insert into public.sg_items (
      id, account_id, code, name, category, expiry_date, qty, unit_price, remind_days, batch, rack, notes, status, closed_at, created_ms
    ) values (
      v_item->>'id',
      p_account_id,
      coalesce(v_item->>'code', ''),
      v_item->>'name',
      coalesce(v_item->>'category', 'Groceries'),
      coalesce(v_item->>'expiryDate', current_date::text),
      greatest(1, coalesce((v_item->>'qty')::integer, 1)),
      nullif(v_item->>'price', '')::numeric,
      coalesce((v_item->>'remindDays')::integer, 3),
      coalesce(v_item->>'batch', ''),
      coalesce(v_item->>'rack', ''),
      coalesce(v_item->>'notes', ''),
      case when (v_item->>'outcome') = 'used' then 'used' else 'removed' end,
      coalesce((v_item->>'closedAt')::timestamptz, now()),
      coalesce((v_item->>'createdAt')::bigint, (extract(epoch from now()) * 1000)::bigint)
    )
    on conflict (id) do update set
      status = excluded.status,
      closed_at = excluded.closed_at;
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;

-- RPC: Delete Account (via PIN hash OR registered WhatsApp match)
create or replace function public.sg_delete_account(
  p_account_id uuid,
  p_pin_hash text default '',
  p_whatsapp text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_acc public.sg_accounts%rowtype;
begin
  select * into v_acc from public.sg_accounts where id = p_account_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NOT_FOUND');
  end if;

  if (p_pin_hash <> '' and v_acc.pin_hash = p_pin_hash)
     or (p_whatsapp <> '' and v_acc.whatsapp_number = p_whatsapp) then
    delete from public.sg_accounts where id = p_account_id;
    return jsonb_build_object('ok', true);
  end if;

  return jsonb_build_object('ok', false, 'error', 'INVALID_VERIFICATION');
end;
$$;

-- RPC: Track PWA Install
create or replace function public.sg_track_install()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  update public.sg_app_metrics
  set install_count = install_count + 1, updated_at = now()
  where id = 1
  returning install_count into v_count;
  return jsonb_build_object('ok', true, 'installs', coalesce(v_count, 1));
end;
$$;

-- RPC: Admin Overview (protected by admin passcode hash)
create or replace function public.sg_admin_overview(p_passcode_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_valid boolean;
  v_installs integer;
  v_users jsonb;
  v_total_items integer;
  v_total_saved numeric;
  v_total_alerts integer;
begin
  select exists (select 1 from public.sg_admin_config where id = 1 and passcode_hash = p_passcode_hash) into v_valid;
  if not v_valid then
    return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED');
  end if;

  select install_count into v_installs from public.sg_app_metrics where id = 1;
  select count(*) into v_total_items from public.sg_items where status = 'active';
  select coalesce(sum(coalesce(unit_price, 0) * qty), 0) into v_total_saved from public.sg_items where status = 'used';
  select count(*) into v_total_alerts from public.sg_alert_logs;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id::text,
    'type', a.account_type,
    'accountName', a.account_name,
    'whatsappNumber', a.whatsapp_number,
    'alertTime', a.alert_time,
    'createdAt', a.created_at,
    'activeItems', (select count(*) from public.sg_items i where i.account_id = a.id and i.status = 'active'),
    'alertCount', (select count(*) from public.sg_alert_logs l where l.account_id = a.id)
  ) order by a.created_at desc), '[]'::jsonb)
  into v_users
  from public.sg_accounts a;

  return jsonb_build_object(
    'ok', true,
    'installs', coalesce(v_installs, 0),
    'totalItems', coalesce(v_total_items, 0),
    'totalSaved', coalesce(v_total_saved, 0),
    'totalAlerts', coalesce(v_total_alerts, 0),
    'users', v_users
  );
end;
$$;

-- RPC: Update Admin Passcode
create or replace function public.sg_admin_set_passcode(p_old_hash text, p_new_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.sg_admin_config
  set passcode_hash = p_new_hash, updated_at = now()
  where id = 1 and passcode_hash = p_old_hash;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'UNAUTHORIZED');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Grant execute permissions on RPCs to anon & authenticated
grant execute on function public.sg_signup(text, text, text, text, integer, text, boolean) to anon, authenticated;
grant execute on function public.sg_login(text, text, text) to anon, authenticated;
grant execute on function public.sg_reset_pin(text, text, text, text) to anon, authenticated;
grant execute on function public.sg_sync_account(uuid, text, jsonb) to anon, authenticated;
grant execute on function public.sg_delete_account(uuid, text, text) to anon, authenticated;
grant execute on function public.sg_track_install() to anon, authenticated;
grant execute on function public.sg_admin_overview(text) to anon, authenticated;
grant execute on function public.sg_admin_set_passcode(text, text) to anon, authenticated;
