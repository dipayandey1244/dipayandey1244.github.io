# Forward Deployed Engineer (FDE) Field Manual & System Architecture Guide

> **Role Overview**: As a **Forward Deployed Engineer (FDE)**, you operate at the intersection of complex software engineering and enterprise deployment. Your job is to embed with high-stakes enterprise clients (e.g. Retailers, Financial Institutions, Logistics Giants), understand their existing legacy infrastructure, and architect resilient, fault-tolerant, zero-data-loss integrations.

---

## 🏛️ Fundamental System-to-System Architecture Principles

```
  [ CLIENT STOREFRONT - SYSTEM A ]                         [ ENTERPRISE LOGISTICS - SYSTEM B ]
        (system_a.db)                                            (system_b.db)
   +-----------------------+                                +-----------------------+
   |  ACID Transaction     |                                |  HMAC Verification    |
   |  1. orders            |                                |  Idempotency Check    |
   |  2. outbox_events     |                                |  processed_events     |
   +-----------+-----------+                                +-----------^-----------+
               |                                                        |
               |             HTTP Webhook POST + HMAC Signature         |
               +--------------------------------------------------------+
```

---

## 1. The Dual-Write Problem & Transactional Outbox Pattern

### The Problem
When System A (e.g., ShopSphere Storefront) needs to write data to its own database (`system_a.db`) AND notify System B (e.g., ApexLogistics) over the network:
- If System A writes to `system_a.db` first, but the network request to System B fails, **System B is out of sync** (Data Loss).
- If System A calls System B first, but System A's database transaction rolls back, **System B has processed ghost data**.
- You cannot execute a single ACID transaction across an HTTP network call.

### The FDE Solution: Transactional Outbox Pattern
System A writes BOTH the business record (`orders`) AND an event record (`outbox_events`) to `system_a.db` in a **single local atomic SQL transaction**:

```sql
BEGIN TRANSACTION;
  INSERT INTO orders (order_id, customer_name, amount) VALUES ('ORD-9042', 'Alice', 1999.99);
  INSERT INTO outbox_events (event_id, aggregate_id, payload, status) VALUES ('EVT-8012', 'ORD-9042', '{...}', 'PENDING');
COMMIT;
```

A background worker reads `outbox_events` and dispatches them over the network. If the network drops, the database still has the `PENDING` outbox record, guaranteeing **At-Least-Once Delivery**.

---

## 2. Cryptographic Authentication & Tamper-Proofing (HMAC SHA-256)

When System B receives an HTTP POST webhook from System A over the public wire, it must verify two things:
1. Was this request sent by authorized System A?
2. Has the payload been tampered with in transit?

### The FDE Solution: HMAC SHA-256 Signing
System A computes a cryptographic HMAC digest of the raw JSON string using a shared secret key:
$$\text{Signature} = \text{HMAC-SHA256}(\text{Payload}, \text{SharedSecret})$$

System A sends this signature in the HTTP header: `x-signature: c4a8e...`
System B recomputes the HMAC digest upon receiving the request. If the signature matches using `timingSafeEqual()`, authenticity is verified. Otherwise, System B rejects the request with **HTTP 401 Unauthorized**.

---

## 3. Network Resiliency: Exponential Backoff & Jitter

Network calls between enterprise systems inevitably experience transient dropouts, packet loss, or temporary server overloads.

### The FDE Solution: Exponential Backoff with Jitter
Instead of retrying immediately (which can cause a thundering herd on a recovering server), System A calculates an exponential delay:
$$\text{Delay} = (2^{\text{retryCount}} \times 1000\text{ms}) + \text{RandomJitter}$$

If failures exceed `max_retries` (e.g. 5 attempts), the event is moved to a **Dead Letter Queue (DLQ)** in `system_a.db` for manual inspection and replay.

---

## 4. Consumer Idempotency: At-Most-Once Processing

Because System A retries failed deliveries (At-Least-Once Delivery), System B may receive the exact same webhook payload multiple times.

### The FDE Solution: Idempotency Store
System B checks its own database (`system_b.db` -> `processed_events`) inside an ACID transaction before applying side-effects:

```sql
BEGIN TRANSACTION;
  SELECT * FROM processed_events WHERE event_id = 'EVT-8012';
  -- If record exists -> ROLLBACK & RETURN HTTP 200 (Duplicate Ignored)
  -- If record does NOT exist -> UPDATE inventory AND INSERT INTO processed_events
COMMIT;
```

This guarantees **At-Most-Once processing** on System B, preventing double-billing or shipping duplicate items.

---

## 5. Real-Time Cross-Database State Consensus Audit

An FDE sets up continuous telemetry monitoring to verify state consensus across decoupled databases:
$$\text{Consensus} = \left( \sum \text{Quantity}_{\text{Confirmed Orders (System A)}} == \sum \text{Quantity}_{\text{Reserved Stock (System B)}} \right)$$

If consensus breaks, an automated audit alert notifies the engineering team to inspect DLQ records.

---

## 💼 How to Present & Leverage This Project in FDE Interviews & Client Engagements

1. **Demonstrate Deep Distributed Systems Engineering**: Show how you handle transient network failures, race conditions, and out-of-order event delivery.
2. **Showcase End-to-End Ownership**: From local ACID transactions to cryptographic wire security and UI telemetry.
3. **Highlight Enterprise Resiliency**: Explain how you protect client databases from corruption using outbox patterns and idempotency keys.
