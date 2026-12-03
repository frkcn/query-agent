-- Deterministic sample data. Acme and Globex get different volumes and mixes so the numbers
-- visibly differ per tenant. ~10M events in total.

INSERT INTO analytics.customers
SELECT
    t.1 AS tenant,
    number + 1 AS customer_id,
    concat('user', toString(number + 1), '@', t.1, '-customer.test') AS email,
    concat('+1-555-', leftPad(toString(number % 10000), 4, '0')) AS phone,
    ['US', 'GB', 'DE', 'TR', 'NL', 'FR'][1 + (cityHash64(number, t.1) % 6)] AS country,
    now() - toIntervalDay(cityHash64(number, 'signup', t.1) % 720) AS signup_at
FROM numbers(5000)
ARRAY JOIN [('acme', 5000), ('globex', 2000)] AS t
WHERE number < t.2;

INSERT INTO analytics.products
SELECT
    t AS tenant,
    number + 1 AS product_id,
    concat(['Starter', 'Plus', 'Pro', 'Max'][1 + number % 4], ' ', toString(number + 1)) AS name,
    ['apparel', 'home', 'beauty', 'electronics', 'grocery'][1 + number % 5] AS category,
    toDecimal64(5 + (cityHash64(number, t) % 19500) / 100, 2) AS price
FROM numbers(200)
ARRAY JOIN ['acme', 'globex'] AS t;

INSERT INTO analytics.orders
SELECT
    t.1 AS tenant,
    number + 1 AS order_id,
    1 + cityHash64(number, 'c', t.1) % t.3 AS customer_id,
    1 + cityHash64(number, 'p', t.1) % 200 AS product_id,
    now() - toIntervalSecond(cityHash64(number, 'ts', t.1) % (540 * 86400)) AS created_at,
    toDecimal64(8 + (cityHash64(number, 'amt', t.1) % 24000) / 100 * t.4, 2) AS amount,
    ['paid_search', 'social', 'email', 'organic', 'referral'][1 + cityHash64(number, 'ch', t.1) % 5] AS channel,
    ['completed', 'completed', 'completed', 'refunded', 'cancelled'][1 + cityHash64(number, 'st', t.1) % 5] AS status
FROM numbers(200000)
ARRAY JOIN [('acme', 200000, 5000, 1.0), ('globex', 80000, 2000, 1.6)] AS t
WHERE number < t.2;

INSERT INTO analytics.events
SELECT
    if(number % 10 < 7, 'acme', 'globex') AS tenant,
    now() - toIntervalSecond(cityHash64(number, 'et') % (365 * 86400)) AS event_time,
    1 + cityHash64(number, 'u') % 7000 AS user_id,
    cityHash64(number, 's') % 2000000 AS session_id,
    ['page_view', 'page_view', 'page_view', 'search', 'add_to_cart', 'checkout', 'purchase', 'support_contact'][1 + cityHash64(number, 'ty') % 8] AS event_type,
    concat('{"path":"/p/', toString(cityHash64(number, 'pa') % 500), '","ref":"', ['google', 'direct', 'newsletter', 'tiktok'][1 + number % 4], '"}') AS properties
FROM numbers(10000000);
