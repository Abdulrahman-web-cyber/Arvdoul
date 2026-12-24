import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const source = fs.readFileSync(path.join(root, 'src/firebase/firebase.js'), 'utf8');
const envTemplate = fs.readFileSync(path.join(root, '.env.example'), 'utf8');

describe('Firebase emulator wiring is development-only', () => {
  it('requires both a Vite DEV build and an explicit opt-in flag', () => {
    expect(source).toContain('Boolean(import.meta.env?.DEV)');
    expect(source).toContain("VITE_FIREBASE_EMULATOR");
    expect(source).toContain("['1', 'true'].includes");
  });

  it('connects every Firebase product only inside the guarded block', () => {
    const guarded = source.slice(
      source.indexOf('if (EMULATOR_ENABLED) {'),
      source.indexOf('if (typeof window !== \'undefined\') {\n  window._arvdoul_auth'),
    );
    expect(guarded).toContain('_fbConnectAuthEmulator');
    expect(guarded).toContain('_fbConnectFirestoreEmulator');
    expect(guarded).toContain('_fbConnectStorageEmulator');
    expect(guarded).toContain('_fbConnectDatabaseEmulator');
    expect(source.match(/_fbConnectAuthEmulator\(/g)).toHaveLength(1);
    expect(source.match(/_fbConnectFirestoreEmulator\(/g)).toHaveLength(1);
  });

  it('documents both emulator variables in the environment contract', () => {
    expect(envTemplate).toContain('VITE_FIREBASE_EMULATOR=false');
    expect(envTemplate).toContain('VITE_FIREBASE_EMULATOR_HOST=127.0.0.1');
  });
});
