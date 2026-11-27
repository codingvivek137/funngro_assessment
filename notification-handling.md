## Adding wallet balance change notifications.

### 1. Understand the existing balance update flow

I would start by:

- Finding the Wallet model and all places where `balance` or `balancePaise` is modified.
- Tracing the flow from routes to controllers, services and database operations.
- Checking whether wallet changes happen through APIs, background jobs, payment webhooks or administrative operations.
- Understanding the existing notification infrastructure, such as WebSockets, push notifications or an in-app notification system.
- Checking how database transactions and error handling are currently implemented.

The goal is to identify every legitimate path that can change a wallet balance.

### 2. Introduce a wallet balance changed event

Instead of sending a notification directly from every controller, I would introduce a common wallet service or event-producing layer.

Whenever a balance changes successfully, it would create an event containing information such as:

- User ID
- Wallet ID
- Transaction or reference ID
- Change amount
- Updated balance
- Transaction type, such as credit or debit
- Timestamp

I would prefer the transactional outbox pattern. The wallet update and the corresponding outbox event would be saved in the same database transaction.

This ensures that a notification event is not created if the wallet update rolls back.

### 3. Process notifications asynchronously

A background worker would read pending outbox events and send notifications through the existing notification service.

For example:

- A successful deposit could trigger a credit notification.
- A successful withdrawal could trigger a debit notification.
- A refund could trigger a credit notification.

The worker should retry temporary failures, avoid processing the same event multiple times, and move repeatedly failing events to a dead-letter queue for investigation.

The wallet update itself should not wait for an email, push notification or WebSocket message to be delivered.

### 4. What could break if notifications are added carelessly?

There are several risks I would watch for:

1. **Missed notifications:** If notification logic is added only to one controller, balance changes made by webhooks or background jobs might not trigger notifications.

2. **Duplicate notifications:** Retries or multiple event listeners could send the same notification more than once. I would use a unique event ID and idempotent processing.

3. **Inconsistent notifications:** Sending a notification before a transaction commits could tell a user their balance changed even though the database transaction eventually rolls back.

4. **Performance issues:** Calling external notification services synchronously could increase API latency or make wallet operations fail when the notification provider is unavailable.

5. **Incorrect balance information:** Notifications processed out of order could show an older balance after a newer one. I would use transaction references or wallet version numbers to identify and order events.

6. **Security and privacy problems:** Notifications must be delivered only to the correct authenticated user and should not expose sensitive financial information.

### 5. Testing and rollout

I would test successful credits and debits, transaction rollbacks, concurrent balance updates, duplicate event delivery, worker failures and notification provider downtime.

I would also check that every existing balance-changing path produces exactly one logical event. Finally, I would roll this out gradually, monitor outbox backlog, delivery failures and duplicate events, and keep notification failures independent of wallet transaction success.

**My main principle:** A wallet balance change is a financial operation; a notification is a side effect. The financial operation must remain correct even when the notification system is unavailable.