import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { GRANTABLE, listUsers } from '@/lib/services/users';
import { Notice, PageHeader } from '@/components/ui';
import { isOpenAccess } from '@/lib/auth/open';
import { UserAdmin } from './user-admin';

export default async function UsersPage() {
  const me = await requireAccess('users', 'read');
  const users = await getDb().tx(null, tx => listUsers(tx));
  const dev = process.env.PARAGE_DEV_AUTH === '1';
  const open = isOpenAccess();
  return (
    <>
      <PageHeader title="User Management" sub="Roles and module access are enforced on the server for every page, action and export. Super Admin only." />
      {dev && <Notice tone="amber">Local developer mode: you are signed in as a built-in Super Admin who is not stored in the database, so the list below only shows people created in the database.</Notice>}
      <UserAdmin users={users} grantable={GRANTABLE} meId={me.id} canCreate={!dev && !open} />
    </>
  );
}
