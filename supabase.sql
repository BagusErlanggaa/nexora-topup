-- Jalankan SQL ini di Supabase SQL Editor untuk membuat semua tabel penyimpanan NEXORA

create table if not exists settings (
  id text primary key default 'default',
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);

create table if not exists orders (
  code text primary key,
  created timestamptz not null default now(),
  expires_at bigint,
  key text,
  type text,
  service_id bigint,
  variant_id bigint,
  category text,
  name text,
  target text,
  zone_id text,
  quantity integer default 1,
  whatsapp text,
  customer text,
  base_total numeric,
  sell_total numeric,
  status text,
  fee numeric default 0,
  pay jsonb,
  checked bigint,
  paid_at timestamptz,
  manual boolean,
  invoice_no text,
  provider_status text,
  provider_cost numeric,
  provider_error text,
  attempts integer default 0,
  last_try bigint,
  synced bigint
);

create table if not exists services (
  key text primary key,
  type text not null,
  service_id bigint,
  variant_id bigint,
  category text,
  name text,
  base numeric,
  per integer default 1,
  stok integer,
  provider_status text,
  updated_at timestamptz default now()
);

create table if not exists images (
  id text primary key,
  mime text not null,
  data text not null,
  updated_at timestamptz default now()
);

create index if not exists orders_created_idx on orders (created desc);
create index if not exists orders_status_idx on orders (status);
create index if not exists services_type_idx on services (type);

-- Nonaktifkan RLS agar server.js dapat membaca dan menulis menggunakan Supabase key
alter table settings disable row level security;
alter table orders disable row level security;
alter table services disable row level security;
alter table images disable row level security;

-- Migrasi data awal dari data/settings.json
insert into settings (id, data)
values (
  'default',
  '{
    "storeName": "Toko Topup Saya",
    "whatsapp": "",
    "logo": null,
    "feeMode": "store",
    "rounding": 100,
    "profit": {
      "default": { "mode": "percent", "value": 10 },
      "byType": {
        "game_topup": { "mode": "percent", "value": 5 },
        "premium_app": { "mode": "percent", "value": 10 }
      },
      "byService": {}
    },
    "cats": {}
  }'::jsonb
)
on conflict (id) do nothing;

-- Migrasi data awal dari data/orders.json
insert into orders (
  code, created, expires_at, key, type, service_id, variant_id, category, name,
  target, zone_id, quantity, whatsapp, customer, base_total, sell_total, status,
  fee, pay, checked
)
values
  (
    'ORD-0BB94AF5',
    '2026-12-14T12:40:32.882Z',
    1797252932882,
    'premium_app:2:4',
    'premium_app',
    2,
    4,
    'Alight Motion',
    '1 tahun akun seller',
    'bagus@bagus',
    '',
    1,
    '628827172717',
    '',
    1000,
    1100,
    'expired',
    161,
    '{"link_qr":"https://ariepulsa.com/assets/images/qris/AG2612141940313732.png","link_payment":"https://ariepulsa.com/pay-qris/AG2612141940313732","total":null}'::jsonb,
    1797253074690
  ),
  (
    'ORD-5553C1B7',
    '2026-12-14T12:28:51.221Z',
    1797252231221,
    'premium_app:2:4',
    'premium_app',
    2,
    4,
    'Alight Motion',
    '1 tahun akun seller',
    'v',
    '',
    1,
    '6281819313131',
    'v',
    1000,
    1100,
    'rejected',
    161,
    '{"link_qr":"https://ariepulsa.com/assets/images/qris/AG2612141928507082.png","link_payment":"https://ariepulsa.com/pay-qris/AG2612141928507082","total":null}'::jsonb,
    1797251550127
  )
on conflict (code) do nothing;
