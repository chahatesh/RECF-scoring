import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { firebaseAdmin } from '../server/firebase.mjs';

const [action, email] = process.argv.slice(2);
if (!['grant', 'revoke'].includes(action) || !email) {
  console.error('Usage: node scripts/firebase-admin.mjs grant|revoke <account-email>');
  process.exitCode = 1;
} else {
  let app;
  try {
    const useEmulators = process.env.FIELDDESK_FIREBASE_EMULATORS === '1' && process.env.FIREBASE_AUTH_EMULATOR_HOST === '127.0.0.1:9099';
    app = firebaseAdmin(process.env, useEmulators ? 'demo-fielddesk' : undefined);
    const auth = getAuth(app);
    const user = await auth.getUserByEmail(email);
    const claims = { ...user.customClaims };
    if (action === 'grant') {
      if (!user.emailVerified || user.disabled) throw new Error('Verify the account email and make sure the account is enabled before granting access.');
      claims.fielddeskAdmin = true;
    } else delete claims.fielddeskAdmin;
    await auth.setCustomUserClaims(user.uid, claims);
    if (action === 'revoke') await auth.revokeRefreshTokens(user.uid);
    console.log(action === 'grant' ? 'Admin access granted. Sign in again to use it.' : 'Admin access revoked. Existing ID tokens can expire within an hour.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}
