const React = require('react');

const authValue = {
  user: { uid: 'owner-uid', email: 'owner@arvdoul.test' },
  currentUser: { uid: 'owner-uid', email: 'owner@arvdoul.test' },
  userProfile: {
    uid: 'owner-uid',
    id: 'owner-uid',
    displayName: 'Owner Citizen',
    username: 'ownercitizen',
    photoURL: 'https://cdn.arvdoul.test/owner-avatar.jpg',
    coins: 420,
    level: 2,
  },
  updateUserProfile: jest.fn(async () => ({ success: true })),
  signOut: jest.fn(),
};

function createMockAuthModule() {
  return {
    AuthContext: React.createContext(authValue),
    useAuth: () => authValue,
    useOptionalAuth: () => authValue,
  };
}

module.exports = { createMockAuthModule };
