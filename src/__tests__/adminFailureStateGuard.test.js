/**
 * Admin queues must not render a failed read as an empty queue. Each screen
 * owns a loadError + ErrorState retry path and logs the real failure.
 */
import fs from 'node:fs';

const SCREENS = [
  ['src/screens/Admin/AdminSupportTicketsScreen.jsx', 'support queue'],
  ['src/screens/Admin/AdminCommunityManagementScreen.jsx', 'community directory'],
  ['src/screens/Admin/AdminVerificationScreen.jsx', 'Verification applications'],
  ['src/screens/Admin/AdminAuditLogsScreen.jsx', 'audit trail'],
];

describe('admin failure states are not empty states', () => {
  test.each(SCREENS)('%s surfaces a failed %s read', (path, label) => {
    const source = fs.readFileSync(path, 'utf8');
    expect(source).toContain('ErrorState');
    expect(source).toContain('loadError');
    expect(source).toContain('onRetry=');
    expect(source).toMatch(/__log\.warn\(/);
    expect(source).toContain(`${label} could not be read`);
    expect(source).not.toMatch(/catch \{\s*toast\.error\([^)]*\);\s*set[A-Z][A-Za-z]+\(\[\]\);\s*\}/);
  });
});
