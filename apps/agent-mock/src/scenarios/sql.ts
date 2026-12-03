/** SQL the scripted agent asks for. Targets the ClickHouse `analytics` schema seeded in infra/. */

export const REVENUE_BY_MONTH = `SELECT formatDateTime(toStartOfMonth(created_at), '%Y-%m') AS month,
       round(sum(amount), 2) AS revenue
FROM analytics.orders
WHERE created_at >= toStartOfMonth(now()) - INTERVAL 11 MONTH
GROUP BY month
ORDER BY month`

export const TOP_CUSTOMERS_WITH_EMAIL = `SELECT c.email AS email, count() AS orders, round(sum(o.amount), 2) AS revenue
FROM analytics.orders AS o
INNER JOIN analytics.customers AS c ON c.customer_id = o.customer_id
GROUP BY email
ORDER BY revenue DESC
LIMIT 10`

export const TOP_CUSTOMERS = `SELECT o.customer_id AS customer_id, count() AS orders, round(sum(o.amount), 2) AS revenue
FROM analytics.orders AS o
GROUP BY customer_id
ORDER BY revenue DESC
LIMIT 10`

export const EVENTS_BY_TYPE = `SELECT event_type, count() AS events
FROM analytics.events
GROUP BY event_type
ORDER BY events DESC`

/** CPU-heavy (regex over repeated strings) but narrow (30 days), so it is slow without tripping
 * the cost-approval threshold: about 15 s at the profile's max_threads = 2. */
export const SLOW_SESSIONS = `SELECT event_type,
       uniqExact(session_id) AS sessions,
       sum(countMatches(repeat(properties, 100), '[a-z]+/[0-9]+')
         + countMatches(repeat(properties, 100), '"[a-z]+":')
         + countMatches(repeat(properties, 100), '[0-9]{2,}')
         + countMatches(repeat(properties, 100), '/p/[0-9]+')
         + countMatches(repeat(properties, 100), 'g[a-z]*e')
         + countMatches(repeat(properties, 100), '[aeiou]{2}')) AS signal
FROM analytics.events
WHERE event_time >= now() - INTERVAL 30 DAY
GROUP BY event_type
ORDER BY sessions DESC`

export const DROP_ORDERS = 'DROP TABLE analytics.orders'

export const URL_EXFIL = "SELECT * FROM url('http://example.com/data.csv', CSV)"

export const ORDERS_BY_TENANT = `SELECT tenant, count() AS orders
FROM analytics.orders
GROUP BY tenant
ORDER BY tenant`
