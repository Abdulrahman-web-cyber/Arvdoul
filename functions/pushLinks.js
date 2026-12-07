// Deep-link derivation for a push payload.
//
// FCM data is a flat string map, and producers historically stamped the target
// id (`postId`, `videoId`, `storyId`, `communityId`) or `actionUrl` without a
// `clickAction`. The dispatcher only read `clickAction`/`conversationId`, so
// those taps opened /notifications instead of the content they were about.
const IN_APP = (value) => {
  if (typeof value !== 'string' || !value.startsWith('/')) return '';
  // `//host` is protocol-relative (an external navigation), and `/\host` is
  // normalised to the same by some browsers. A push payload must only ever
  // hand the app a same-origin path.
  if (value.startsWith('//') || value.startsWith('/\\') || /[\s\\]/.test(value)) return '';
  return value;
};

function derivePushLink(payload = {}) {
  const data = payload.data || {};
  const conversationId = payload.conversationId || data.conversationId;
  const direct = IN_APP(payload.clickAction)
    || IN_APP(payload.actionUrl)
    || IN_APP(data.clickAction)
    || IN_APP(data.actionUrl);
  if (direct) return direct;

  const videoId = data.videoId || payload.videoId;
  if (videoId) return `/sparks/${videoId}`;
  const postId = data.postId || payload.postId;
  if (postId) return `/post/${postId}`;
  const storyId = data.storyId || data.vibeId || payload.storyId || payload.vibeId;
  if (storyId) return `/stories?vibeId=${encodeURIComponent(storyId)}`;
  const communityId = data.communityId || payload.communityId;
  if (communityId) {
    const channelId = data.channelId || payload.channelId;
    return `/community/${communityId}?tab=channels${channelId ? `&channel=${encodeURIComponent(channelId)}` : ''}`;
  }
  if (conversationId) return `/messages/${conversationId}`;
  return '';
}

module.exports = { derivePushLink };
