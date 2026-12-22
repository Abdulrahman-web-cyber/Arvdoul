import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const rules = fs.readFileSync('firestore.rules', 'utf8');

describe('post engagement permissions are server-enforced', () => {
  it('comments consult the parent post creator controls', () => {
    expect(rules).toContain('function postAllowsComments(postId)');
    expect(rules).toContain("p.get('enableComments', true) != false");
    expect(rules).toContain("mode != 'off'");
    expect(rules).toContain('followEdgeExists(uid(), p.get(\'authorId\', \'\'))');
    expect(rules).toMatch(/allow create: if isSignedIn\(\) && authoredBy\('userId'\)[\s\S]*commentParentReadableForCreate\(\)/);
  });

  it('shares consult the parent post share controls', () => {
    expect(rules).toContain('function postAllowsSharing(postId)');
    expect(rules).toContain("p.get('enableShares', true) != false");
    expect(rules).toMatch(/match \/shares\/\{shareId\}[\s\S]*postAllowsSharing\(request\.resource\.data\.get\('postId', ''\)\)/);
  });

  it('reposts consult the original post repost controls', () => {
    expect(rules).toContain('function postAllowsRepost(postId)');
    expect(rules).toContain("p.get('distributionSettings', {}).get('allowReposts', true) != false");
    expect(rules).toMatch(/request\.resource\.data\.get\('type', ''\) != 'repost'[\s\S]*postAllowsRepost\(request\.resource\.data\.get\('originalPostId', ''\)\)/);
  });
});
