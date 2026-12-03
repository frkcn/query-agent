-- Sample warehouse for the SQL agent. Every table carries `tenant`; row policies (03) make each
-- tenant's ClickHouse user see only its own rows.
CREATE DATABASE IF NOT EXISTS analytics;

CREATE TABLE analytics.customers
(
    tenant      LowCardinality(String),
    customer_id UInt64,
    email       String,
    phone       String,
    country     LowCardinality(String),
    signup_at   DateTime
)
ENGINE = MergeTree
ORDER BY (tenant, customer_id);

CREATE TABLE analytics.products
(
    tenant     LowCardinality(String),
    product_id UInt64,
    name       String,
    category   LowCardinality(String),
    price      Decimal(10, 2)
)
ENGINE = MergeTree
ORDER BY (tenant, product_id);

CREATE TABLE analytics.orders
(
    tenant      LowCardinality(String),
    order_id    UInt64,
    customer_id UInt64,
    product_id  UInt64,
    created_at  DateTime,
    amount      Decimal(12, 2),
    channel     LowCardinality(String),
    status      LowCardinality(String)
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(created_at)
ORDER BY (tenant, created_at, order_id);

CREATE TABLE analytics.events
(
    tenant     LowCardinality(String),
    event_time DateTime,
    user_id    UInt64,
    session_id UInt64,
    event_type LowCardinality(String),
    properties String
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(event_time)
ORDER BY (tenant, event_time);
