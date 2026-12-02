-- Esquema de Cocina en Línea. Ver DESIGN.md §Modelo de datos.

CREATE TABLE countries (
  code      text PRIMARY KEY,           -- 'AR', 'CO', 'MX'
  name      text NOT NULL,
  timezone  text NOT NULL               -- zona por defecto del país
);

CREATE TABLE stores (
  id                   text PRIMARY KEY,
  name                 text NOT NULL,
  country              text NOT NULL REFERENCES countries(code),
  timezone             text NOT NULL,   -- zona de la tienda (puede diferir del país)
  -- Horario por día ISO (1=lunes..7=domingo): {"1": [["09:00","23:00"]], ...}
  -- Un tramo que cruza medianoche se escribe como ["20:00","02:00"].
  hours                jsonb NOT NULL,
  auto_accept          boolean NOT NULL DEFAULT false,
  default_prep_minutes int NOT NULL DEFAULT 15,
  status               text NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active','auto_paused','manual_paused','suspended')),
  status_changed_at    timestamptz NOT NULL DEFAULT now(),
  warned_at            timestamptz,     -- aviso de silencio vigente (null = sin aviso)
  version              int NOT NULL DEFAULT 0
);
CREATE INDEX stores_country_status ON stores(country, status);

CREATE TABLE orders (
  id              text PRIMARY KEY,      -- id externo de la orden
  store_id        text NOT NULL REFERENCES stores(id),
  status          text NOT NULL
                  CHECK (status IN ('new','accepted','ready','delivered','rejected','cancelled','expired')),
  -- false mientras solo conocemos la orden por una cancelación que llegó primero.
  has_creation    boolean NOT NULL DEFAULT false,
  customer_name   text,
  items           jsonb,
  total_cents     int,
  placed_at       timestamptz,           -- occurred_at del evento order.created
  received_at     timestamptz,           -- cuándo llegó a nosotros la creación
  expires_at      timestamptz,           -- vence si sigue 'new' después de esto
  prep_minutes    int,
  accepted_at     timestamptz,
  accepted_by     text,
  ready_at        timestamptz,
  delivered_at    timestamptz,
  closed_at       timestamptz,
  close_reason    text,
  version         int NOT NULL DEFAULT 1,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_store_status ON orders(store_id, status);
CREATE INDEX orders_new_expiry ON orders(expires_at) WHERE status = 'new';

-- Bandeja de entrada para deduplicar entregas "al menos una vez".
CREATE TABLE inbox (
  event_id     text PRIMARY KEY,
  type         text NOT NULL,
  order_id     text NOT NULL,
  store_id     text NOT NULL,
  occurred_at  timestamptz,
  received_at  timestamptz NOT NULL DEFAULT now(),
  outcome      text NOT NULL            -- qué hizo la ingesta con el evento
);

-- Feed ordenado por tienda: cada cambio de una orden deja una fila con la
-- foto completa. La terminal lee desde un cursor (seq) y aplica por versión.
CREATE TABLE store_feed (
  seq        bigserial PRIMARY KEY,
  store_id   text NOT NULL,
  order_id   text NOT NULL,
  version    int NOT NULL,
  snapshot   jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_feed_store_seq ON store_feed(store_id, seq);

-- Bitácora de la tienda: estado, avisos, frenos. Responde "quién apagó mi tienda y por qué".
CREATE TABLE store_timeline (
  id          bigserial PRIMARY KEY,
  store_id    text NOT NULL REFERENCES stores(id),
  at          timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL CHECK (kind IN ('status_change','warning','warning_cleared','brake_held','denied')),
  from_status text,
  to_status   text,
  actor_type  text NOT NULL CHECK (actor_type IN ('person','monitor','ops','system')),
  actor_id    text NOT NULL,
  cause       text NOT NULL,
  evidence    jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX store_timeline_store_at ON store_timeline(store_id, at DESC);

-- Alertas operativas. Una sola alerta abierta por clave.
CREATE TABLE alerts (
  id           bigserial PRIMARY KEY,
  key          text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('warning','critical')),
  message      text NOT NULL,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  occurrences  int NOT NULL DEFAULT 1,
  resolved_at  timestamptz
);
CREATE UNIQUE INDEX alerts_one_open_per_key ON alerts(key) WHERE resolved_at IS NULL;

-- Latido del propio monitor, para que algo externo note si se detiene.
CREATE TABLE monitor_state (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  instance_id     text,
  up_since        timestamptz,
  last_pass_at    timestamptz,
  last_success_at timestamptz,
  last_pass       jsonb
);
INSERT INTO monitor_state(id) VALUES (1);

-- Umbrales del monitor, editables en caliente. Clave 'default' o código de país.
-- Una clave ausente usa el valor seguro del código; nunca significa "apagado".
CREATE TABLE monitor_config (
  scope      text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Solo para el simulador de flota: tiendas cuya terminal simulada está "muda".
CREATE TABLE sim_silenced (
  store_id text PRIMARY KEY
);
