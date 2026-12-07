# Arvdoul — System Dependency Map

This map records the writer → reader contracts touched by the batch-1 audit.
It is not a full inventory; `docs/audits/system-dependency-map.md` remains the
broad map.

## Messaging

```
ChatScreen
  └─ messagesService.sendMessage
       ├─ getConversation (block gate, cache-first)
       ├─ message_dedupe/{key}                (client write, rules bind sender)
       ├─ conversations/{cid}/messages/{key}  (transaction)
       ├─ last_messages/{cid}                 (transaction)
       ├─ conversations/{cid}.lastMessage     (transaction)
       └─ functions/messaging.js onMessageCreated
            ├─ user_unread_totals + unread_counters  (respects lastRead — N657)
            └─ writeNotification → users/{uid}/notifications

MessagingScreen
  ├─ getUserConversations (paged) ──► conversations list
  └─ subscribeToUserConversations (page 1) ──► merge, never replace (N658)
```

Consumers of unread: `useNavBadges`, `getTotalUnreadCount`,
`getNotificationStats`. Event: `arvdoul:messages-read`.

## Feed

```
getSmartFeed
  ├─ _fetchOptimizedSources (parallel)
  │    ├─ _getFollowingFeedEfficient
  │    │    └─ socialGraphService.listFollowingIdsByRecency (N660)
  │    ├─ _getForYouFeedFromServer (callable)
  │    ├─ _getVideoFeedPaginated
  │    ├─ _getSponsoredPosts
  │    └─ _getBoostedPosts (boosted_posts, bounded)
  ├─ _scoreAndRankPostsOptimized (BOOST_RANKING_FACTOR)
  ├─ _insertMonetizationOptimized (ads spliced)
  └─ _finalizeFeedOptimized (organic capped, ads kept — N659)
       └─ _cachePage(feed_page_{uid}_{type}_{limit}_{cursor})
```

Invalidation: `userService._invalidateUserCache` →
`feedService.invalidateViewerFeed(uid)` (hidden set + pages + affinity).

## Social graph

```
follows/{follower}_{following}
  ├─ userService.followUser/unfollowUser (CountersManager shards)
  ├─ userService.getFollowStatus (forward + optional reverse — N661)
  ├─ socialGraphService.listFollowingIdsByRecency (indexed, bounded — N660)
  └─ functions/user.js getMutualFriends → totalCount/truncated
       └─ userService.getMutualFriends → profileStore.mutualFriendsTotal (N662)
```

## Stories / Vibes

```
storyService.getStoriesFeed
  ├─ stories where authorId in [self, following, friends]
  ├─ socialGraphService.getHiddenAuthorIds (blocked + blocked_by + muted)
  ├─ callableService.personalizeFeed (GET_PERSONALIZED_VIBES — N663)
  └─ _groupStoriesByUser (stable group ordering)
```

Server: `functions/stories.js` fan-out below 10k followers; `personalizeFeed`
is the pull leg above the threshold. Both apply `canViewerSeeStory`.

## Profiles / avatar

```
ProfileMyScreen / EditProfileScreen / profileStore.updateAvatar
  └─ userService.uploadAvatar
       ├─ storageService.uploadFileWithProgress('avatars/{uid}/avatar_*')
       ├─ getDoc(users/{uid}) — no swallowed error (N664)
       └─ updateUserProfile({ photoURL }) — throws on failure
```

Avatar consumers: `profileReadModel.resolveAvatarUrl`, feed author hydration,
messaging conversation avatars, `appStore.currentUser.photoURL`.

## Notifications

```
event producer → writeNotification (functions/notificationWriter.js)
  ├─ users/{uid}/notifications/{id} (create-if-absent)
  ├─ notification_counters shards (+1)
  └─ pushQueue.enqueuePush (shouldDeliver gate)

NotificationsScreen
  ├─ getUserNotifications (callable, paged)
  ├─ normalize: actionUrl || metadata.actionUrl
  └─ route: postId / videoId / storyId / conversation / actionUrl
```

Every non-routed type must stamp `actionUrl` (N667 outstanding for digest/bulk).

## Performance measurements (batch 1)

| Measurement | Method | Result |
| --- | --- | --- |
| Production build | `npm run build` | passes in ~4.9 s |
| Largest chunk | build output | `vendor` 1,281 kB (394 kB gzip), `firebase-vendor` 968 kB (284 kB gzip) |
| Feed sources | source read | fetched in parallel via `Promise.all`; no sequential N+1 |
| Following hydration | source read | 10 chunked `in` queries for the 300 cap (30 ids each) |
| Story pull leg | source read | one callable, page-1 only, cached |
| Profile reverse follow | source read | one extra point read per profile, not per feed card |

The `vendor` chunk is a real payload risk. It is not changed here because
splitting it is a bundling change with no functional defect attached; it is
recorded for a dedicated performance batch.

## Community channels (batch 3)

```
CommunityChannels.jsx
  ├─ getCommunityChannels → communities/{id}/channels
  ├─ getChannelMessages (callable, beforeId cursor, isDeleted filter)
  ├─ subscribeToChannelMessages (read-only, newest PAGE_SIZE, 3rd-arg error)
  ├─ sendChannelMessage (callable; server writes lastMessageAt, fan-out, mute check)
  ├─ moderateChannelMessage (callable; staff pin/delete or author delete)
  └─ toggleMuteCommunity / toggleMuteChannel → user_settings/{uid}.communityMutes
       ├─ communityMuted  → functions/communities.js#sendChannelMessage fan-out
       └─ mutedChannels   → merged, never clobbered
```

`CommunitySettingsScreen` (owner only) → `deleteCommunity` callable → soft delete.
The UI gate is not the authority: the callable re-checks `members[uid].role`.

## Push destinations (batch 3)

```
producer (comments/stories/video/monetization/communities)
  └─ enqueuePush(userId, payload)
       └─ sendPushNotification → derivePushLink(payload) (functions/pushLinks.js)
            → FCM data.url / click_action → public/sw.js notificationclick
```

`derivePushLink` accepts only same-origin `/` links and resolves
`videoId` → `/sparks/:id`, `postId` → `/post/:id`,
`storyId|vibeId` → `/stories?vibeId=`, `communityId` → channels deep link,
`conversationId` → `/messages/:id`. Anything else keeps the inbox fallback.

## Economy — cash revenue (N690)

```
Stripe Checkout (coins)
  └─ stripeWebhook checkout.session.completed
       └─ purchaseCoins(uid, packageId, paymentIntentId)
            ├─ users_private/{uid}.coins            (+pkg.coins)
            ├─ coin_transactions/{id}               (immutable ledger)
            └─ platform_revenue/coin_{paymentIntentId}
                 grossCents = pkg.priceUsdCents
                 source = 'coin_purchase'

Stripe Billing (subscription)
  └─ stripeWebhook invoice.payment_succeeded
       ├─ users/{uid}.subscription              (tier/status)
       ├─ coin grant                            (tier monthly grant)
       └─ platform_revenue/invoice_{invoiceId}
            grossCents = invoice.amount_paid
            source = 'subscription_invoice'
```

Readers: `admins/{uid}` only (`allow read: if isAdmin()`), writes `false`.
Deterministic ids make a webhook retry idempotent. Not yet netted: Stripe fees,
tax, refunds, chargebacks, creator payouts. Those belong in the next accounting
layer described by `ARVDOUL_MASTER_ECONOMY_BLUEPRINT.md`.

## Messaging — disappearing messages (N695)

```
messagesService.getMessages / subscribeToConversation / warm cache (ChatScreen)
  └─ src/utils/messageExpiry.js
       ├─ toMillis(ttlExpiresAt)   (Timestamp | Date | number | ISO string)
       ├─ isMessageExpired         (null ttl = never expires)
       └─ filterLiveMessages       (every read path shares one contract)
```

A message without `ttlExpiresAt` is never hidden; an expired message is removed
from the live snapshot with a `message_removed` callback so the open chat cannot
keep rendering it.
