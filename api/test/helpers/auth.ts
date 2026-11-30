// Test keys for profile tokens and the admin header (red-team finding 1). Not real credentials.
import { signProfileToken } from "../../src/auth/token";

export const TEST_SECRET = "test-profile-token-secret-0123456789";
export const TEST_ADMIN = "test-admin-token-0123456789";
/** createApp overrides that turn profile tokens and admin access on. */
export const authDeps = { authSecret: TEST_SECRET, adminToken: TEST_ADMIN };
export const tokenFor = (profileId: string) => signProfileToken(TEST_SECRET, profileId);
/** Headers for a request made by the owner of `profileId`. */
export const asProfile = async (profileId: string, extra: Record<string, string> = {}) => ({ ...extra, authorization: `Bearer ${await tokenFor(profileId)}` });
export const asAdmin = (extra: Record<string, string> = {}) => ({ ...extra, "x-admin-token": TEST_ADMIN });
