// src/__tests__/verificationCategories.test.js
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  VERIFICATION_BADGE_TYPES,
  resolveVerificationCategoryType,
  getVerificationBadgeMeta,
  SERVER_AUTHORITATIVE_FIELDS,
} from '../config/profileContracts.js';
import {
  resolveVerificationMeta,
  projectProfileForViewer,
} from '../services/profileReadModel.js';
import financialMath from '../shared/financialMath.cjs';

const { SIMULATION_POLICY_PRESETS, simulateFinancialScenarios, DEFAULT_SIMULATION_INPUTS } = financialMath;

describe('Verification Categories (§17), Events Rule Fix & Read-Only §6.1 Simulation Preset', () => {
  test('maps category and profileType into creator, business, organization, and public_figure', () => {
    expect(resolveVerificationCategoryType('Business / Brand', '')).toBe('business');
    expect(resolveVerificationCategoryType('', 'BUSINESS')).toBe('business');
    expect(resolveVerificationCategoryType('Organization / Civic / Community', '')).toBe('organization');
    expect(resolveVerificationCategoryType('Journalist / Public Figure', '')).toBe('public_figure');
    expect(resolveVerificationCategoryType('Original Creator', 'CREATOR')).toBe('creator');
    expect(Object.keys(VERIFICATION_BADGE_TYPES)).toEqual([
      'creator',
      'business',
      'organization',
      'public_figure',
    ]);
  });

  test('resolveVerificationMeta returns null for unverified profiles and badge metadata for verified profiles', () => {
    expect(resolveVerificationMeta({ isVerified: false, verifiedType: 'business' })).toBeNull();
    const meta = resolveVerificationMeta({ isVerified: true, verifiedType: 'business' });
    expect(meta.label).toBe('Verified Business');
    expect(getVerificationBadgeMeta({ verifiedCategory: 'Civic Organization' }).id).toBe('organization');
  });

  test('projectProfileForViewer fails closed on verifiedType/verifiedCategory when blocked', () => {
    const target = {
      uid: 'u_biz',
      displayName: 'Acme Corp',
      username: 'acmecorp',
      isVerified: true,
      verifiedType: 'business',
      verifiedCategory: 'Business / Brand',
      bio: 'Official shop',
    };

    const allowed = projectProfileForViewer(target, { canViewIdentity: true, isBlocked: false });
    expect(allowed.isVerified).toBe(true);
    expect(allowed.verifiedType).toBe('business');

    const blocked = projectProfileForViewer(target, { canViewIdentity: false, isBlocked: true });
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.verifiedType).toBeNull();
    expect(blocked.verifiedCategory).toBe('');

    const unverified = projectProfileForViewer(
      { ...target, isVerified: false },
      { canViewIdentity: true, isBlocked: false }
    );
    expect(unverified.verifiedType).toBeNull();
    expect(unverified.verifiedCategory).toBe('');
  });

  test('verification metadata fields are server-authoritative in profileContracts and firestore.rules', () => {
    for (const field of [
      'verifiedType',
      'verifiedCategory',
      'verifiedAt',
      'verifiedBy',
      'verificationRevokedAt',
      'verificationRevokedBy',
    ]) {
      expect(SERVER_AUTHORITATIVE_FIELDS).toContain(field);
    }

    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain("'verifiedType'");
    expect(rules).toContain("'verificationRevokedAt'");
    expect(rules).toContain("'cancelledAt'");

    const adminFn = readFileSync(resolve(process.cwd(), 'functions/admin.js'), 'utf8');
    expect(adminFn).toContain("['approved', 'rejected', 'revoked']");
    expect(adminFn).toContain('verificationRevokedAt');
  });

  test('§6.1 target margin comparison preset works strictly in read-only simulation mode', () => {
    expect(SIMULATION_POLICY_PRESETS.directive_proposal.creatorShareOnRedemptionRate).toBe(0.7);
    expect(SIMULATION_POLICY_PRESETS.directive_proposal.adCreatorShareBps).toBe(4500);

    const liveSim = simulateFinancialScenarios(DEFAULT_SIMULATION_INPUTS, { policyPreset: 'live' });
    const propSim = simulateFinancialScenarios(DEFAULT_SIMULATION_INPUTS, { policyPreset: 'directive_proposal' });

    expect(liveSim.isHypotheticalModel).toBe(true);
    expect(propSim.isHypotheticalModel).toBe(true);
    expect(liveSim.inputs.creatorShareOnRedemptionRate).toBe(0.8);
    expect(propSim.inputs.creatorShareOnRedemptionRate).toBe(0.7);
    expect(propSim.inputs.adCreatorShareBps).toBe(4500);
    // Live platform revenue share on 70/30 coin redemption yields higher coinFeeRevenueCents than 80/20
    expect(propSim.scenarios.base.streams.coinFeeRevenueCents).toBeGreaterThan(
      liveSim.scenarios.base.streams.coinFeeRevenueCents
    );
  });
});
