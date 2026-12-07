'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { insertProfile, saveUser } from '@/lib/services/users';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const role = z.enum(['super_admin', 'admin', 'team_member']);
const grants = z.record(z.string(), z.object({ write: z.boolean(), approve: z.boolean() }));

export async function saveUserAction(userId: string, input: { fullName: string; role: string; active: boolean; grants: Record<string, { write: boolean; approve: boolean }> }) {
  return guarded(async () => {
    const me = await requireAccess('users', 'write');
    if (!uuid.test(userId)) throw new Error('Invalid request');
    const p = z.object({ fullName: z.string().max(120), role, active: z.boolean(), grants }).parse(input);
    await getDb().tx(me.id, tx => saveUser(tx, me.id, userId, { fullName: p.fullName, role: p.role, active: p.active, grants: p.grants as any }));
    // a deactivated person must not be able to sign in again
    if (!p.active && process.env.PARAGE_DEV_AUTH !== '1') { try { await supabaseAdmin().auth.admin.updateUserById(userId, { ban_duration: '876000h' }); } catch { /* profile.active=false already blocks the app */ } }
    if (p.active && process.env.PARAGE_DEV_AUTH !== '1') { try { await supabaseAdmin().auth.admin.updateUserById(userId, { ban_duration: 'none' }); } catch { /* ignore */ } }
    revalidatePath('/users');
  });
}

/** Creates the sign-in (Supabase Auth) and the application profile together; rolls the sign-in back if the profile fails. */
export async function createUserAction(input: { email: string; fullName: string; role: string; password: string }) {
  return guarded(async () => {
    const me = await requireAccess('users', 'write');
    if (process.env.PARAGE_DEV_AUTH === '1' || process.env.PARAGE_OPEN_ACCESS === '1') throw new Error('User creation needs Supabase Auth, which is switched off in local developer mode.');
    const p = z.object({ email: z.string().email().max(200), fullName: z.string().max(120), role, password: z.string().min(10, 'Use at least 10 characters').max(100) }).parse(input);
    const sb = supabaseAdmin();
    const { data, error } = await sb.auth.admin.createUser({ email: p.email.toLowerCase(), password: p.password, email_confirm: true, user_metadata: { full_name: p.fullName } });
    if (error || !data.user) throw new Error(error?.message ?? 'Could not create the sign-in');
    try { await getDb().tx(me.id, tx => insertProfile(tx, data.user!.id, p.email.toLowerCase(), p.fullName.trim() || null, p.role)); }
    catch (e) { await sb.auth.admin.deleteUser(data.user.id).catch(() => {}); throw e; }
    revalidatePath('/users');
    return { id: data.user.id };
  });
}
