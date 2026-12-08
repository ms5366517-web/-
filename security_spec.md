# Security Specification — صيدليتي (Pharmacy Call Center)

## 1. Data Invariants
1. **Default-Deny Baseline**: Every unspecified document path is denied by `match /{document=**} { allow read, write: if false; }`.
2. **Verified Identity**: All writes and authenticated reads require `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation**: User profiles (`/users/{uid}`) and staff invitations (`/staff_invites/{inviteId}`) contain emails and usernames. Reading `/users/{uid}` is strictly restricted to `isSelf(uid)` or `isOwner()`. Listing `/users` or `/staff_invites` is restricted to `isOwner()`.
4. **No Self-Privilege Escalation**: Non-owner users creating `/users/{uid}` cannot assign `role: 'owner'` unless verified against the bootstrapped owner email or a matching `staff_invites` record created by an owner. Non-owners cannot alter their `role` or `active` status on update.
5. **Owner-Only Catalog & Pricing Mutations**: Only active `owner` accounts can create, update (pricing/discounts/stock/images), or delete `/products/{productId}` and `/product_media/{productId}`. Active `staff` accounts may only read products/media and toggle `isFavorite` on `/products/{productId}` via a strictly scoped `affectedKeys().hasOnly(['isFavorite', 'updatedBy', 'updatedAt'])` action.
6. **Immutable Audit Logs**: `/activity_logs/{logId}` entries cannot be updated or deleted by anyone, must bind `userId == request.auth.uid` and `createdAt == request.time`, and can only be read/listed by `isOwner()`.
7. **Deactivated Account Cutoff**: If `users/{uid}.active` is `false`, all catalog, media, and log access is immediately revoked synchronously via `isActiveMember()`.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Product List**: Anonymous caller reads `/products`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` writes to `/activity_logs`.
3. **Self-Admin Escalation on Create**: Non-owner creates `/users/{uid}` with `role: 'owner'`.
4. **Self-Admin Escalation on Update**: Staff user updates `/users/{uid}` with `{ role: 'owner' }`.
5. **Cross-User PII Read**: Staff user calls `get` on `/users/{otherUid}`.
6. **Blanket User Scrape**: Staff user calls `list` on `/users`.
7. **Staff Price Tampering**: Staff user attempts to update `priceKwd` or `discountPriceKwd` on `/products/{productId}`.
8. **Shadow Field Injection**: Owner attempts to create `/products/{productId}` with extra undocumented field `adminOverride: true`.
9. **ID Poisoning**: Caller attempts to write `/products/bad$id/with/invalid!chars` or >128 char ID.
10. **Timestamp Spoofing**: Caller writes `/activity_logs/{logId}` with backdated `createdAt`.
11. **Log Forgery**: Staff user writes `/activity_logs/{logId}` with `userId` set to another employee's UID.
12. **Deactivated Staff Access**: User with `users/{uid}.active == false` attempts to list `/products`.
