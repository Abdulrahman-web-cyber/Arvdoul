#!/usr/bin/env node
/**
 * Seed the local Firebase emulators with a small, deterministic world for
 * authenticated visual verification. Never point this at a real project:
 * it refuses to run unless FIRESTORE_EMULATOR_HOST is set.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || 'demo-arvdoul';
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  console.error('Refusing to seed: FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST must both be set.');
  process.exit(1);
}

admin.initializeApp({ projectId: PROJECT_ID });
const auth = admin.auth();
const db = admin.firestore();
const now = admin.firestore.Timestamp.fromDate(new Date());
const stamp = (offsetMinutes = 0) => admin.firestore.Timestamp.fromDate(new Date(Date.now() - offsetMinutes * 60_000));

const PASSWORD = 'Emulator123!';
const AVATAR = (seed) => `https://api.dicebear.com/9.x/glass/svg?seed=${encodeURIComponent(seed)}`;
const PHOTO = (id) => `https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1200&q=70&sig=${id}`;
const VIDEO = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';

const people = [
  { uid: 'alice', email: 'alice@example.com', displayName: 'Alice Adeyemi', username: 'alice', bio: 'Product designer building calmer social software.', location: 'Lagos, Nigeria', city: 'Lagos', country: 'Nigeria', isCreator: true, level: 24, experience: 27950, followerCount: 1284, followingCount: 187, postCount: 42 },
  { uid: 'bob', email: 'bob@example.com', displayName: 'Bob Okafor', username: 'bob', bio: 'Photographer. Lagos → Nairobi.', location: 'Nairobi, Kenya', city: 'Nairobi', country: 'Kenya', isCreator: true, level: 17, experience: 13950, followerCount: 842, followingCount: 301, postCount: 28 },
  { uid: 'carol', email: 'carol@example.com', displayName: 'Carol Mensah', username: 'carol', bio: 'Community organiser and civic technologist.', location: 'Accra, Ghana', city: 'Accra', country: 'Ghana', isCreator: false, level: 9, experience: 3950, followerCount: 233, followingCount: 145, postCount: 12 },
];

async function upsertAuthUser(person) {
  try {
    await auth.getUser(person.uid);
    await auth.updateUser(person.uid, {
      email: person.email,
      password: PASSWORD,
      emailVerified: true,
      displayName: person.displayName,
      photoURL: AVATAR(person.username),
      disabled: false,
    });
  } catch {
    await auth.createUser({
      uid: person.uid,
      email: person.email,
      password: PASSWORD,
      emailVerified: true,
      displayName: person.displayName,
      photoURL: AVATAR(person.username),
    });
  }
}

function profileDoc(person) {
  return {
    uid: person.uid,
    username: person.username,
    usernameLower: person.username,
    displayName: person.displayName,
    displayNameLower: person.displayName.toLowerCase(),
    email: person.email,
    photoURL: AVATAR(person.username),
    bio: person.bio,
    location: person.location,
    city: person.city,
    country: person.country,
    searchTokens: [person.username, person.displayName.toLowerCase(), person.city.toLowerCase(), person.country.toLowerCase()],
    followerCount: person.followerCount,
    followingCount: person.followingCount,
    friendCount: person.uid === 'alice' ? 1 : 0,
    postCount: person.postCount,
    coins: person.uid === 'alice' ? 860 : 120,
    level: person.level,
    experience: person.experience,
    experienceToNextLevel: 100,
    reputation: person.uid === 'alice' ? 72 : 40,
    isCreator: person.isCreator,
    isVerified: person.uid === 'alice',
    isPrivate: false,
    accountStatus: 'active',
    isProfileComplete: true,
    authProvider: 'email',
    emailVerified: true,
    phoneVerified: false,
    privacy: {
      profileInfo: 'EVERYONE',
      creatorInfo: 'EVERYONE',
      followersList: 'EVERYONE',
      followingList: 'EVERYONE',
    },
    createdAt: now,
    updatedAt: now,
    profileCompletedAt: now,
  };
}

function postDoc({ id, author, content, type = 'text', media = [], createdAt, extra = {} }) {
  const authorPerson = people.find((p) => p.uid === author);
  return [id, {
    type,
    content,
    media,
    mediaUrl: media[0]?.url || '',
    videoUrl: type === 'video' ? VIDEO : '',
    thumbnailUrl: media[0]?.thumbnail || media[0]?.url || '',
    authorId: author,
    authorName: authorPerson.displayName,
    authorUsername: authorPerson.username,
    authorIsPrivate: false,
    authorPhoto: AVATAR(authorPerson.username),
    visibility: 'public',
    status: 'published',
    isDeleted: false,
    enableComments: true,
    enableGifts: true,
    hashtags: [],
    mentions: [],
    taggedUsers: [],
    stats: { likes: 0, comments: 0, shares: 0, saves: 0, views: 0, gifts: 0, giftValue: 0, reactions: {}, pollVotes: 0 },
    createdAt,
    updatedAt: createdAt,
    publishedAt: createdAt,
    ...extra,
  }];
}

const posts = [
  postDoc({ id: 'post_alice_1', author: 'alice', content: 'Spent the morning redesigning the Vibe composer around one rule: every control must reach a persisted field.', createdAt: stamp(20) }),
  postDoc({ id: 'post_bob_1', author: 'bob', content: 'Lagos at 6:12am. The city is loud before the sun is up.', type: 'image', media: [{ url: PHOTO('bob-1'), type: 'image', alt: 'Lagos skyline at dawn', order: 0 }], createdAt: stamp(45) }),
  postDoc({ id: 'post_carol_1', author: 'carol', content: 'Community hall booked for Saturday. 40 chairs, one projector, and a very long extension cable.', createdAt: stamp(90) }),
  postDoc({ id: 'post_alice_poll', author: 'alice', content: 'Which surface should we ship first?', type: 'poll', createdAt: stamp(120), extra: {
    poll: { question: 'Which surface should we ship first?', options: [ { id: 'opt_0', text: 'Creator wallet', votes: 0, percentage: 0 }, { id: 'opt_1', text: 'Community events', votes: 0, percentage: 0 }, { id: 'opt_2', text: 'Vibe discovery', votes: 0, percentage: 0 } ], totalVotes: 0, allowMultiple: false, closesAt: null },
  } }),
  postDoc({ id: 'spark_alice_1', author: 'alice', content: 'A 10-second reset. Sound on.', type: 'video', media: [{ url: VIDEO, thumbnail: PHOTO('spark-1'), type: 'video', order: 0 }], createdAt: stamp(15), extra: { subType: 'spark', duration: 10 } }),
  postDoc({ id: 'spark_bob_1', author: 'bob', content: 'Colour study, Nairobi window light.', type: 'video', media: [{ url: VIDEO, thumbnail: PHOTO('spark-2'), type: 'video', order: 0 }], createdAt: stamp(70), extra: { subType: 'spark', duration: 10 } }),
  postDoc({ id: 'spark_carol_1', author: 'carol', content: 'Setting up the hall. Come through.', type: 'video', media: [{ url: VIDEO, thumbnail: PHOTO('spark-3'), type: 'video', order: 0 }], createdAt: stamp(150), extra: { subType: 'spark', duration: 10 } }),
];

const stories = [
  ['vibe_alice_1', 'alice', 'One honest screen at a time.', PHOTO('vibe-1'), stamp(10)],
  ['vibe_bob_1', 'bob', 'Morning walk.', PHOTO('vibe-2'), stamp(35)],
  ['vibe_carol_1', 'carol', 'Hall is ready.', PHOTO('vibe-3'), stamp(80)],
  ['vibe_alice_2', 'alice', 'Studio notes.', PHOTO('vibe-4'), stamp(140)],
];

const conversations = [
  ['conv_alice_bob', ['alice', 'bob'], 'direct', 'See you at the community hall on Saturday.', 'bob', stamp(5)],
  ['conv_alice_carol', ['alice', 'carol'], 'direct', 'I added the projector to the checklist.', 'alice', stamp(25)],
  ['conv_design_team', ['alice', 'bob', 'carol'], 'group', 'Carol: I will bring the extension cable.', 'carol', stamp(40)],
];

const communities = [
  ['community_lagos', 'Lagos Builders', 'A community for people building useful things in Lagos.', 'alice', 128, 14, PHOTO('community-1')],
  ['community_civic', 'Civic Lab Accra', 'Civic technology, public-interest design and open data.', 'carol', 86, 9, PHOTO('community-2')],
];

const events = [
  ['event_design_night', 'community_lagos', 'Design Night: Calm Software', 'A quiet evening of critiques, demos and honest retrospectives.', 'alice', stamp(-2880), '18 Adeola Odeku Street, Lagos', PHOTO('event-1')],
  ['event_civic_meetup', 'community_civic', 'Civic Lab Meetup', 'Mapping public services people can actually use.', 'carol', stamp(-1440), 'Accra Digital Centre', PHOTO('event-2')],
];

async function main() {
  for (const person of people) {
    await upsertAuthUser(person);
    await db.collection('users').doc(person.uid).set(profileDoc(person), { merge: true });
    await db.collection('users').doc(person.uid).collection('profile_info').doc('details').set({
      bio: person.bio,
      location: person.location,
      city: person.city,
      country: person.country,
      website: 'https://arvdoul.example',
      pronouns: 'they/them',
    }, { merge: true });
    await db.collection('user_settings').doc(person.uid).set({
      privacy: { profileInfo: 'EVERYONE', whoCanSendGifts: 'everyone', whoCanCall: 'friends', whoCanMessage: 'everyone', showActivityStatus: true, shareUsageData: true },
      notifications: { push: true, email: true, mentions: true, messages: true, follows: true },
      playback: { autoPlayVideos: true },
      vibes: { autoArchive: true },
    }, { merge: true });
    await db.collection('users_private').doc(person.uid).set({
      email: person.email,
      lastWithdrawalCompletedAt: null,
    }, { merge: true });
  }

  await db.collection('users').doc('alice').collection('profile_info').doc('creator').set({
    creatorCategory: 'Design',
    inquiriesEmail: 'alice@example.com',
    tipMessage: 'Thanks for supporting independent design work.',
  }, { merge: true });

  await db.collection('follows').doc('alice_bob').set({ followerId: 'alice', followingId: 'bob', createdAt: stamp(600) });
  await db.collection('follows').doc('bob_alice').set({ followerId: 'bob', followingId: 'alice', createdAt: stamp(580) });
  await db.collection('follows').doc('alice_carol').set({ followerId: 'alice', followingId: 'carol', createdAt: stamp(560) });

  for (const [id, data] of posts) await db.collection('posts').doc(id).set(data);

  for (const [id, owner, content, image, createdAt] of stories) {
    await db.collection('stories').doc(id).set({
      id,
      userId: owner,
      ownerId: owner,
      status: 'published',
      processingState: 'done',
      type: 'image',
      content,
      media: { url: image, type: 'image', thumbnail: image },
      visibility: 'public',
      selectedUserIds: [],
      allowReactions: true,
      allowComments: true,
      allowGifts: true,
      whoCanReact: 'everyone',
      whoCanReply: 'everyone',
      whoCanShare: 'everyone',
      whoCanSendGifts: 'everyone',
      taggedUsers: [],
      moderationStatus: 'approved',
      stats: { views: 0, uniqueViewers: 0, completions: 0, replays: 0, comments: 0, shares: 0, replies: 0, gifts: 0, giftCoins: 0, totalReactions: 0, reactions: {} },
      createdAt,
      updatedAt: createdAt,
      expiresAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 3600_000)),
      isDeleted: false,
    });
    await db.collection('story_feed').doc(`${owner}_${id}`).set({ storyId: id, ownerId: owner, createdAt });
  }

  for (const [id, participants, type, lastMessage, lastSender, lastAt] of conversations) {
    await db.collection('conversations').doc(id).set({
      id,
      participants,
      type,
      name: type === 'group' ? 'Design team' : '',
      photoURL: '',
      lastMessage,
      lastMessageAt: lastAt,
      lastSenderId: lastSender,
      createdAt: stamp(300),
      updatedAt: lastAt,
      lastActivity: lastAt,
      isActive: true,
      hiddenFor: [],
      lastRead: Object.fromEntries(participants.map((uid) => [uid, lastAt])),
      unreadCounts: Object.fromEntries(participants.map((uid) => [uid, 0])),
    }, { merge: true });
    await db.collection('conversations').doc(id).collection('messages').doc(`${id}_m1`).set({
      conversationId: id,
      senderId: lastSender,
      type: 'text',
      text: lastMessage,
      createdAt: lastAt,
      updatedAt: lastAt,
      isDeleted: false,
    });
  }

  for (const [id, name, description, ownerId, membersCount, postCount, photoURL] of communities) {
    await db.collection('communities').doc(id).set({
      id,
      name,
      description,
      ownerId,
      creatorId: ownerId,
      photoURL,
      coverURL: photoURL,
      privacy: 'public',
      membersCount,
      postCount,
      discoveryEnabled: true,
      isDeleted: false,
      members: { [ownerId]: { role: 'owner', joinedAt: stamp(2000) } },
      stats: { memberCount: membersCount, eventCount: 1, postCount, activityScore: 80 },
      createdAt: stamp(2000),
      updatedAt: stamp(100),
      tags: ['design', 'civic'],
    }, { merge: true });
  }

  for (const [id, communityId, title, description, organizerId, date, location, coverImage] of events) {
    await db.collection('events').doc(id).set({
      id,
      communityId,
      title,
      description,
      organizerId,
      hostId: organizerId,
      startDate: date,
      date,
      location,
      coverImage,
      photoURL: coverImage,
      status: 'published',
      visibility: 'public',
      type: 'in-person',
      rsvpCount: 24,
      attendeeCount: 24,
      stats: { attendeeCount: 24, viewCount: 180 },
      attendees: [],
      endDate: admin.firestore.Timestamp.fromDate(new Date(date.toDate().getTime() + 2 * 3600_000)),
      createdAt: stamp(1800),
      updatedAt: stamp(100),
    }, { merge: true });
  }

  await db.collection('live_streams').doc('live_alice').set({
    id: 'live_alice',
    userId: 'alice',
    hostId: 'alice',
    title: 'Studio session: calm software',
    status: 'live',
    visibility: 'public',
    viewerCount: 38,
    thumbnail: PHOTO('live-1'),
    createdAt: stamp(12),
    startedAt: stamp(12),
  }, { merge: true });
  await db.collection('live_streams').doc('live_carol').set({
    id: 'live_carol',
    userId: 'carol',
    hostId: 'carol',
    title: 'Civic Lab open hour',
    status: 'live',
    visibility: 'public',
    viewerCount: 17,
    thumbnail: PHOTO('live-2'),
    createdAt: stamp(30),
    startedAt: stamp(30),
  }, { merge: true });

  await db.collection('users').doc('alice').collection('notifications').doc('ntf_welcome').set({
    userId: 'alice',
    recipientId: 'alice',
    type: 'welcome',
    title: 'Welcome to Arvdoul',
    message: 'Your local emulator world is ready.',
    read: false,
    createdAt: stamp(2),
  }, { merge: true });
  await db.collection('users').doc('alice').collection('notifications').doc('ntf_follow').set({
    userId: 'alice',
    recipientId: 'alice',
    type: 'follow',
    title: 'Bob started following you',
    message: 'Bob Okafor started following you.',
    actorId: 'bob',
    actionUrl: '/profile/bob',
    read: false,
    createdAt: stamp(8),
  }, { merge: true });

  await db.collection('creator_balances').doc('alice').set({ availableMinor: 12400, heldMinor: 0, paidMinor: 38000, currency: 'USD', updatedAt: now }, { merge: true });
  await db.collection('subscriptions').doc('alice').set({ tier: 'pro', status: 'active', currentPeriodEnd: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 21 * 86400_000)), updatedAt: now }, { merge: true });
  await db.collection('user_settings').doc('alice').set({ ads: { personalized: false }, wallet: { currency: 'USD' } }, { merge: true });

  console.log(`Seeded ${people.length} accounts, ${posts.length} posts, ${stories.length} vibes.`);
  console.log(`Sign in: ${people[0].email} / ${PASSWORD}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
