import Link from 'next/link';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { listProducts } from '@/lib/services/sku-master';
import { PageHeader, btnCls, DownloadLink } from '@/components/ui';
import { SkuTable } from './sku-table';

export default async function SkuMaster({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('sku_master', 'read');
  const sp = await searchParams; const q = Array.isArray(sp.q) ? sp.q[0] : sp.q;
  const rows = await getDb().tx(null, tx => listProducts(tx));
  const canWrite = can(user, 'sku_master', 'write');
  return (
    <>
      <PageHeader title="SKU Master" sub={`${rows.length.toLocaleString('en-IN')} SKUs · the SKU is the key; UPC, ASIN and item code all point to it`}
        actions={<>
          <DownloadLink className={btnCls()} href="/api/export/sku-master">Export Excel</DownloadLink>
          {canWrite && <><Link className={btnCls()} href="/sku-master/import">Import / update from Excel</Link><Link className={btnCls('primary')} href="/sku-master/new">New SKU</Link></>}
        </>} />
      <SkuTable rows={rows} initialQuery={q} />
    </>
  );
}
