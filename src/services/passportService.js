// src/services/passportService.js
//
// The institutional digital-nation identity artifact.

import {
  getCitizenTier,
  getRankTitle,
  getReputationBand,
  getInfluenceBand,
  getContributionBand,
  getRoyalEligibility,
  LEVEL_GATES,
  PASSPORT_STAMP_GATES,
} from './levelSystemService.js';
import { getPassportUrl } from "../utils/shareUtils.js";
import { resolveCapabilities } from './profileCapabilityEngine.js';
import { pickDisplayName, resolveVerifiedFlag, resolveCreatorFlag, readStandingScore, projectProfileForViewer } from './profileReadModel.js';
import { logger } from '../utils/Logger.js';

class PassportService {
  /**
   * Synchronously projects a Digital Nation Passport from an already-loaded
   * or warm-cached profile object without async Firestore reads.
   */
  buildPassportSync(profile, resolvedUserId, viewerUserId = null, options = {}) {
    if (!profile || !resolvedUserId) return null;
    const {
      profileFound = true,
      relationship = { isFollower: false, isFollowing: false, isMutualFriend: false, isBlocked: false },
      achievements = null,
      titles = null,
    } = options;

    const isOwner = Boolean(viewerUserId && resolvedUserId === viewerUserId);

    const capabilities = resolveCapabilities({
      viewer: { uid: viewerUserId },
      target: profile,
      relationship,
    });

    const projected = projectProfileForViewer(profile, capabilities, { isOwner });

    const hasLevel = projected.level !== undefined && projected.level !== null;
    const level = hasLevel ? Number(projected.level) : null;
    const hasActiveDays = projected.activeDaysCount !== undefined && projected.activeDaysCount !== null;
    const activeDaysCount = hasActiveDays ? Number(projected.activeDaysCount) : null;
    const activeStreak = projected.activeStreak !== undefined && projected.activeStreak !== null
      ? Number(projected.activeStreak)
      : null;

    const citizenTier = level !== null ? getCitizenTier(level, activeDaysCount || 0) : null;
    const rankTitle = level !== null ? getRankTitle(level) : null;

    const dimension = (score, bandFn) => (
      score === null
        ? { score: null, band: null, color: null, available: false }
        : { score, band: bandFn(score).label, color: bandFn(score).color, available: true }
    );

    const canSeeStanding = Boolean(capabilities.canViewAchievements || isOwner);
    const reputation = canSeeStanding ? dimension(readStandingScore(projected.reputationScore, projected.reputation), getReputationBand) : { score: null, band: null, color: null, available: false };
    const influence = canSeeStanding ? dimension(readStandingScore(projected.influenceScore, projected.influence), getInfluenceBand) : { score: null, band: null, color: null, available: false };
    const contribution = canSeeStanding ? dimension(readStandingScore(projected.contributionScore, projected.contribution), getContributionBand) : { score: null, band: null, color: null, available: false };

    let verifiedAchievements = Array.isArray(achievements)
      ? achievements
      : ((capabilities.canViewAchievements || isOwner) && Array.isArray(projected.achievements) ? projected.achievements : []);
    if (!Array.isArray(verifiedAchievements)) verifiedAchievements = [];

    let earnedTitles = Array.isArray(titles)
      ? titles
      : ((capabilities.canViewTitles || isOwner) && Array.isArray(projected.titles) ? projected.titles : []);
    if (!Array.isArray(earnedTitles)) earnedTitles = [];

    const isVerified = resolveVerifiedFlag(profile);
    const isCreator = resolveCreatorFlag(profile, {}, level);

    const citizenId = `ARV-${resolvedUserId.slice(0, 8).toUpperCase()}`;
    const issueDate = profile.createdAt?.toDate?.()
      ? profile.createdAt.toDate().toLocaleDateString(undefined, { year: 'numeric', month: 'short' })
      : null;

    const royalStats = {
      level: level ?? 0,
      activeDaysCount: activeDaysCount ?? 0,
      reputationScore: reputation?.score ?? 0,
      influenceScore: influence?.score ?? 0,
      contributionScore: contribution?.score ?? 0,
      achievementsCount: verifiedAchievements.length,
      policyStanding: profile.policyStanding || profile.accountStatus || null,
    };
    const dukeEligibility = getRoyalEligibility('duke', royalStats);
    const kingEligibility = getRoyalEligibility('king', royalStats);

    const visaStamps = this._deriveVisaStamps({
      profile,
      level,
      activeDaysCount,
      activeStreak,
      verifiedAchievements,
      earnedTitles,
      isCreator,
      isVerified,
      issueDate,
    });

    const sanitizedUsername = (profile.username || '').toUpperCase().replace(/[^A-Z0-9]/g, '<');
    const identityLine1 = `ARVDOUL<${sanitizedUsername.padEnd(20, '<')}`.slice(0, 44);
    const identityLine2 = citizenId.replace(/[^A-Z0-9]/g, '<').slice(0, 44);

    return {
      userId: resolvedUserId,
      profileFound,
      citizenId,
      issueDate,
      displayName: pickDisplayName([projected.displayName, projected.name], { fallback: null }),
      username: projected.username || null,
      photoURL: projected.photoURL || null,
      primaryTitle: (capabilities.canViewTitles || isOwner)
        ? (projected.primaryTitle || projected.activeTitle?.name || citizenTier?.tier || null)
        : null,
      activeTitle: (capabilities.canViewTitles || isOwner) ? (projected.activeTitle || null) : null,
      rankTitle,
      citizenTier,
      level,
      activeDaysCount,
      activeStreak,
      reputation,
      influence,
      contribution,
      achievements: verifiedAchievements,
      titles: earnedTitles,
      passportUrl: getPassportUrl(profileFound ? profile : resolvedUserId),
      isOwner,
      capabilities,
      isVerified,
      isCreator,
      // The account's real status (active / suspended / deleted / …). The
      // passport must report this, never a hardcoded "Active Citizen". Absent
      // status stays null so the UI renders "—" instead of assuming active.
      accountStatus: (profile.accountStatus || profile.accountState || null),
      creatorTier: capabilities.canViewCreatorInfo || isOwner ? (projected.creatorTier || null) : null,
      royalEligibility: {
        duke: dukeEligibility,
        king: kingEligibility,
        isPeerOfRealm: dukeEligibility.eligible || kingEligibility.eligible,
      },
      visaStamps,
      nationalMotto: 'Veritas, Civitas, Concordia',
      identityLines: [identityLine1, identityLine2],
    };
  }

  /**
   * Builds the authorized Digital Nation Passport projection.
   * Enforces viewer privacy prior to rendering.
   *
   * @param {string} targetUserId
   * @param {string} viewerUserId
   * @param {Object} [cachedTargetProfile=null]
   * @returns {Promise<Object>}
   */
  async getPassport(targetUserId, viewerUserId, cachedTargetProfile = null) {
    if (!targetUserId) throw new Error('targetUserId is required');

    let profile = cachedTargetProfile;
    let profileFound = Boolean(cachedTargetProfile);
    if (!profile) {
      const { getUserService } = await import('./userService.js');
      // Read through the canonical service so the passport sees the same
      // projected document (masked presence, deleted fields, sharded counts)
      // that every other surface consumes — never the raw `users/{uid}` doc.
      profile = await getUserService().getUserProfile(targetUserId, viewerUserId);
      profileFound = Boolean(profile);
      // `getUserProfile` returns null for a missing document; never synthesize an
      // identity, but keep the passport shape renderable with an explicit stub.
      if (!profile) profile = { id: targetUserId, uid: targetUserId };
    }

    const resolvedUserId = profile?.id || profile?.uid || targetUserId;
    const isOwner = Boolean(viewerUserId && resolvedUserId === viewerUserId);
    const relationship = (profileFound && !isOwner)
      ? await this._resolveRelationship(viewerUserId, resolvedUserId)
      : { isFollower: false, isFollowing: false, isMutualFriend: false, isBlocked: false };

    const capabilities = resolveCapabilities({
      viewer: { uid: viewerUserId },
      target: profile,
      relationship,
    });

    // Achievements: only if the viewer is permitted.
    let verifiedAchievements = [];
    if (capabilities.canViewAchievements || isOwner) {
      if (Array.isArray(profile.achievements)) {
        verifiedAchievements = profile.achievements;
      } else {
        try {
          const { default: achievementService } = await import('./achievementService.js');
          verifiedAchievements = await achievementService.getUserAchievements(resolvedUserId);
        } catch (err) {
          logger.warn('[passportService] achievements unavailable', { userId: resolvedUserId, error: err?.message });
          verifiedAchievements = [];
        }
      }
    }
    if (!Array.isArray(verifiedAchievements)) verifiedAchievements = [];

    // Titles: only if the viewer is permitted.
    let earnedTitles = [];
    if (capabilities.canViewTitles || isOwner) {
      if (Array.isArray(profile.titles)) {
        earnedTitles = profile.titles;
      } else {
        try {
          const { default: titleService } = await import('./titleService.js');
          earnedTitles = await titleService.getUserTitles(resolvedUserId);
        } catch (err) {
          logger.warn('[passportService] titles unavailable', { userId: resolvedUserId, error: err?.message });
          earnedTitles = [];
        }
      }
    }
    if (!Array.isArray(earnedTitles)) earnedTitles = [];

    return this.buildPassportSync(profile, resolvedUserId, viewerUserId, {
      profileFound,
      relationship,
      achievements: verifiedAchievements,
      titles: earnedTitles,
    });
  }

  /**
   * Derive verified digital visa stamps for the passport.
   * @private
   */
  _deriveVisaStamps({
    profile,
    level,
    _activeDaysCount,
    activeStreak,
    verifiedAchievements,
    earnedTitles,
    isCreator,
    isVerified,
    issueDate,
  }) {
    const stamps = [];

    // 1. Account Registry / Founding Era Stamp (honest — never implies founder
    // standing for a regular member).
    if (profile.createdAt || issueDate) {
      const isFounding = Boolean(profile.isPioneer || profile.isFounder);
      stamps.push({
        id: 'stamp_genesis',
        code: isFounding ? 'ARV-GEN-01' : 'ARV-REG-01',
        title: isFounding ? 'Founding Citizen' : 'Registered Member',
        ministry: 'Arvdoul Digital Registry',
        category: isFounding ? 'Founding' : 'Identity',
        issuedAt: issueDate,
        verified: true,
        sealType: 'gold',
        iconKey: 'landmark',
        description: isFounding
          ? 'Recognized founding member recorded during Arvdoul genesis.'
          : 'Active member record created in the Arvdoul digital ecosystem.',
      });
    }

    // 2. Sovereign Border Clearance — issued only for a real, non-fabricated
    // security credential. There is no cryptographic peer-clearance system, so
    // the stamp is not unconditionally "verified"; it is earned by a verified
    // identity or a resolved (non-placeholder) account, and its copy makes no
    // cryptographic claim the platform cannot back (N408).
    const hasIdentityCredential = isVerified === true
      || (isCreator === true && Boolean(profile.username));
    stamps.push({
      id: 'stamp_border',
      code: 'ARV-SBC-PASS',
      title: 'Border Clearance',
      ministry: 'Sovereign Border Agency',
      category: 'Security',
      issuedAt: hasIdentityCredential ? issueDate : null,
      verified: hasIdentityCredential,
      sealType: 'emerald',
      iconKey: 'shield',
      description: hasIdentityCredential
        ? 'Recognised for a verified account with established standing across Arvdoul.'
        : 'Requires a verified identity or established creator standing.',
    });

    // 3. Civic Vanguard Stamp (Level gate or sustained streak gate)
    const hasVanguard = (level !== null && level >= LEVEL_GATES.civicVanguard)
      || (activeStreak !== null && activeStreak >= PASSPORT_STAMP_GATES.civicStreak);
    stamps.push({
      id: 'stamp_vanguard',
      code: 'ARV-CVG-010',
      title: 'Civic Vanguard',
      ministry: 'Chancellery of Civic Merit',
      category: 'Civic',
      issuedAt: hasVanguard ? issueDate : null,
      verified: hasVanguard,
      sealType: 'indigo',
      iconKey: 'sword',
      description: hasVanguard
        ? 'Commended for civic discipline and persistent participation in the commonwealth.'
        : `Requires Level ${LEVEL_GATES.civicVanguard} or a ${PASSPORT_STAMP_GATES.civicStreak}-day sustained citizenship streak to unlock.`,
    });

    // 4. Creative Laureate Visa
    const hasCreative = isCreator || (profile.reelsCount > 0) || (profile.videosCount > 0);
    stamps.push({
      id: 'stamp_creative',
      code: 'ARV-CLM-005',
      title: 'Creative Laureate',
      ministry: 'Guild of Sovereign Media',
      category: 'Creative',
      issuedAt: hasCreative ? issueDate : null,
      verified: hasCreative,
      sealType: 'amber',
      iconKey: 'palette',
      description: hasCreative
        ? 'Recognized cultural producer contributing artistic media and audio to the nation.'
        : 'Requires publishing sovereign videos, audio tracks, or creator status.',
    });

    // 5. Diplomatic Envoy Stamp (Diplomatic Envoy gate or verified citizen)
    const hasDiplomatic = isVerified || (level !== null && level >= LEVEL_GATES.diplomaticEnvoy);
    stamps.push({
      id: 'stamp_diplomatic',
      code: 'ARV-DIP-015',
      title: 'Diplomatic Envoy',
      ministry: 'Diplomatic Mission Corps',
      category: 'Diplomatic',
      issuedAt: hasDiplomatic ? issueDate : null,
      verified: hasDiplomatic,
      sealType: 'ruby',
      iconKey: 'scroll',
      description: hasDiplomatic
        ? 'Granted diplomatic audience and cross-community representation credentials.'
        : `Requires verified identity credentials or Level ${LEVEL_GATES.diplomaticEnvoy} citizenship standing.`,
    });

    // 6. National Honors Ribbon Stamp
    const hasHonors = (verifiedAchievements && verifiedAchievements.length >= PASSPORT_STAMP_GATES.honorsAchievements)
      || (earnedTitles && earnedTitles.length >= PASSPORT_STAMP_GATES.honorsTitles);
    stamps.push({
      id: 'stamp_honors',
      code: 'ARV-NHL-003',
      title: 'Honors Legion',
      ministry: 'High Council of Honors',
      category: 'Prestige',
      issuedAt: hasHonors ? issueDate : null,
      verified: hasHonors,
      sealType: 'gold',
      iconKey: 'crown',
      description: hasHonors
        ? 'Bestowed for distinguished service and decorated achievements in Arvdoul.'
        : `Requires at least ${PASSPORT_STAMP_GATES.honorsAchievements} verified achievements or an earned national title.`,
    });

    return stamps;
  }

  /**
   * Resolve the relationship between viewer and target. Delegates to the
   * canonical userService.getRelationshipState so the passport gates see the
   * same follow/block graph as every other surface, rather than a second
   * hand-rolled read.
   * @private
   */
  async _resolveRelationship(viewerUserId, targetUserId) {
    if (!viewerUserId || viewerUserId === targetUserId) {
      return { isFollower: false, isFollowing: false, isMutualFriend: false, isBlocked: false };
    }
    try {
      const { getRelationshipState } = await import('./userService.js');
      const rel = await getRelationshipState(viewerUserId, targetUserId);
      return {
        isFollowing: Boolean(rel?.isFollowing),
        isFollower: Boolean(rel?.isFollower),
        isMutualFriend: Boolean(rel?.isMutualFriend),
        isBlocked: Boolean(rel?.isBlocked),
      };
    } catch (e) {
      logger.warn('[PassportService] Relationship resolution failed; failing closed', {
        viewerUserId, targetUserId, error: e?.message,
      });
      // Fail safe: viewer is not granting extra privileges, but not falsely marked blocked.
      return { isFollower: false, isFollowing: false, isMutualFriend: false, isBlocked: false };
    }
  }
}

export const passportService = new PassportService();
export default passportService;
