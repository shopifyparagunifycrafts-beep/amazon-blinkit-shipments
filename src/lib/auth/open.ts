/**
 * "Open access" mode (PARAGE_OPEN_ACCESS=1): there is no login screen and every visitor acts as one built-in Super Admin.
 * Anyone who has the URL can see and change everything — only use it for a private URL. Works in production, unlike the
 * local-developer mode. Supabase is then used only as the database (no Supabase Auth keys needed).
 */
export const isOpenAccess = () => process.env.PARAGE_OPEN_ACCESS === '1';
/** Fixed identity recorded in the audit log for everything done in open-access mode. */
export const OPEN_USER_ID = '00000000-0000-0000-0000-0000000000a0';
