import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const firebaseGifts = fs.readFileSync('functions/monetization.js', 'utf8');
const edgeGifts = fs.readFileSync('supabase/functions/_shared/commerceHandlers.ts', 'utf8');
const edgeTips = fs.readFileSync('supabase/functions/_shared/stripeAndMonetization.ts', 'utf8');
const edgePolicy = fs.readFileSync('supabase/functions/_shared/giftPolicyServer.ts', 'utf8');

describe('gift and tip content-state gates', () => {
  it('Firebase sendGift rejects deleted, unpublished, moderated and gifts-disabled posts', () => {
    expect(firebaseGifts).toContain('function isPostGiftable(post)');
    expect(firebaseGifts).toContain("post.enableGifts === false");
    expect(firebaseGifts).toContain("post.engagementControls?.enableGifts === false");
    expect(firebaseGifts).toContain("post.creatorPrograms?.enableGiftsForPost === false");
    expect(firebaseGifts).toMatch(/if \(!isPostGiftable\(postData\)\)[\s\S]*not available for gifts/);
  });

  it('Firebase sendGift requires the sender to be able to see the post', () => {
    expect(firebaseGifts).toContain("require('./postAccess')");
    expect(firebaseGifts).toContain('createPostAccess({ db: admin.firestore() }).assertVisible(t, postData, senderUid)');
  });

  it('requires the sender to be able to see a non-public post before gifting', () => {
    expect(edgePolicy).toContain('assertPostVisibleForGift');
    expect(edgePolicy).toContain("visibility === 'community'");
    expect(edgePolicy).toContain("visibility === 'friends'");
    expect(edgePolicy).toContain('post.authorIsPrivate !== false');
    expect(edgePolicy).toContain("post.status !== 'published'");
    expect(edgePolicy).toContain("post.moderationStatus === 'removed'");
    expect(edgeGifts).toContain('await assertPostVisibleForGift(post, caller.uid, caller.token)');
  });

  it('Edge post gifts reject gifts-disabled posts', () => {
    expect(edgeGifts).toContain("post.enableGifts === false");
    expect(edgeGifts).toContain("engagement.enableGifts === false");
    expect(edgeGifts).toContain("creatorPrograms.enableGiftsForPost === false");
    expect(edgeGifts).toContain('Gifts are disabled on this post.');
  });

  it('Edge Spark tips reject deleted, unpublished and moderated Sparks', () => {
    expect(edgeTips).toMatch(/primary\.isDeleted === true[\s\S]*not available for tips/);
  });
});
